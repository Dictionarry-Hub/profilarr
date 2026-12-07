# Sync

**Source:** `src/lib/server/sync/` (processor, base, registry, mappings,
customFormats/, qualityProfiles/, delayProfiles/, mediaManagement/)

The sync system pushes compiled PCD configuration from the in-memory cache into
live Arr instances via their HTTP APIs. It reads entity state from the PCD cache
(see [pcd.md](./pcd.md)), transforms it into Arr API payloads, and creates or
updates resources by name. There is no diff tracking or rollback. Operations are
idempotent on retry because name-based matching converts would-be creates into
updates for items that already exist.

Arr instances are always active. Legacy disabled rows are migrated back to
enabled, and the settings UI no longer exposes an instance-level disable
control.

## Table of Contents

- [Pipeline](#pipeline)
  - [Triggers](#triggers)
  - [Processor Flow](#processor-flow)
  - [Status](#status)
- [Section Registry](#section-registry)
- [Database Priority](#database-priority)
  - [Schema](#schema)
  - [Lifecycle](#lifecycle)
  - [Sync Order](#sync-order)
  - [UI](#ui)
  - [Open Questions](#open-questions)
- [Transformation](#transformation)
  - [Custom Formats](#custom-formats)
  - [Quality Profiles](#quality-profiles)
  - [Delay Profiles](#delay-profiles)
  - [Media Management](#media-management)
- [Entity Sync](#entity-sync)
- [Cleanup](#cleanup)
  - [Config Cleanup](#config-cleanup)
  - [Entity Cleanup](#entity-cleanup)
- [Drift Detection](#drift-detection)
- [Impact Analysis](#impact-analysis)
- [Error Handling and Recovery](#error-handling-and-recovery)
- [Logging and Notifications](#logging-and-notifications)

## Pipeline

### Triggers

| Trigger    | Source                           | Entry point                   |
| ---------- | -------------------------------- | ----------------------------- |
| `manual`   | POST /api/v1/databases/{id}/sync | `syncInstance()` in processor |
| `schedule` | Cron expression per section      | `evaluateScheduledSyncs()`    |
| `on_pull`  | PCD git pull completes           | `triggerSyncs()`              |

Manual syncs process all configured sections regardless of the `should_sync`
flag. Schedule and on_pull mark individual sections as pending and enqueue
section-specific jobs. See [jobs.md](./jobs.md) for dispatch mechanics.

An on_pull trigger queues only the sections that use the pulled database
(`getSectionsForTrigger`). Quality Profiles counts when any selected profile
comes from it, Delay Profiles when its profile does, and Media Management when
its naming, quality definitions or media settings config does. A pull of one
database never syncs a section that only reads another.

### Processor Flow

```mermaid
flowchart TD
    TRIGGER["Trigger (manual / schedule / on_pull)"]
    EVAL[Evaluate scheduled configs]
    GROUP[Group pending syncs by instance]
    BATCH["Process instances (3 in parallel)"]
    SECTION[Process sections sequentially]
    CLAIM[Claim sync atomically]
    SYNC["Fetch from cache, transform, push to Arr"]
    OK{Success?}
    COMPLETE[Mark complete]
    FAIL[Mark failed]
    NOTIFY[Send notification]

    TRIGGER --> EVAL --> GROUP --> BATCH --> SECTION --> CLAIM --> SYNC
    SYNC --> OK
    OK -->|Yes| COMPLETE --> NOTIFY
    OK -->|No| FAIL --> NOTIFY
```

`CONCURRENCY_LIMIT = 3` caps parallel instance processing via
`processBatches()`. Sections run sequentially within an instance because quality
profiles depend on custom formats being synced first (profiles reference CF IDs
for scoring). `claimSync()` atomically transitions `sync_status` from `pending`
to `in_progress`, preventing double-processing if a job fires while the
previous run is still active.

### Status

| Status    | Meaning                               |
| --------- | ------------------------------------- |
| `success` | All sections completed without errors |
| `partial` | Some sections succeeded, some failed  |
| `failed`  | All sections failed                   |

## Section Registry

The registry (`registry.ts`) decouples the processor from section-specific
logic. Each section type implements a `SectionHandler` interface:

| Method                    | Purpose                                   |
| ------------------------- | ----------------------------------------- |
| `claimSync()`             | Atomic pending-to-in_progress transition  |
| `completeSync()`          | Mark section as synced, update timestamp  |
| `failSync()`              | Record error message                      |
| `setStatusPending()`      | Mark for next sync cycle                  |
| `getPendingInstanceIds()` | Query instances needing sync              |
| `getScheduledConfigs()`   | Return cron + nextRunAt for scheduling    |
| `createSyncer()`          | Factory for section-specific BaseSyncer   |
| `hasConfig()`             | Whether the instance has anything to sync |

Three handlers register themselves on import via `registerSection()`:

| Section           | Config scope                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `qualityProfiles` | Multi-profile selection from one or more databases (see [Database Priority](#database-priority)) |
| `delayProfiles`   | Single profile selection (or none)                                                               |
| `mediaManagement` | Three independent configs (naming, media settings, quality definitions)                          |

The sync page enforces a setup order. Once any quality profile is selected,
the Quality Profiles section can only save after Media Management and Delay
Profiles are both configured and saved. Media Management counts as configured
when naming, media settings and quality definitions are all chosen. On Sonarr
v5, the quality definitions choice moves into the Quality Profiles section
instead. Until the order is met, the Quality Profiles section shows a warning
naming what's missing, and its Save button stays disabled. The rule lives in
`src/routes/arr/[id]/sync/+page.svelte`. The save actions on the server don't
check it.

## Database Priority

Quality profile sync supports multiple databases per Arr instance. A priority
ordering determines which database's version of an entity wins when more than
one database manages the same name. Other sections (delay profiles, media
management) are unaffected because they are idempotent, single-config
selections where priority has no practical effect.

### Schema

A junction table stores the priority ordering per instance:

```sql
CREATE TABLE arr_sync_database_priority (
    instance_id INTEGER NOT NULL,
    database_id INTEGER NOT NULL,
    priority INTEGER NOT NULL,
    PRIMARY KEY (instance_id, database_id),
    FOREIGN KEY (instance_id) REFERENCES arr_instances(id) ON DELETE CASCADE,
    FOREIGN KEY (database_id) REFERENCES database_instances(id) ON DELETE CASCADE
);
```

Every (instance, database) pair has a row. Priority 1 is the highest priority.
The table is always fully populated: every Arr instance has a row for every
linked database.

### Lifecycle

Priority rows are created and removed automatically. The user never manually
adds or removes a database from the priority list.

| Event              | Action                                                           |
| ------------------ | ---------------------------------------------------------------- |
| Database linked    | Insert a row for every Arr instance, appended at lowest priority |
| Instance created   | Insert a row for every linked database, ordered by database ID   |
| Database unlinked  | FK cascade deletes all rows for that database                    |
| Instance deleted   | FK cascade deletes all rows for that instance                    |
| User reorders (UI) | Update priority values to reflect the new drag-and-drop ordering |

On migration, existing (instance, database) pairs are seeded using
`ROW_NUMBER() OVER (PARTITION BY instance_id ORDER BY database_id)` so every
instance gets a clean 1, 2, 3... sequence based on database creation order.

### Sync Order

The syncer groups quality profile selections by database, then iterates
databases in priority order from lowest to highest. The highest-priority
database syncs last, so its version of any shared entity overwrites earlier
versions via Arr's name-based matching.

For a setup with two databases (foo at priority 1, bar at priority 2):

1. Bar syncs first (lower priority). Its profiles and referenced CFs are
   pushed to Arr.
2. Foo syncs next (higher priority). Its profiles and referenced CFs are
   pushed, overwriting any names that bar already created.

The Arr API's name-based create-or-update behavior handles the overwriting
naturally. No merge logic or conflict resolution is needed.

CFs are pulled along with their profiles as they are today. If both databases
define a CF with the same name, the higher-priority database's version is the
one that persists after sync completes.

### UI

The sync page shows each database as a draggable card, ordered by priority.
Profile toggles are nested inside each database card. Users can select
profiles from multiple databases simultaneously. Drag-and-drop reordering
sets the priority, with the topmost card being highest priority.

On an instance that keeps size limits per profile (Sonarr v5), the Quality
Profiles section also shows the instance's global quality definition (the
same value Media Management stores in `arr_sync_media_management`, saved
through `saveQualityDefinitionsSelection` without touching the other media
management columns) and a size picker under each selected profile, defaulting
to Global. The picker lists the quality definitions configs of that profile's
own database and is stored on the selection row
(`arr_sync_quality_profiles.quality_definitions_config_name`, NULL for
Global). On other instances the section is unchanged; a stored override shows
as an ignored label.

### Open Questions

- **On-demand entity sync and hierarchy.** Entity sync takes an explicit
  (instanceId, databaseId, entityName) and pushes from that database
  regardless of priority. If a user edits an entity in a lower-priority
  database and pushes, it overwrites the higher-priority version until the
  next full sync restores it. This is accepted for now because the user
  explicitly chose to push that edit. Revisit if this causes confusion in
  practice.

## Transformation

The transformation layer converts PCD cache entities into Arr API payloads.
Each section has its own transformer. The system fetches the current Arr state,
matches by name, and creates or updates as needed.

### Custom Formats

**Source:** `customFormats/transformer.ts`

The CF transformer maps PCD conditions to Arr "specifications." Each condition
type maps to an Arr implementation class:

| PCD type           | Arr implementation             | Arr-type filter |
| ------------------ | ------------------------------ | --------------- |
| `release_title`    | `ReleaseTitleSpecification`    | all             |
| `release_group`    | `ReleaseGroupSpecification`    | all             |
| `edition`          | `EditionSpecification`         | all             |
| `source`           | `SourceSpecification`          | all             |
| `resolution`       | `ResolutionSpecification`      | all             |
| `indexer_flag`     | `IndexerFlagSpecification`     | all             |
| `quality_modifier` | `QualityModifierSpecification` | Radarr only     |
| `release_type`     | `ReleaseTypeSpecification`     | Sonarr only     |
| `size`             | `SizeSpecification`            | all             |
| `language`         | `LanguageSpecification`        | all             |
| `year`             | `YearSpecification`            | all             |

Key behaviors:

- Conditions whose `arrType` targets a different app are filtered out (e.g.
  `quality_modifier` conditions are dropped for Sonarr).
- Pattern-based conditions (`release_title`, `release_group`, `edition`) use the
  linked regular expression's `pattern` field as the specification value.
- Enum conditions (`source`, `resolution`, `indexer_flag`, etc.) resolve PCD
  string names to Arr integer IDs via `mappings.ts`. Radarr and Sonarr use
  different integer values for the same concept.
- Size condition bounds are stored as bytes and rounded to two decimal GB
  values before syncing to Arr. An empty `min` syncs as `0` and an empty `max`
  syncs as `100000` GB (or `min + 1` if `min` is higher) to satisfy Arr's
  `max > min` validation.
- Year condition bounds map an empty `min` to `1900` (or `1` if `max < 1900`)
  and an empty `max` to `2100` (or `min` if `min > 2100`) to satisfy Radarr's
  `min > 0` and `max >= min` validation.
- `syncCustomFormats()` returns a `Map<name, arrId>` covering every CF on the
  instance (not just synced ones). Quality profiles need this because the Arr API
  requires every CF to appear in profile `formatItems`.

### Quality Profiles

**Source:** `qualityProfiles/transformer.ts`

QP sync has a hard dependency on custom formats: CFs must be synced first
because profiles reference CF IDs for scoring.

```mermaid
flowchart TD
    SEL[Read sync selections] --> FETCH[Fetch profiles + CFs from PCD cache]
    FETCH --> CFSYNC["Sync custom formats -> formatIdMap"]
    CFSYNC --> QMAP[Load quality API mappings]
    QMAP --> TRANSFORM[Transform each profile]
    TRANSFORM --> PUSH["Name-match against Arr -> create or update"]
```

Transformation details:

- **Quality items**: PCD quality names map to Arr API names via the
  `quality_api_mappings` table. `mapQualityName()` handles naming differences
  between apps (Sonarr uses `Bluray-1080p Remux`, Radarr uses `Remux-1080p`).
- **Groups**: PCD group IDs are remapped to `1000 + index` (Arr convention).
  Members are nested inside their group. All unused qualities are appended as
  disabled entries.
- **Quality ordering**: Items are reversed to match the Arr's expected order
  (highest quality first in Arr API, last in PCD).
- **Scoring**: Explicit CF scores from the profile are resolved via
  `formatIdMap`. All remaining CFs on the instance are included with score 0
  (Arr validation requires the full set).
- **Language**: Radarr profiles include a language field. Sonarr always omits it
  (Sonarr uses custom formats for language filtering).
- **Upgrade fields**: `cutoffFormatScore`, `minFormatScore`, and
  `minUpgradeFormatScore` (minimum 1) map directly.
- **Size limits (Sonarr v5)**: an instance whose detected API generation is
  v5 (see [utilities.md: Arr Version Detection](./utilities.md#arr-version-detection))
  stores `minSize`, `maxSize` and `preferredSize` on each quality item instead
  of in the global quality definitions. The syncer keeps the full profiles it
  fetches and passes a size map into the transformer (`qualityProfiles/sizes.ts`,
  `sizeSource.ts`). Per quality, first match wins: the profile's own quality
  definitions config from its selection row, then the instance's selection
  from Media Management, then the sizes the Arr already has (or the Arr's
  profile schema defaults for a profile being created). Sizes land on quality
  rows and group members, never on group rows.
  A failed fetch of the existing profiles fails the section before any write.
  On v4 and Radarr the payload carries no size keys.

### Delay Profiles

**Source:** `delayProfiles/syncer.ts`

Single-profile sync that always overwrites the default Arr profile (id=1). The
PCD `preferred_protocol` enum maps to Arr fields:

| PCD value        | enableUsenet | enableTorrent | preferredProtocol |
| ---------------- | ------------ | ------------- | ----------------- |
| `prefer_usenet`  | true         | true          | usenet            |
| `prefer_torrent` | true         | true          | torrent           |
| `only_usenet`    | true         | false         | usenet            |
| `only_torrent`   | false        | true          | torrent           |

Hardcoded defaults: `order = 2147483647` (max int, default profile ordering),
`tags = []` (default profile cannot have tags).

### Media Management

**Source:** `mediaManagement/syncer.ts`, `handler.ts`

Three independent configs, each following a GET-merge-PUT pattern: fetch the
full Arr config, overwrite only PCD-managed fields, PUT it back.

| Config              | PCD tables                        | Arr endpoint            |
| ------------------- | --------------------------------- | ----------------------- |
| Media Settings      | radarr/sonarr_media_settings      | /config/mediamanagement |
| Naming              | radarr/sonarr_naming              | /config/naming          |
| Quality Definitions | radarr/sonarr_quality_definitions | /qualitydefinition      |

Naming fields differ by app: Radarr has movie format and folder format. Sonarr
adds standard/daily/anime episode formats, series folder, season folder, and
multi-episode style.

Quality definitions match PCD quality names to Arr API names via the same
mapping table, then update `minSize`, `maxSize`, and `preferredSize` per tier.
PCD stores 0 for "unlimited"; the transformer converts to null.

On Sonarr v5 the definitions step is skipped: the v3 definitions endpoint
there writes the sizes into every profile on the instance, managed or not.
The selection is instead applied by the quality profile sync (see above). The
skip is recorded as a note on the section result (`SyncResult.notes`), which
appears in the job output line and the sync notification summary.

## Entity Sync

**Source:** `entitySync.ts`

Targeted single-entity sync executed inline (no job queue). Used when the UI
saves an entity and the user wants to push immediately. Supported types:
quality profiles, custom formats, regular expressions (cascading to all CFs
using the regex), delay profiles, naming, quality definitions, and media
settings.

Entity sync uses the same transform logic as batch sync but operates on a
single entity. For quality profiles, targeted sync first syncs the profile's
referenced CFs before creates and updates so newly scored formats have Arr IDs
before the profile payload is built. Quality profile pushes apply the same
size rules as batch sync on Sonarr v5. A quality definitions push to a Sonarr
v5 instance re-pushes every synced profile that takes its sizes from that
config (its own choice, or no choice while the config is the instance's
selection); with no such profile the push reports `skipped` with a reason,
which the sync prompt shows as a neutral row.

## Cleanup

### Config Cleanup

**Source:** `cleanup.ts`

Scans an Arr instance for custom formats and quality profiles that exist on the
instance but are not referenced by current sync selections. The scan compares
the Arr's full list against the expected set derived from sync config.

Deletion order: CFs first, then QPs. Quality profiles assigned to media return
HTTP 500 from the Arr API and are skipped with a warning.

### Entity Cleanup

**Source:** `entityCleanup.ts`

Detects media removed from TMDB/TVDB by reading the Arr health API. Health
messages with source `RemovedMovieCheck` (Radarr) or `RemovedSeriesCheck`
(Sonarr) contain external IDs. The system extracts these IDs via regex, matches
them against the library, and offers scan/delete operations.

## Drift Detection

See [drift.md](./drift.md).

Drift detection checks whether Arr still matches what Profilarr would sync now.
It may reuse sync transformers to build expected state, but it does not sync,
repair, or cleanup.

Drift currently covers custom formats, quality profiles, and the default delay
profile. Media management coverage (naming, media settings, quality
definitions) is planned as a follow-up.

For custom formats and quality profiles, drift is computed per-database. Each
database's expected state is built independently (no cross-database dedup), so
overlapping entities appear in every database that manages them. If a
higher-priority database overwrites a lower-priority database's entity, the
lower-priority database reports drift for that entity. This is intentional:
it gives visibility into which databases conflict and what each one expects.
Drift counts are raw sums across databases (the same entity drifted in two
databases counts as two).

After a successful sync that touched Arr, the sync handler enqueues an
`arr.drift` job for the same instance so the drift status (and the per-section
progress chips on the sync page) reflect the new state without waiting for the
next scheduled drift run. Gated on `FEATURES.drift` and per-instance drift
settings.

## Impact Analysis

**Source:** `affectedArrs.ts`

Answers "which Arr instances would be affected by editing this entity?" The
dependency graph traverses: regex -> CFs using it -> QPs referencing those CFs
-> instances syncing those QPs. Used by the UI to show affected instances before
pushing changes. Supports all entity types.

## Error Handling and Recovery

- **Per-item isolation**: Each CF or QP push is wrapped in try/catch. A single
  failed item does not abort the section.
- **No rollback**: Operations are independent. A partially synced section leaves
  the instance in a valid (if incomplete) state. Retrying picks up where it left
  off because name-based matching converts creates to updates.
- **Startup recovery**: `recoverInterruptedSyncs()` resets any `in_progress`
  syncs back to `pending` so they retry on the next cycle. Called during server
  startup from `utils.ts`.
- **Atomic claim**: `claimSync()` prevents double-processing if the sync job
  fires while a previous run is still active.

## Logging and Notifications

Logging uses tagged sources per subsystem:

| Source                      | Scope                          |
| --------------------------- | ------------------------------ |
| `SyncProcessor`             | Instance grouping, scheduling  |
| `Syncer`                    | Base syncer lifecycle          |
| `Sync:QualityProfiles`      | QP create/update results       |
| `Sync:CustomFormats`        | CF create/update results       |
| `Sync:DelayProfile`         | Delay profile sync             |
| `Sync:MediaManagement`      | Media management umbrella      |
| `Sync:Naming`               | Naming config sync             |
| `Sync:MediaSettings`        | Media settings sync            |
| `Sync:QualityDefinitions`   | Quality definitions sync       |
| `EntitySync:*`              | Per-type entity sync           |
| `Cleanup` / `EntityCleanup` | Stale config and media cleanup |
| `SyncRecovery`              | Startup recovery               |

Sync notifications use the `arrSync()` definition from the
[notification system](./notifications.md). Three severities based on section
results:

| Type               | Severity | When                                 |
| ------------------ | -------- | ------------------------------------ |
| `arr.sync.success` | success  | All sections succeeded               |
| `arr.sync.partial` | warning  | Some sections succeeded, some failed |
| `arr.sync.failed`  | error    | All sections failed                  |

Each notification includes per-section summary lines with item counts and
actions (created/updated).

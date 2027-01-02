<script lang="ts">
	import { goto } from '$app/navigation';
	import Plus from '@lucide/svelte/icons/plus';
	import Tabs from '#ui/navigation/tabs/Tabs.svelte';
	import ActionsBar from '#ui/actions/ActionsBar.svelte';
	import ActionButton from '#ui/actions/ActionButton.svelte';
	import ViewToggle from '#ui/actions/ViewToggle.svelte';
	import SmartFilterBar from '#ui/filter/SmartFilterBar.svelte';
	import CloneModal from '#ui/modal/CloneModal.svelte';
	import PageMeta from '#ui/meta/PageMeta.svelte';
	import TableView from './views/TableView.svelte';
	import CardView from './views/CardView.svelte';
	import { getPersistentSearchStore } from '#stores/search.ts';
	import type { FilterFieldDef, FilterTag } from '#ui/filter/types.ts';
	import { applySmartFilters } from '#ui/filter/match.ts';
	import { createViewModeStore } from '#stores/dataPage.ts';
	import { alertStore } from '#client/alerts/store.ts';
	import type { QualityProfileTableRow } from '#shared/pcd/display.ts';
	import { copyToClipboard } from '#client/utils/clipboard.ts';
	import {
		qualityProfileLanguageLabel,
		qualityProfileSearchValues
	} from '#client/utils/entitySearch.ts';
	import type { PageData } from './$types';

	export let data: PageData;

	let cloneModalOpen = false;
	let cloneSourceName = '';

	function handleClone(event: CustomEvent<{ name: string }>) {
		cloneSourceName = event.detail.name;
		cloneModalOpen = true;
	}

	async function handleExport(event: CustomEvent<{ name: string }>) {
		const { name } = event.detail;
		try {
			const params = new URLSearchParams({
				entityType: 'quality_profile',
				name
			});
			const res = await fetch(`/databases/${data.currentDatabase.id}/export?${params}`);
			const json = await res.json();
			if (!res.ok) {
				alertStore.add('error', json.error || 'Export failed');
				return;
			}
			const copied = await copyToClipboard(JSON.stringify(json, null, 2));
			if (!copied) {
				alertStore.add('error', 'Failed to copy to clipboard');
				return;
			}
			alertStore.add('success', `Copied "${name}" to clipboard`);
		} catch {
			alertStore.add('error', 'Export failed');
		}
	}

	// ======================================================================
	// Smart Filter
	// ======================================================================

	let filterTags: FilterTag[] = [];

	const fields: FilterFieldDef<QualityProfileTableRow>[] = [
		{
			key: 'all',
			label: 'All',
			description: 'Name, tags, description, language and qualities',
			type: 'text',
			accessor: qualityProfileSearchValues
		},
		{
			key: 'name',
			label: 'Name',
			description: 'Quality profile name',
			type: 'text',
			isDefault: true,
			accessor: (item) => item.name,
			suggestions: (items) => items.map((i) => i.name).sort()
		},
		{
			key: 'tag',
			label: 'Tag',
			description: 'Assigned tag names',
			type: 'text',
			accessor: (item) => item.tags.map((t) => t.name),
			suggestions: (items) => [...new Set(items.flatMap((i) => i.tags.map((t) => t.name)))].sort()
		},
		{
			key: 'tagged',
			label: 'Tagged',
			description: 'Whether any tags are assigned',
			type: 'text',
			accessor: (item) => (item.tags.length > 0 ? 'yes' : 'no'),
			suggestions: () => ['yes', 'no']
		},
		{
			key: 'description',
			label: 'Description',
			description: 'Quality profile description',
			type: 'text',
			accessor: (item) => item.description ?? null
		},
		{
			key: 'language',
			label: 'Language',
			description: 'Configured profile language',
			type: 'text',
			accessor: qualityProfileLanguageLabel,
			suggestions: (items) => [...new Set(items.map(qualityProfileLanguageLabel))].sort()
		},
		{
			key: 'upgrades',
			label: 'Upgrades',
			description: 'Whether upgrades are allowed',
			type: 'text',
			accessor: (item) => (item.upgrades_allowed ? 'yes' : 'no'),
			suggestions: () => ['yes', 'no']
		},
		{
			key: 'formats',
			label: 'Formats',
			description: 'Number of scored custom formats',
			type: 'number',
			accessor: (item) => item.custom_formats.total
		}
	];

	$: qpSearchStore = getPersistentSearchStore(`qpSearch:${data.currentDatabase.id}`, {
		debounceMs: 150
	});
	$: qpDebouncedQueryStore = qpSearchStore.debouncedQuery;
	$: liveQuery = $qpDebouncedQueryStore;

	// ======================================================================
	// View Mode
	// ======================================================================

	const viewMode = createViewModeStore({ storageKey: 'qualityProfilesView' });

	// ======================================================================
	// Filtering
	// ======================================================================

	$: filtered = applySmartFilters(data.qualityProfiles, filterTags, fields, liveQuery);

	// Map databases to tabs
	$: tabs = data.databases.map((db) => ({
		label: db.name,
		href: `/quality-profiles/${db.id}`,
		active: db.id === data.currentDatabase.id
	}));
</script>

<PageMeta title={`${data.currentDatabase.name} · Quality Profiles`} />

<div class="space-y-6 px-4 pb-8 md:px-8">
	<!-- Tabs -->
	<Tabs {tabs} responsive />

	<!-- Actions Bar -->
	<ActionsBar>
		<SmartFilterBar
			{fields}
			items={data.qualityProfiles}
			bind:tags={filterTags}
			storageKey={`smartFilter:qualityProfiles:${data.currentDatabase.id}`}
			searchStore={qpSearchStore}
			placeholder="Filter quality profiles..."
		/>
		<ActionButton
			icon={Plus}
			tooltip="New"
			tooltipAlign="right"
			on:click={() => goto(`/quality-profiles/${data.currentDatabase.id}/new`)}
		/>
		<ViewToggle bind:value={$viewMode} />
	</ActionsBar>

	<!-- Quality Profiles Content -->
	<div class="mt-6">
		{#if data.qualityProfiles.length === 0}
			<div
				class="rounded-lg border border-neutral-200 bg-white p-8 text-center dark:border-neutral-800 dark:bg-neutral-900"
			>
				<p class="text-neutral-600 dark:text-neutral-400">
					No quality profiles found for {data.currentDatabase?.name}
				</p>
			</div>
		{:else if filtered.length === 0}
			<div
				class="rounded-lg border border-neutral-200 bg-white p-8 text-center dark:border-neutral-800 dark:bg-neutral-900"
			>
				<p class="text-neutral-600 dark:text-neutral-400">
					No quality profiles match the current filters
				</p>
			</div>
		{:else if $viewMode === 'table'}
			<TableView
				profiles={filtered}
				databaseId={data.currentDatabase.id}
				on:clone={handleClone}
				on:export={handleExport}
			/>
		{:else}
			<CardView
				profiles={filtered}
				databaseId={data.currentDatabase.id}
				on:clone={handleClone}
				on:export={handleExport}
			/>
		{/if}
	</div>
</div>

<CloneModal
	bind:open={cloneModalOpen}
	databaseId={data.currentDatabase.id}
	entityType="quality_profile"
	sourceName={cloneSourceName}
	existingNames={data.qualityProfiles.map((p) => p.name)}
	canWriteToBase={data.canWriteToBase}
/>

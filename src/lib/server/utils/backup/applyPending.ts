/**
 * Boot-time restore application.
 *
 * The restore form action stages a pending restore by writing a sentinel
 * file at `${base}/.restore-pending` containing the absolute path of the
 * archive to apply. This module's `applyPendingRestore()` runs early in
 * the boot sequence, after `config.init()` (so directories exist) but
 * before `db.initialize()` (so no SQLite handle is open), and applies
 * the staged archive in-place.
 *
 * Why boot-time, not in-process: SQLite holds memory-mapped state for
 * `-wal`/`-shm` while the DB is open. Overwriting `profilarr.db` mid-flight
 * leaves the running process reading inconsistent pages. Doing the swap
 * during the boot window where no connection exists is the only correct
 * pattern (matches Sonarr's `DatabaseRestorationService`).
 *
 * Failure model: extraction crashes leave the live `data/` untouched
 * because we extract into a separate `.restoring/` staging dir before any
 * destructive step. Crashes after the wipe but before the swap leave the
 * sentinel in place so the next boot retries cleanly. Unexpected errors
 * are logged loudly and rethrown so boot fails fast rather than continuing
 * into `db.initialize()` against a broken `data/`.
 */

import * as fs from 'node:fs/promises';
import { config } from '#utils/config/config.ts';
import { logger } from '#logger/logger.ts';
import { Database } from '#db/sqlite.ts';
import { runCommand } from '#utils/command.ts';
import { isNotFound } from '#utils/fs.ts';

const SENTINEL_NAME = '.restore-pending';
const STAGING_NAME = '.restoring';

interface ArchiveInfo {
	appVersion?: string;
	appChannel?: string;
	schemaVersion?: number | null;
	createdAt?: string;
	sanitized?: boolean;
}

async function removeIfExists(path: string, opts?: { recursive?: boolean }): Promise<void> {
	try {
		await fs.rm(path, opts);
	} catch (err) {
		if (!isNotFound(err)) throw err;
	}
}

async function readArchiveInfo(stagingDataDir: string): Promise<ArchiveInfo> {
	try {
		const raw = await fs.readFile(`${stagingDataDir}/INFO.json`, 'utf8');
		return JSON.parse(raw) as ArchiveInfo;
	} catch {
		// Older archives don't have INFO.json. Not fatal.
		return {};
	}
}

function rewriteDatabaseLocalPaths(stagedDbPath: string): number {
	const database = new Database(stagedDbPath);
	try {
		const table = database
			.prepare(
				`SELECT COUNT(*) AS count
				 FROM sqlite_master
				 WHERE type = 'table' AND name = 'database_instances'`
			)
			.get() as { count: number } | undefined;

		if (!table?.count) return 0;

		database
			.prepare(
				`UPDATE database_instances
				 SET local_path = ? || '/' || uuid
				 WHERE local_path != ? || '/' || uuid`
			)
			.run(config.paths.databases, config.paths.databases);
		return database.changes;
	} finally {
		database.close();
	}
}

export async function applyPendingRestore(): Promise<void> {
	const sentinelPath = `${config.paths.base}/${SENTINEL_NAME}`;
	const stagingPath = `${config.paths.base}/${STAGING_NAME}`;
	const dataDir = config.paths.data;

	let archivePath: string;
	try {
		archivePath = (await fs.readFile(sentinelPath, 'utf8')).trim();
	} catch (err) {
		if (isNotFound(err)) return;
		throw err;
	}

	// Verify archive still exists. If it's gone, drop the sentinel and
	// continue boot with the existing data, destroying nothing.
	try {
		await fs.stat(archivePath);
	} catch {
		await logger.error('Pending restore archive missing; aborting and clearing sentinel', {
			source: 'applyPendingRestore',
			meta: { archivePath }
		});
		await removeIfExists(sentinelPath);
		return;
	}

	// Wipe any leftover staging dir from a previously crashed apply.
	await removeIfExists(stagingPath, { recursive: true });
	await fs.mkdir(stagingPath, { recursive: true });

	// Extract into the staging dir. Live `data/` untouched at this point.
	// Skip preserving permissions or ownership: under Alpine musl 1.2.6, GNU tar
	// otherwise calls fchmodat2 as root, which returns EFAULT on QNAP 5.10 kernels.
	const tarResult = await runCommand('tar', [
		'--no-same-permissions',
		'--no-same-owner',
		'-xzf',
		archivePath,
		'-C',
		stagingPath
	]);
	if (tarResult.code !== 0) {
		const stderr = new TextDecoder().decode(tarResult.stderr).trim();
		await logger.error('Pending restore extraction failed; live data left untouched', {
			source: 'applyPendingRestore',
			meta: { archivePath, stderr, exitCode: tarResult.code }
		});
		await removeIfExists(stagingPath, { recursive: true });
		// Leave the sentinel in place: the operator may want to fix the
		// archive and retry. Failing fast prevents boot against unknown state.
		throw new Error(`Restore extraction failed (exit ${tarResult.code}): ${stderr}`);
	}

	const stagingDataDir = `${stagingPath}/data`;

	// Sanity-check the archive shape before destroying anything.
	try {
		const stat = await fs.stat(`${stagingDataDir}/profilarr.db`);
		if (!stat.isFile()) throw new Error('profilarr.db is not a file');
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		await logger.error('Staged archive missing profilarr.db; aborting', {
			source: 'applyPendingRestore',
			meta: { archivePath, error: message }
		});
		await removeIfExists(stagingPath, { recursive: true });
		// eslint-disable-next-line preserve-caught-error -- FIXME: pass the caught error as `cause`
		throw new Error(`Restore archive does not contain data/profilarr.db: ${message}`);
	}

	const info = await readArchiveInfo(stagingDataDir);
	const rewrittenDatabasePaths = rewriteDatabaseLocalPaths(`${stagingDataDir}/profilarr.db`);

	// Wipe live data dir contents we own. Anything else (e.g. a file an
	// operator manually placed) is left alone.
	await removeIfExists(`${dataDir}/profilarr.db`);
	await removeIfExists(`${dataDir}/profilarr.db-wal`);
	await removeIfExists(`${dataDir}/profilarr.db-shm`);
	await removeIfExists(`${dataDir}/databases`, { recursive: true });
	await removeIfExists(`${dataDir}/INFO.json`);

	// Move staged contents into place. Per-entry rename is atomic on the
	// same filesystem (which staging and data both are, both under base).
	for (const entry of await fs.readdir(stagingDataDir, { withFileTypes: true })) {
		const src = `${stagingDataDir}/${entry.name}`;
		const dst = `${dataDir}/${entry.name}`;
		await removeIfExists(dst, { recursive: true });
		await fs.rename(src, dst);
	}

	// Cleanup. Sentinel last so a crash anywhere above leaves it in place
	// for the next boot to retry.
	await removeIfExists(stagingPath, { recursive: true });
	await fs.rm(sentinelPath);

	await logger.info('Pending restore applied', {
		source: 'applyPendingRestore',
		meta: { archivePath, info, rewrittenDatabasePaths }
	});
}

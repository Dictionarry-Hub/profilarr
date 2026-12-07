/**
 * JobDispatcher lifecycle checks when a job_queue row is deleted while its
 * handler is running (e.g. a database or Arr instance is removed mid-job).
 */

import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import type { JobEvent } from '#server/jobs/jobEvents.ts';
import type { JobHandler, JobType } from '#server/jobs/queueTypes.ts';

describe('JobDispatcher', async () => {
	const baseDir = await mkdtemp(join(tmpdir(), 'profilarr-job-dispatcher-'));
	process.env.APP_BASE_PATH = baseDir;

	const { db } = await import('#db/db.ts');
	const { runMigrations } = await import('#db/migrations.ts');
	const { jobQueueQueries } = await import('#db/queries/jobQueue.ts');
	const { jobRunHistoryQueries } = await import('#db/queries/jobRunHistory.ts');
	const cleanup = await import('#server/jobs/cleanup.ts');
	const { jobQueueRegistry } = await import('#server/jobs/queueRegistry.ts');
	const { jobEvents } = await import('#server/jobs/jobEvents.ts');
	const { jobDispatcher } = await import('#server/jobs/dispatcher.ts');

	await db.initialize();
	await runMigrations();

	const savedHandlers = new Map<JobType, JobHandler>();
	for (const type of ['pcd.sync', 'arr.sync'] as const) {
		const original = jobQueueRegistry.get(type);
		if (original) savedHandlers.set(type, original);
	}

	afterAll(async () => {
		jobDispatcher.stop();
		for (const [type, handler] of savedHandlers) {
			jobQueueRegistry.register(type, handler);
		}
		db.close();
		await rm(baseDir, { recursive: true, force: true });
	});

	beforeEach(() => {
		jobDispatcher.stop();
		db.execute('DELETE FROM job_run_history');
		db.execute('DELETE FROM job_queue');
	});

	function waitForFinished(jobId: number): Promise<JobEvent> {
		return new Promise((resolve) => {
			const unsubscribe = jobEvents.subscribe((event) => {
				if (event.type === 'job.finished' && event.jobId === jobId) {
					unsubscribe();
					resolve(event);
				}
			});
		});
	}

	test('skips history and keeps processing when a database job is deleted mid-run', async () => {
		const deletedDbId = 42;
		const past = (offsetMs: number) => new Date(Date.now() - offsetMs).toISOString();

		jobQueueRegistry.register('pcd.sync', async () => {
			cleanup.cleanupJobsForDatabase(deletedDbId);
			return {
				status: 'success',
				output: 'Done',
				rescheduleAt: '2099-01-01T00:00:00.000Z'
			};
		});
		jobQueueRegistry.register('arr.sync', async () => ({
			status: 'success',
			output: 'Next job ok'
		}));

		const deletedJobId = jobQueueQueries.create({
			jobType: 'pcd.sync',
			runAt: past(2000),
			payload: { databaseId: deletedDbId },
			source: 'manual'
		});
		const nextJobId = jobQueueQueries.create({
			jobType: 'arr.sync',
			runAt: past(1000),
			payload: { instanceId: 7 },
			source: 'manual'
		});

		const nextFinished = waitForFinished(nextJobId);
		jobDispatcher.start();
		await nextFinished;

		await vi.waitFor(() => {
			expect(jobQueueQueries.getById(nextJobId)?.status).toStrictEqual('success');
		});

		// Deleted job did not crash, did not write history, and was not rescheduled
		expect(jobQueueQueries.getById(deletedJobId)).toStrictEqual(undefined);
		expect(jobRunHistoryQueries.getByQueueId(deletedJobId)).toStrictEqual([]);

		// Following job ran and recorded history normally
		const history = jobRunHistoryQueries.getRecent();
		expect(history.length).toStrictEqual(1);
		expect(history[0].queueId).toStrictEqual(nextJobId);
		expect(history[0].status).toStrictEqual('success');
	});

	test('still emits job.finished when an Arr job is deleted mid-run', async () => {
		const deletedArrId = 99;
		const seen: JobEvent['type'][] = [];

		jobQueueRegistry.register('arr.sync', async () => {
			cleanup.cleanupJobsForArrInstance(deletedArrId);
			return { status: 'failure', error: 'Instance removed' };
		});

		const jobId = jobQueueQueries.create({
			jobType: 'arr.sync',
			runAt: new Date(Date.now() - 1000).toISOString(),
			payload: { instanceId: deletedArrId },
			source: 'manual'
		});

		const unsubscribe = jobEvents.subscribe((event) => {
			if (event.jobId === jobId) seen.push(event.type);
		});
		const finished = waitForFinished(jobId);

		jobDispatcher.start();
		await finished;
		unsubscribe();

		expect(seen).toStrictEqual(['job.started', 'job.finished']);
		expect(jobQueueQueries.getById(jobId)).toStrictEqual(undefined);
		expect(jobRunHistoryQueries.getRecent()).toStrictEqual([]);
	});
});

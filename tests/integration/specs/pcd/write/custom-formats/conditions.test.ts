/**
 * PCD write tests: custom format conditions.
 */

import { startServer, stopServer } from '#integration/harness/server.ts';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { PORTS } from '#integration/harness/ports.ts';
import { base } from '#integration/specs/pcd/harness/fixtures.ts';
import { opCheckpoint } from '#integration/specs/pcd/harness/pcd.ts';
import { write } from '#integration/specs/pcd/harness/write.ts';

import { createScenarioFactory, userOpsSince } from '#integration/specs/pcd/write/regex/helpers.ts';
import type { ConditionData } from '#shared/pcd/display.ts';

const PORT = PORTS.pcd.writeCustomFormatConditions;
const ORIGIN = `http://localhost:${PORT}`;
const GB = 1024 * 1024 * 1024;

const { seededPcd } = createScenarioFactory(PORT, 'pcd-write-custom-format-conditions');

beforeAll(async () => {
	await startServer(PORT, { AUTH: 'off', ORIGIN }, 'preview');
});

afterAll(async () => {
	await stopServer(PORT);
});

/**
 * Context
 *   Base layer seeded with one custom format.
 *
 * Submit
 *   POST /custom-formats/{ctx.dbId}/{id}/conditions?/update with:
 *     condition.type = 'size'
 *     condition.size.minBytes = 2 GiB
 *     condition.size.maxBytes = 1 GiB
 *
 * Expect
 *   - response is a SvelteKit form failure
 *   - body contains "Max size must be greater than min size."
 *   - no user ops are written
 */
test('invalid size condition range fails without writing ops', async () => {
	const ctx = await seededPcd('invalid-size-range', [base.customFormat({ name: 'Size Format' })]);
	const checkpoint = opCheckpoint(ctx);

	const response = await write.customFormat.submitUpdateConditions(ctx, 1, [
		sizeCondition({
			minBytes: 2 * GB,
			maxBytes: GB
		})
	]);

	const body = await response.text();
	expect(
		response.status >= 400 || body.includes('"type":"failure"'),
		`Expected form action failure, got status=${response.status} body=${body}`
	).toBeTruthy();
	expect(body.includes('Max size must be greater than min size.')).toBeTruthy();
	expect(userOpsSince(ctx, checkpoint).length).toStrictEqual(0);
});

/**
 * Context
 *   Base layer seeded with one custom format.
 *
 * Submit
 *   POST /custom-formats/{ctx.dbId}/{id}/conditions?/update with:
 *     condition.type = 'size'
 *     condition.size.minBytes = -1
 *     condition.size.maxBytes = 1 GiB
 *
 * Expect
 *   - response is a SvelteKit form failure
 *   - body contains "Size values must be zero or greater."
 *   - no user ops are written
 */
test('negative size condition value fails without writing ops', async () => {
	const ctx = await seededPcd('negative-size-value', [base.customFormat({ name: 'Size Format' })]);
	const checkpoint = opCheckpoint(ctx);

	const response = await write.customFormat.submitUpdateConditions(ctx, 1, [
		sizeCondition({
			minBytes: -1,
			maxBytes: GB
		})
	]);

	const body = await response.text();
	expect(
		response.status >= 400 || body.includes('"type":"failure"'),
		`Expected form action failure, got status=${response.status} body=${body}`
	).toBeTruthy();
	expect(body.includes('Size values must be zero or greater.')).toBeTruthy();
	expect(userOpsSince(ctx, checkpoint).length).toStrictEqual(0);
});

test('zero max size with empty min fails without writing ops', async () => {
	const ctx = await seededPcd('zero-max-size', [base.customFormat({ name: 'Size Format' })]);
	const checkpoint = opCheckpoint(ctx);

	const response = await write.customFormat.submitUpdateConditions(ctx, 1, [
		sizeCondition({
			minBytes: null,
			maxBytes: 0
		})
	]);

	const body = await response.text();
	expect(
		response.status >= 400 || body.includes('"type":"failure"'),
		`Expected form action failure, got status=${response.status} body=${body}`
	).toBeTruthy();
	expect(body.includes('Max size must be greater than 0.')).toBeTruthy();
	expect(userOpsSince(ctx, checkpoint).length).toStrictEqual(0);
});

test('invalid year condition range fails without writing ops', async () => {
	const ctx = await seededPcd('invalid-year-range', [base.customFormat({ name: 'Year Format' })]);
	const checkpoint = opCheckpoint(ctx);

	const response = await write.customFormat.submitUpdateConditions(ctx, 1, [
		yearCondition({
			minYear: 2024,
			maxYear: 2020
		})
	]);

	const body = await response.text();
	expect(
		response.status >= 400 || body.includes('"type":"failure"'),
		`Expected form action failure, got status=${response.status} body=${body}`
	).toBeTruthy();
	expect(body.includes('Max year must be greater than or equal to min year.')).toBeTruthy();
	expect(userOpsSince(ctx, checkpoint).length).toStrictEqual(0);
});

test('non-positive year condition value fails without writing ops', async () => {
	const ctx = await seededPcd('non-positive-year', [base.customFormat({ name: 'Year Format' })]);
	const checkpoint = opCheckpoint(ctx);

	const response = await write.customFormat.submitUpdateConditions(ctx, 1, [
		yearCondition({
			minYear: 0,
			maxYear: 2020
		})
	]);

	const body = await response.text();
	expect(
		response.status >= 400 || body.includes('"type":"failure"'),
		`Expected form action failure, got status=${response.status} body=${body}`
	).toBeTruthy();
	expect(body.includes('Year values must be greater than zero.')).toBeTruthy();
	expect(userOpsSince(ctx, checkpoint).length).toStrictEqual(0);
});

function sizeCondition(size: { minBytes: number | null; maxBytes: number | null }): ConditionData {
	return {
		name: 'Size',
		type: 'size',
		arrType: 'all',
		negate: false,
		required: false,
		size
	};
}

function yearCondition(years: { minYear: number | null; maxYear: number | null }): ConditionData {
	return {
		name: 'Year',
		type: 'year',
		arrType: 'radarr',
		negate: false,
		required: false,
		years
	};
}

import { describe, expect, test } from 'vitest';
import { applySmartFilters } from '#ui/filter/match.ts';
import type { FilterFieldDef, FilterTag } from '#ui/filter/types.ts';

interface SampleItem {
	name: string;
	category: string;
	score: number;
}

const items: SampleItem[] = [
	{ name: 'Remux Tier 01', category: 'Quality', score: 1500 },
	{ name: 'Remux', category: 'Quality', score: 1200 },
	{ name: 'WEB-DL 1080p', category: 'Quality', score: 800 },
	{ name: 'Remux Audio', category: 'Audio', score: 400 }
];

const fields: FilterFieldDef<SampleItem>[] = [
	{ key: 'category', label: 'Category', type: 'text', accessor: (i) => i.category },
	{ key: 'name', label: 'Name', type: 'text', accessor: (i) => i.name, isDefault: true },
	{ key: 'score', label: 'Score', type: 'number', accessor: (i) => i.score }
];

function tag(field: string, value: string, negated = false): FilterTag {
	return { id: `${field}:${value}:${negated}`, field, value, negated };
}

describe('applySmartFilters', () => {
	test('filters against the default field when liveQuery is provided', () => {
		const result = applySmartFilters(items, [], fields, 'remux');
		expect(result.map((i) => i.name)).toStrictEqual(['Remux', 'Remux Tier 01', 'Remux Audio']);
	});

	test('falls back to the first field when no field is marked isDefault', () => {
		const noDefaultFields = fields.map(({ isDefault: _, ...rest }) => rest);
		const result = applySmartFilters(items, [], noDefaultFields, 'audio');
		expect(result.map((i) => i.name)).toStrictEqual(['Remux Audio']);
	});

	test('combines active tags and liveQuery with AND logic', () => {
		const result = applySmartFilters(items, [tag('category', 'Quality')], fields, 'remux');
		expect(result.map((i) => i.name)).toStrictEqual(['Remux', 'Remux Tier 01']);
	});

	test('combines negated tags and liveQuery', () => {
		const result = applySmartFilters(items, [tag('category', 'Audio', true)], fields, 'remux');
		expect(result.map((i) => i.name)).toStrictEqual(['Remux', 'Remux Tier 01']);
	});

	test('returns all items unchanged for empty or whitespace liveQuery without tags', () => {
		expect(applySmartFilters(items, [], fields, '')).toBe(items);
		expect(applySmartFilters(items, [], fields, '   ')).toBe(items);
	});

	test('ranks exact liveQuery matches ahead of partial matches', () => {
		const result = applySmartFilters(items, [], fields, 'Remux');
		expect(result[0].name).toBe('Remux');
		expect(result.map((i) => i.name)).toStrictEqual(['Remux', 'Remux Tier 01', 'Remux Audio']);
	});
});

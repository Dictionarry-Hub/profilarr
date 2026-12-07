import { expect } from 'vitest';
import { BaseTest } from '#tests/unit/base/BaseTest.ts';
import {
	transformCustomFormat,
	type PcdCustomFormat
} from '#server/sync/customFormats/transformer.ts';

function customFormat(conditions: PcdCustomFormat['conditions']): PcdCustomFormat {
	return {
		id: 1,
		name: 'Size Format',
		includeInRename: false,
		conditions
	};
}

class CustomFormatTransformerTest extends BaseTest {
	runTests(): void {
		this.test('converts stored size bytes to Arr GB fields', () => {
			const result = transformCustomFormat(
				customFormat([
					{
						name: 'Size',
						type: 'size',
						arrType: 'all',
						negate: false,
						required: false,
						size: {
							minBytes: 1024 * 1024 * 1024,
							maxBytes: 2 * 1024 * 1024 * 1024
						}
					}
				]),
				'radarr'
			);

			expect(result.specifications).toStrictEqual([
				{
					name: 'Size',
					implementation: 'SizeSpecification',
					negate: false,
					required: false,
					fields: [
						{ name: 'min', value: 1 },
						{ name: 'max', value: 2 }
					]
				}
			]);
		});

		this.test('maps empty max size to the unbounded sentinel GB value', () => {
			const result = transformCustomFormat(
				customFormat([
					{
						name: 'Size',
						type: 'size',
						arrType: 'all',
						negate: false,
						required: false,
						size: {
							minBytes: 15 * 1024 * 1024 * 1024,
							maxBytes: null
						}
					}
				]),
				'radarr'
			);

			expect(result.specifications[0].fields).toStrictEqual([
				{ name: 'min', value: 15 },
				{ name: 'max', value: 100000 }
			]);
		});

		this.test('keeps empty max size strictly greater than a large min size', () => {
			const result = transformCustomFormat(
				customFormat([
					{
						name: 'Size',
						type: 'size',
						arrType: 'all',
						negate: false,
						required: false,
						size: {
							minBytes: 150000 * 1024 * 1024 * 1024,
							maxBytes: null
						}
					}
				]),
				'sonarr'
			);

			expect(result.specifications[0].fields).toStrictEqual([
				{ name: 'min', value: 150000 },
				{ name: 'max', value: 150001 }
			]);
		});

		this.test('maps empty min size to 0 and both empty size bounds to 0..100000', () => {
			const onlyMax = transformCustomFormat(
				customFormat([
					{
						name: 'Size',
						type: 'size',
						arrType: 'all',
						negate: false,
						required: false,
						size: { minBytes: null, maxBytes: 10 * 1024 * 1024 * 1024 }
					}
				]),
				'sonarr'
			);
			expect(onlyMax.specifications[0].fields).toStrictEqual([
				{ name: 'min', value: 0 },
				{ name: 'max', value: 10 }
			]);

			const bothEmpty = transformCustomFormat(
				customFormat([
					{
						name: 'Size',
						type: 'size',
						arrType: 'all',
						negate: false,
						required: false,
						size: { minBytes: null, maxBytes: null }
					}
				]),
				'sonarr'
			);
			expect(bothEmpty.specifications[0].fields).toStrictEqual([
				{ name: 'min', value: 0 },
				{ name: 'max', value: 100000 }
			]);
		});

		this.test('maps empty year bounds to valid Arr year limits', () => {
			const result = transformCustomFormat(
				customFormat([
					{
						name: 'After 2020',
						type: 'year',
						arrType: 'radarr',
						negate: false,
						required: false,
						years: { minYear: 2020, maxYear: null }
					},
					{
						name: 'Before 2000',
						type: 'year',
						arrType: 'radarr',
						negate: false,
						required: false,
						years: { minYear: null, maxYear: 2000 }
					},
					{
						name: 'Pre 1900',
						type: 'year',
						arrType: 'radarr',
						negate: false,
						required: false,
						years: { minYear: null, maxYear: 1850 }
					},
					{
						name: 'Far Future',
						type: 'year',
						arrType: 'radarr',
						negate: false,
						required: false,
						years: { minYear: 2200, maxYear: null }
					}
				]),
				'radarr'
			);

			expect(result.specifications.map((s) => [s.name, s.fields])).toStrictEqual([
				[
					'After 2020',
					[
						{ name: 'min', value: 2020 },
						{ name: 'max', value: 2100 }
					]
				],
				[
					'Before 2000',
					[
						{ name: 'min', value: 1900 },
						{ name: 'max', value: 2000 }
					]
				],
				[
					'Far Future',
					[
						{ name: 'min', value: 2200 },
						{ name: 'max', value: 2200 }
					]
				],
				[
					'Pre 1900',
					[
						{ name: 'min', value: 1 },
						{ name: 'max', value: 1850 }
					]
				]
			]);
		});
	}
}

const test = new CustomFormatTransformerTest();
test.runTests();

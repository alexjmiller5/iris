import { describe, expect, it } from 'vitest';
import { chartRows, type ChartRange } from './chart-rows';

const rows = [
	{ day: '2026-03-02', amount: 10, kind: 'Food' },
	{ day: '2026-03-03T09:30', amount: 5, kind: 'Rent' },
	{ day: '2026-03-20', amount: 2, kind: 'Food' },
	{ day: '2026-05-01', amount: 4, kind: null },
	{ day: null, amount: 99, kind: 'Food' },
	{ day: 'not a date', amount: 99, kind: 'Food' }
];

describe('chartRows', () => {
	it('sums a value per month, keeps empty months and skips undated rows', () => {
		expect(chartRows(rows, { x: 'day', bucket: 'month', measure: 'sum', value: 'amount' })).toEqual(
			{
				labels: ['Mar 2026', 'Apr 2026', 'May 2026'],
				series: [{ name: '', values: [17, 0, 4] }],
				skipped: 2,
				days: { min: '2026-03-02', max: '2026-05-01', start: '2026-03-02', end: '2026-05-01' }
			}
		);
	});

	it('counts per week starting Monday and per day', () => {
		const weeks = chartRows(rows.slice(0, 3), { x: 'day', bucket: 'week', measure: 'count' });
		expect(weeks.labels).toEqual(['Mar 2, 2026', 'Mar 9, 2026', 'Mar 16, 2026']);
		expect(weeks.series[0].values).toEqual([2, 0, 1]);
		const days = chartRows(rows.slice(0, 2), { x: 'day', bucket: 'day', measure: 'count' });
		expect(days.labels).toEqual(['Mar 2, 2026', 'Mar 3, 2026']);
	});

	it('splits into named series in a stable order', () => {
		const result = chartRows(rows, {
			x: 'day',
			bucket: 'month',
			measure: 'sum',
			value: 'amount',
			series: 'kind'
		});
		expect(result.series).toEqual([
			{ name: 'Food', values: [12, 0, 0] },
			{ name: 'Rent', values: [5, 0, 0] },
			{ name: 'No value', values: [0, 0, 4] }
		]);
	});

	it('averages only the rows that hold a number, leaving gaps empty', () => {
		const result = chartRows(
			[
				{ kind: 'Food', amount: 10 },
				{ kind: 'Food', amount: 20 },
				{ kind: 'Food', amount: null },
				{ kind: 'Rent', amount: 'x' }
			],
			{ x: 'kind', measure: 'average', value: 'amount' }
		);
		expect(result.labels).toEqual(['Food', 'Rent']);
		expect(result.series[0].values).toEqual([15, null]);
	});

	it('groups labels, with true and false for flags and empty last', () => {
		const result = chartRows([{ done: 1 }, { done: 0 }, { done: 1 }, { done: null }], {
			x: 'done',
			measure: 'count'
		});
		expect(result.labels).toEqual(['0', '1', 'No value']);
		expect(result.series[0].values).toEqual([1, 2, 1]);
	});

	it('reads an instant on its local day', () => {
		const local = new Date(2026, 2, 5, 23, 30).toISOString();
		expect(
			chartRows([{ day: local }], { x: 'day', bucket: 'day', measure: 'count' }).labels
		).toEqual(['Mar 5, 2026']);
	});

	const base = { x: 'day', measure: 'sum', value: 'amount', bucket: 'month' } as const;

	it('groups by year and limits the drawn days', () => {
		const old = [{ day: '2024-06-01', amount: 7 }, ...rows];
		expect(chartRows(old, { ...base, bucket: 'year' })).toMatchObject({
			labels: ['2024', '2025', '2026'],
			series: [{ values: [7, 0, 21] }]
		});
		expect(chartRows(old, { ...base, start: '2026-03-03', end: '2026-03-31' })).toMatchObject({
			labels: ['Mar 2026'],
			series: [{ values: [7] }],
			days: { min: '2024-06-01', max: '2026-05-01', start: '2026-03-03', end: '2026-03-31' }
		});
	});

	it('anchors a relative range to the last recorded day', () => {
		const days = (range: ChartRange) => chartRows(rows, { ...base, range }).days?.start;
		expect(days('last_7_days')).toBe('2026-04-25');
		expect(days('last_30_days')).toBe('2026-04-02');
		expect(days('month_to_date')).toBe('2026-05-01');
		expect(days('year_to_date')).toBe('2026-03-02');
	});

	it('adds a running total from the start of the range', () => {
		expect(
			chartRows(rows, { ...base, running: true, start: '2026-03-03', end: '2026-05-01' }).series[0]
				.values
		).toEqual([7, 7, 11]);
	});

	it('reads a level on the last recorded day and never adds days together', () => {
		const levels = [
			{ day: '2026-01-10', amount: 5, kind: 'A' },
			{ day: '2026-01-31', amount: 6, kind: 'A' },
			{ day: '2026-01-31', amount: 1, kind: 'B' },
			{ day: '2026-03-01', amount: 9, kind: 'A' }
		];
		expect(chartRows(levels, { ...base, measure: 'closing', series: 'kind' }).series).toEqual([
			{ name: 'A', values: [6, null, 9] },
			{ name: 'B', values: [1, null, 0] }
		]);
	});

	it('averages the visible series over 14 days, scaled to the bucket', () => {
		const daily = Array.from({ length: 28 }, (_, i) => ({
			day: `2026-02-${String(i + 1).padStart(2, '0')}`,
			amount: 2,
			kind: i % 2 ? 'A' : 'B'
		}));
		expect(
			chartRows(daily, { ...base, bucket: 'week', trailing: true, start: '2026-02-16' }).average
		).toEqual([14, 12]);
		expect(
			chartRows(daily, {
				...base,
				bucket: 'day',
				series: 'kind',
				hidden: ['A'],
				trailing: true,
				start: '2026-02-28'
			}).average
		).toEqual([1]);
	});
});

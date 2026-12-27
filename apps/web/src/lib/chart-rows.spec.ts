import { describe, expect, it } from 'vitest';
import { chartRows } from './chart-rows';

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
				skipped: 2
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
});

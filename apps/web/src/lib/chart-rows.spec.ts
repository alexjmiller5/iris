import { describe, expect, it } from 'vitest';
import { chartRows, markerSpan, type ChartRange } from './chart-rows';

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
				starts: ['2026-03-01', '2026-04-01', '2026-05-01'],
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

	it('shows a level as its change per bucket when its running total is off', () => {
		const levels = [
			{ day: '2026-01-10', amount: 5, kind: 'A' },
			{ day: '2026-01-31', amount: 6, kind: 'A' },
			{ day: '2026-01-31', amount: 1, kind: 'B' },
			{ day: '2026-03-01', amount: 9, kind: 'A' }
		];
		const change = (extra = {}) =>
			chartRows(levels, { ...base, measure: 'closing', series: 'kind', running: false, ...extra })
				.series;
		// Nothing is recorded before the first bucket, so its change is unknown, never the whole level.
		expect(change()).toEqual([
			{ name: 'A', values: [null, null, 3] },
			{ name: 'B', values: [null, null, -1] }
		]);
		// A later range starts from the level recorded before it.
		expect(change({ start: '2026-02-01', end: '2026-03-01' })).toEqual([
			{ name: 'A', values: [null, 3] },
			{ name: 'B', values: [null, -1] }
		]);
		expect(change({ running: true })).toEqual(change({ running: undefined }));
		expect(change({ running: true })[0].values).toEqual([6, null, 9]);
	});

	it("averages a level's daily change, a running total and an average over 14 days", () => {
		const daily = Array.from({ length: 28 }, (_, i) => ({
			day: `2026-02-${String(i + 1).padStart(2, '0')}`,
			amount: 2 * (i + 1)
		}));
		const average = (extra: object) =>
			chartRows(daily, { ...base, trailing: true, ...extra }).average;
		// The level rises 2 a day: 28 days of it.
		expect(average({ measure: 'closing', running: false })).toEqual([56]);
		// The running total's own level over its last 14 days, counted from the range start.
		const flat = daily.map((row) => ({ ...row, amount: 1 }));
		expect(chartRows(flat, { ...base, trailing: true, running: true }).average).toEqual([21.5]);
		expect(
			chartRows(flat, {
				...base,
				trailing: true,
				running: true,
				start: '2026-02-15',
				end: '2026-02-28'
			}).average
		).toEqual([7.5]);
		expect(
			chartRows(flat, {
				...base,
				trailing: true,
				running: true,
				fromFirst: true,
				start: '2026-02-15',
				end: '2026-02-28'
			}).average
		).toEqual([21.5]);
		// An average of the last 14 days' rows: 30 to 56, with the hub's counts respected.
		expect(average({ measure: 'average' })).toEqual([43]);
		expect(
			chartRows([...daily, { day: '2026-02-28', amount: 100 }], {
				...base,
				trailing: true,
				measure: 'average'
			}).average
		).toEqual([46.8]);
		// A curve: only the last 14 days count, and one record alone has no change.
		const curve = daily.map((row, i) => ({ ...row, amount: (i + 1) ** 2 }));
		const moving = { ...base, trailing: true, measure: 'closing', running: false } as const;
		expect(chartRows(curve, moving).average).toEqual([1176]);
		expect(chartRows([curve[0], { day: '2026-03-20', amount: 5 }], moving).average?.[0]).toBeNull();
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

	it('counts the rows open at the end of each day, from their start to the day before they end', () => {
		const open = (extra = {}) =>
			chartRows(
				[
					{ from: '2026-01-05', to: '2026-01-07', lane: 'A' },
					{ from: '2026-01-06', to: null, lane: 'B' },
					{ from: '2026-01-06', to: '2026-01-06', lane: 'A' },
					{ from: null, to: null, lane: 'A' },
					{ from: '2026-03-01', to: null, lane: 'A' }
				],
				{ x: 'from', ends: 'to', measure: 'open', bucket: 'day', timeZone: 'UTC', ...extra },
				new Date('2026-01-08T12:00:00Z')
			);
		expect(open()).toMatchObject({
			series: [{ name: '', values: [1, 2, 1, 1] }],
			skipped: 1,
			days: { min: '2026-01-05', max: '2026-01-08' }
		});
		expect(open({ series: 'lane' }).series).toEqual([
			{ name: 'A', values: [1, 1, 0, 0] },
			{ name: 'B', values: [0, 1, 1, 1] }
		]);
		expect(open({ bucket: 'month' }).series[0].values).toEqual([1]);
		// Off, an open count is how many more or fewer rows were open than the day before.
		expect(open({ running: false }).series[0].values).toEqual([1, 1, -1, 0]);
		expect(
			open({ running: false, start: '2026-01-06', end: '2026-01-08' }).series[0].values
		).toEqual([1, -1, 0]);
	});

	it('puts a time before the day boundary on the day before, in the chosen zone', () => {
		const day = (when: string, extra = {}) =>
			chartRows([{ when }], {
				x: 'when',
				measure: 'count',
				bucket: 'day',
				timeZone: 'America/New_York',
				dayStart: 180,
				...extra
			}).starts;
		expect(day('2026-07-02T06:59:00.000Z')).toEqual(['2026-07-01']);
		expect(day('2026-07-02T07:00:00.000Z')).toEqual(['2026-07-02']);
		// The clocks went forward that night; 03:30 is still after the boundary.
		expect(day('2026-03-08T07:30:00.000Z')).toEqual(['2026-03-08']);
		expect(day('2026-07-02T06:59:00.000Z', { dayStart: undefined })).toEqual(['2026-07-02']);
		expect(day('2026-07-02T02:30')).toEqual(['2026-07-01']);
		expect(day('2026-07-02')).toEqual(['2026-07-02']);
	});

	it('can count a running total from the first record', () => {
		const rows = [
			{ on: '2026-01-10', n: 5, who: 'A' },
			{ on: '2026-02-10', n: 2, who: 'B' }
		];
		const config = {
			x: 'on',
			value: 'n',
			measure: 'sum',
			bucket: 'month',
			series: 'who',
			running: true,
			start: '2026-02-01',
			end: '2026-02-10'
		} as const;
		expect(chartRows(rows, config).series).toEqual([{ name: 'B', values: [2] }]);
		expect(chartRows(rows, { ...config, fromFirst: true }).series).toEqual([
			{ name: 'A', values: [5] },
			{ name: 'B', values: [2] }
		]);
	});

	it('places a marker at its date inside a bucket and clips it to the days drawn', () => {
		const chart = {
			starts: ['2026-01-01', '2026-02-01'],
			days: { min: '2026-01-10', max: '2026-02-20', start: '2026-01-10', end: '2026-02-20' }
		};
		expect(markerSpan(chart, 'month', '2026-02-15')).toEqual({ from: 1.5, to: 1 + 15 / 28 });
		expect(markerSpan(chart, 'month', '2025-12-01', '2026-02-14')).toEqual({
			from: 9 / 31,
			to: 1.5
		});
		expect(markerSpan(chart, 'month', '2025-12-01')).toBeNull();
		expect(markerSpan(chart, 'month', '2026-02-21')).toBeNull();
	});
});

describe('rows the hub added up', () => {
	it('count, sum and average as the rows they stand for', () => {
		const totals = [
			{ kind: 'Food', amount: 30, _rows: 3, _values: 2 },
			{ kind: 'Food', amount: 5, _rows: 1, _values: 1 }
		];
		const of = (measure: 'count' | 'sum' | 'average') =>
			chartRows(totals, { x: 'kind', measure, value: 'amount' }).series[0].values;
		expect([of('count'), of('sum'), of('average')]).toEqual([[4], [35], [35 / 3]]);
	});
	it('open on a day by how many rows started and ended', () => {
		const open = chartRows(
			[{ from: '2026-01-01', to: '2026-01-03', _rows: 5 }],
			{ x: 'from', ends: 'to', bucket: 'day', measure: 'open' },
			new Date('2026-01-04T12:00:00')
		);
		expect(open.series[0].values).toEqual([5, 5, 0, 0]);
	});
});

it('keeps every hour on a number axis, in number order', () => {
	const result = chartRows([{ hour: 11 }, { hour: 9 }, { hour: 9 }], {
		x: 'hour',
		measure: 'count'
	});
	expect(result.labels).toEqual(['9', '10', '11']);
	expect(result.series[0].values).toEqual([2, 0, 1]);
});

describe('a timeline', () => {
	const config = {
		x: 'from',
		ends: 'to',
		series: 'app',
		kind: 'timeline',
		measure: 'count',
		bucket: 'day',
		timeZone: 'America/New_York'
	} as const;
	it('splits a row at midnight in the zone of the chart', () => {
		const result = chartRows(
			[
				{ from: '2026-07-02T03:30:00.000Z', to: '2026-07-02T04:15:00.000Z', app: 'Maps' },
				{ from: '2026-07-02T09:00', to: '2026-07-02T09:30', app: 'Mail' },
				{ from: '2026-07-04T12:00:00.000Z', to: null, app: 'Mail' }
			],
			config
		);
		expect(result.starts).toEqual(['2026-07-01', '2026-07-02']);
		expect(result.spans).toEqual([
			{ name: 'Maps', day: 0, from: 23.5, to: 24 },
			{ name: 'Maps', day: 1, from: 0, to: 0.25 },
			{ name: 'Mail', day: 1, from: 9, to: 9.5 }
		]);
		expect(result.series).toEqual([
			{ name: 'Mail', values: [0, 30] },
			{ name: 'Maps', values: [30, 15] }
		]);
		expect(result.skipped).toBe(1);
	});
	it('keeps the true length across a clock change and reads empty rows as range only', () => {
		const result = chartRows(
			[
				{ from: '2026-03-08T06:30:00.000Z', to: '2026-03-08T07:30:00.000Z', app: 'Maps' },
				{ from: '2026-03-01T12:00:00.000Z', to: '2026-03-01T12:00:00.000Z', _rows: 0 }
			],
			{ ...config, range: 'last_7_days' }
		);
		expect(result.spans).toEqual([{ name: 'Maps', day: 6, from: 1.5, to: 2.5 }]);
		expect(result.days?.min).toBe('2026-03-01');
	});
});

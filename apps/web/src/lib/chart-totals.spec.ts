import { expect, it, vi } from 'vitest';
import type { Property } from 'iris-core/client';
import { fetchTotals, totalsKey, totalsRequest } from './chart-totals';
import type { ChartSettings } from './chart-view';

const types = new Map(
	Object.entries({ day: 'date', from: 'datetime', to: 'datetime', app: 'text' }).map(
		([col, type]) => [col, { col, type } as Property]
	)
);
const query = {
	table: 'usage',
	filters: [{ column: 'app', op: 'ne', value: 'Clock' }],
	sort: [{ column: 'day', direction: 'asc' }],
	calendar: { today: '2026-01-02' }
};
const bars: ChartSettings = {
	kind: 'bar',
	x: 'day',
	bucket: 'week',
	measure: 'sum',
	value: 'minutes',
	series: 'app'
};
const line: ChartSettings = {
	kind: 'timeline',
	x: 'from',
	ends: 'to',
	bucket: 'day',
	measure: 'count',
	series: 'app',
	range: 'last_7_days'
};

it('asks the hub for the amounts a chart adds up, and names them as its column', async () => {
	const request = totalsRequest(query, bars, types);
	expect(request).toEqual({
		view: { table: 'usage', filters: query.filters, groups: undefined, calendar: query.calendar },
		by: ['day', 'app'],
		hours: [],
		sum: 'minutes'
	});
	const post = vi.fn(async () => ({
		data: { rows: [{ day: '2026-01-01', app: 'Maps', _rows: 2, _sum: 9, _values: 2 }] }
	}));
	expect(await fetchTotals(post, request, bars)).toEqual([
		{ day: '2026-01-01', app: 'Maps', _rows: 2, minutes: 9, _values: 2 }
	]);
	expect(totalsRequest(query, { ...bars, x: 'from' }, types).hours).toEqual(['from']);
});

it('keeps stored totals for another day or width, not for another filter', () => {
	const key = (q: object, chart: ChartSettings) =>
		totalsKey(totalsRequest({ ...query, ...q }, chart, types), chart);
	expect(key({ calendar: { today: '2026-01-03' } }, { ...bars, bucket: 'day' })).toBe(
		key({}, bars)
	);
	expect(key({ filters: [] }, bars)).not.toBe(key({}, bars));
	expect(key({}, { ...line, range: 'last_30_days' })).not.toBe(key({}, line));
});

it('fetches only the rows of the days a timeline draws, and knows the whole range', async () => {
	const piece = { from: '2026-03-20T10:00:00.000Z', to: '2026-03-20T10:05:00.000Z', app: 'Maps' };
	const post = vi
		.fn()
		.mockResolvedValueOnce({
			data: { rows: [{ from: '2026-03-20T10:00:00.000Z' }, { from: '2026-01-01T05:00:00.000Z' }] }
		})
		.mockResolvedValueOnce({ data: { rows: [{ ...piece, _rows: 1 }] } });
	const rows = await fetchTotals(post, totalsRequest(query, line, types), line);
	expect(post.mock.calls[0][1]).toMatchObject({ by: ['from'], hours: ['from'] });
	expect(post.mock.calls[1][1]).toMatchObject({
		by: ['from', 'to', 'app'],
		view: {
			filters: [
				...query.filters,
				{ column: 'from', op: 'gte', value: '2026-03-13' },
				{ column: 'from', op: 'lt', value: '2026-03-22' }
			]
		}
	});
	expect(rows.map((row) => [row.from, row._rows])).toEqual([
		[piece.from, 1],
		['2026-01-01T05:00:00.000Z', 0],
		['2026-03-20T10:00:00.000Z', 0]
	]);
});

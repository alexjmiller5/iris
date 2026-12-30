import type { Property, Row } from 'iris-core/client';
import { addDays, chartDays } from './chart-rows';
import type { ChartSettings } from './chart-view';

/** A chart needs every row, but a device may hold only the recent ones: the hub adds the
 * rest up. The settings name stored columns here, not grid column ids. */
type Post = (route: string, body: Row) => Promise<{ data: unknown }>;
type Query = Record<string, unknown> & { filters?: unknown[] };

export function totalsRequest(query: Query, chart: ChartSettings, types: Map<string, Property>) {
	const { table, filters, groups, calendar } = query;
	const timeline = chart.kind === 'timeline';
	const by = [chart.x, chart.ends, chart.series].filter(
		(column, i, all): column is string => Boolean(column) && all.indexOf(column) === i
	);
	const timed = (column: string) =>
		['datetime', 'date_or_datetime'].includes(types.get(column)?.type ?? '');
	return {
		view: { table, filters, groups, calendar },
		by,
		// shortcut: a day read from whole hours is off in half-hour zones; send minutes there.
		...(timeline ? {} : { hours: by.filter(timed) }),
		...(chart.value && !timeline ? { sum: chart.value } : {})
	};
}

/** Everything that decides the totals but the moment: relative dates move on by themselves. */
export function totalsKey(
	request: ReturnType<typeof totalsRequest>,
	{ kind, range, start, end }: ChartSettings
) {
	const { view, ...rest } = request;
	return JSON.stringify([
		{ ...view, calendar: undefined },
		rest,
		kind === 'timeline' ? [range, start, end] : null
	]);
}

export async function fetchTotals(
	post: Post,
	request: ReturnType<typeof totalsRequest>,
	chart: ChartSettings
): Promise<Row[]> {
	const totals = async (body: Row) =>
		((await post('/v1/rows/totals', body)).data as { rows: Row[] }).rows;
	const value = chart.value;
	if (chart.kind !== 'timeline')
		return (await totals(request)).map(({ _sum, ...row }) =>
			value ? { ...row, [value]: _sum } : row
		);
	// A timeline draws single rows, so only those of the days on screen are fetched. Two rows
	// that last no time keep the first and last day known to the range below the chart.
	const x = chart.x;
	const hours = (await totals({ view: request.view, by: [x], hours: [x] }))
		.map((row) => row[x])
		.filter((at): at is string => typeof at === 'string')
		.sort();
	if (!hours.length) return [];
	const edges = [hours[0], hours[hours.length - 1]];
	const days = chartDays(chart, edges[0].slice(0, 10), edges[1].slice(0, 10));
	// A day in any zone lies within the UTC days beside it.
	const rows = await totals({
		...request,
		view: {
			...request.view,
			filters: [
				...(request.view.filters ?? []),
				{ column: x, op: 'gte', value: addDays(days.start, -1) },
				{ column: x, op: 'lt', value: addDays(days.end, 2) }
			]
		}
	});
	return [...rows, ...edges.map((at) => ({ [x]: at, [chart.ends!]: at, _rows: 0 }))];
}

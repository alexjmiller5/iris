export type ChartConfig = {
	x: string;
	bucket?: 'day' | 'week' | 'month' | 'year';
	measure: 'count' | 'sum' | 'average' | 'closing';
	value?: string;
	series?: string;
	range?: ChartRange;
	start?: string;
	end?: string;
	running?: boolean;
	/** Draw the 14-day trailing average. */
	trailing?: boolean;
	hidden?: string[];
};
export type ChartRange =
	'last_7_days' | 'last_30_days' | 'last_90_days' | 'last_year' | 'month_to_date' | 'year_to_date';
export type ChartRows = {
	labels: string[];
	series: { name: string; values: (number | null)[] }[];
	/** Rows left out because their date is empty or unreadable. */
	skipped: number;
	/** First and last recorded day, and the days drawn. Absent without dated rows. */
	days?: { min: string; max: string; start: string; end: string };
	/** The visible series together, scaled to each bucket's drawn days. */
	average?: (number | null)[];
};

const empty = 'No value';
const pad = (n: number) => String(n).padStart(2, '0');
const key = (date: Date) =>
	`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const dayLabel = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	year: 'numeric'
});
const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' });

/** The local calendar day a stored date, floating local time or instant falls on. */
function localDay(value: unknown): Date | null {
	if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
	const date = value.length === 10 ? new Date(value + 'T12:00:00') : new Date(value);
	return Number.isFinite(+date)
		? new Date(date.getFullYear(), date.getMonth(), date.getDate())
		: null;
}
function bucketStart(day: Date, bucket: NonNullable<ChartConfig['bucket']>) {
	if (bucket === 'year') return new Date(day.getFullYear(), 0, 1);
	if (bucket === 'month') return new Date(day.getFullYear(), day.getMonth(), 1);
	// weeks start Monday
	if (bucket === 'week')
		return new Date(day.getFullYear(), day.getMonth(), day.getDate() - ((day.getDay() + 6) % 7));
	return day;
}
function nextBucket(start: Date, bucket: NonNullable<ChartConfig['bucket']>) {
	return bucket === 'year'
		? new Date(start.getFullYear() + 1, 0, 1)
		: bucket === 'month'
			? new Date(start.getFullYear(), start.getMonth() + 1, 1)
			: new Date(
					start.getFullYear(),
					start.getMonth(),
					start.getDate() + (bucket === 'week' ? 7 : 1)
				);
}
const label = (value: unknown) => (value == null || value === '' ? empty : String(value));
const named = (a: string, b: string) =>
	Number(a === empty) - Number(b === empty) || a.localeCompare(b, 'en', { numeric: true });

const midnight = (day: string) => new Date(day + 'T00:00:00');
/** Calendar-day arithmetic on YYYY-MM-DD labels, safe across clock changes. */
export function addDays(day: string, days: number) {
	const date = midnight(day);
	return key(new Date(date.getFullYear(), date.getMonth(), date.getDate() + days));
}
/** The days a chart draws. Relative ranges end on the last recorded day, not today. */
export function chartDays(config: ChartConfig, min: string, max: string) {
	const clamp = (day: string) => (day < min ? min : day > max ? max : day);
	const back = { last_7_days: 6, last_30_days: 29, last_90_days: 89 };
	const start =
		config.range === 'month_to_date'
			? max.slice(0, 8) + '01'
			: config.range === 'year_to_date'
				? max.slice(0, 5) + '01-01'
				: config.range === 'last_year'
					? addDays(max, -364)
					: config.range
						? addDays(max, -back[config.range])
						: (config.start ?? min);
	return { min, max, start: clamp(start), end: clamp(config.range ? max : (config.end ?? max)) };
}

type Cell = { sum: number; n: number };
/** Aggregate loaded rows for a chart: one value per x bucket and series. */
export function chartRows(rows: Record<string, unknown>[], config: ChartConfig): ChartRows {
	const { bucket, measure } = config;
	const closing = measure === 'closing';
	const points: { x: string; name: string; number: number | null }[] = [];
	let skipped = 0;
	for (const row of rows) {
		const day = bucket ? localDay(row[config.x]) : null;
		if (bucket && !day) {
			skipped++;
			continue;
		}
		const raw = row[config.value ?? ''];
		points.push({
			x: day ? key(day) : label(row[config.x]),
			name: config.series ? label(row[config.series]) : '',
			number: measure === 'count' ? 1 : Number.isFinite(raw) ? (raw as number) : null
		});
	}
	let days: ChartRows['days'];
	if (bucket && points.length) {
		let min = points[0].x,
			max = min;
		for (const { x } of points) {
			if (x < min) min = x;
			if (x > max) max = x;
		}
		days = chartDays(config, min, max);
	}
	const drawn = days ? points.filter(({ x }) => x >= days.start && x <= days.end) : points;
	const group = (x: string) => (bucket ? key(bucketStart(midnight(x), bucket)) : x);
	const lastDay = new Map<string, string>();
	for (const { x } of closing ? drawn : [])
		if (x > (lastDay.get(group(x)) ?? '')) lastDay.set(group(x), x);

	const cells = new Map<string, Map<string, Cell>>();
	const seriesNames = new Set<string>();
	for (const { x, name, number } of drawn) {
		const at = group(x);
		// A level is never added up over days: only the bucket's last recorded day counts.
		if (closing && x !== lastDay.get(at)) continue;
		seriesNames.add(name);
		const column = cells.get(at) ?? new Map<string, Cell>();
		cells.set(at, column);
		const cell = column.get(name) ?? { sum: 0, n: 0 };
		column.set(name, cell);
		if (number !== null) {
			cell.sum += number;
			cell.n++;
		}
	}
	let keys = [...cells.keys()].sort(bucket ? undefined : named);
	if (bucket && days) {
		// An empty bucket is visibly empty, never skipped.
		const filled: string[] = [];
		const last = group(days.end);
		// shortcut: above 5,000 buckets the gaps stay closed; pick a wider bucket.
		for (
			let at = midnight(group(days.start));
			key(at) <= last && filled.length < 5000;
			at = nextBucket(at, bucket)
		)
			filled.push(key(at));
		if (filled.length < 5000) keys = filled;
	}
	const adds = measure === 'count' || measure === 'sum';
	const value = (at: string, name: string) => {
		const cell = cells.get(at)?.get(name);
		if (adds) return cell?.sum ?? 0;
		// A recorded day without this series holds none of it; an unrecorded bucket is unknown.
		if (closing) return cells.has(at) ? (cell?.sum ?? 0) : null;
		return cell?.n ? cell.sum / cell.n : null;
	};
	const series = [...seriesNames].sort(named).map((name) => {
		const values = keys.map((at) => value(at, name));
		let total = 0;
		return {
			name,
			values: config.running && adds ? values.map((n) => (total += n ?? 0)) : values
		};
	});

	let average: ChartRows['average'];
	if (config.trailing && bucket && days && measure !== 'average') {
		const shown = days;
		const hidden = new Set(config.hidden);
		const daily = new Map<string, number>();
		for (const { x, name, number } of points)
			if (!hidden.has(name) && number !== null) daily.set(x, (daily.get(x) ?? 0) + number);
		average = keys.map((at) => {
			const next = addDays(key(nextBucket(midnight(at), bucket)), -1);
			const end = next < shown.end ? next : shown.end;
			let sum = 0,
				recorded = 0;
			for (let i = 0; i < 14; i++) {
				const amount = daily.get(addDays(end, -i));
				if (amount !== undefined) {
					sum += amount;
					recorded++;
				}
			}
			if (closing) return recorded ? sum / recorded : null;
			const first = at > shown.start ? at : shown.start;
			return (sum / 14) * (Math.round((+midnight(end) - +midnight(first)) / 864e5) + 1);
		});
	}
	return {
		labels: keys.map((at) =>
			!bucket
				? at
				: bucket === 'year'
					? at.slice(0, 4)
					: (bucket === 'month' ? monthLabel : dayLabel).format(midnight(at))
		),
		series,
		skipped,
		...(days ? { days } : {}),
		...(average ? { average } : {})
	};
}

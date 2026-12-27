export type ChartConfig = {
	x: string;
	bucket?: 'day' | 'week' | 'month' | 'year';
	/** Closing sums a bucket's last recorded day; open counts rows open on its last day. */
	measure: 'count' | 'sum' | 'average' | 'closing' | 'open';
	value?: string;
	series?: string;
	/** When each row ends, for the open measure; empty means still open. */
	ends?: string;
	/** The zone and start of a day for timed values; the device's midnight without them. */
	timeZone?: string;
	dayStart?: number;
	range?: ChartRange;
	start?: string;
	end?: string;
	running?: boolean;
	/** A running total counts from the first record, not from the range start. */
	fromFirst?: boolean;
	/** Draw the 14-day trailing average. */
	trailing?: boolean;
	hidden?: string[];
};
export type ChartRange =
	'last_7_days' | 'last_30_days' | 'last_90_days' | 'last_year' | 'month_to_date' | 'year_to_date';
export type ChartRows = {
	labels: string[];
	/** The first day of each bucket on a date axis. */
	starts?: string[];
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

/** Reads the calendar day a stored date, floating local time or instant falls on. */
function dayReader({ timeZone, dayStart = 0 }: ChartConfig) {
	const clock = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	});
	return (value: unknown): string | null => {
		if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
		const date = new Date(value.length === 10 ? value + 'T12:00:00' : value);
		if (!Number.isFinite(+date)) return null;
		if (value.length === 10) return value;
		let day, minutes;
		if (/(Z|[+-]\d{2}:?\d{2})$/.test(value)) {
			const part = Object.fromEntries(
				clock.formatToParts(date).map(({ type, value }) => [type, value])
			);
			day = `${part.year}-${part.month}-${part.day}`;
			minutes = Number(part.hour) * 60 + Number(part.minute);
		} else {
			// A floating time is already wall-clock time where it happened.
			day = value.slice(0, 10);
			minutes = Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16));
		}
		return minutes < dayStart ? addDays(day, -1) : day;
	};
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

type Point = { x: string; name: string; number: number | null };
/** The rows open on every day from the first start to today, one point per day and series. */
function openPoints(
	rows: Record<string, unknown>[],
	config: ChartConfig,
	read: (value: unknown) => string | null,
	now: Date
) {
	const changes = new Map<string, Map<string, number>>();
	const today = read(now.toISOString())!;
	let first = today,
		skipped = 0;
	for (const row of rows) {
		const start = read(row[config.x]);
		if (!start) {
			skipped++;
			continue;
		}
		const end = read(row[config.ends ?? '']);
		// Opened and closed within a day, or not started yet: never open at a day's end.
		if (start > today || (end && end <= start)) continue;
		if (start < first) first = start;
		const name = config.series ? label(row[config.series]) : '';
		const series = changes.get(name) ?? new Map<string, number>();
		changes.set(name, series);
		series.set(start, (series.get(start) ?? 0) + 1);
		if (end && end <= today) series.set(end, (series.get(end) ?? 0) - 1);
	}
	const points: Point[] = [];
	for (const [name, series] of changes)
		for (let day = first, open = 0; day <= today; day = addDays(day, 1)) {
			open += series.get(day) ?? 0;
			points.push({ x: day, name, number: open });
		}
	return { points, skipped };
}

/** Where a marker sits on a date axis, in buckets from the left; null outside the days drawn. */
export function markerSpan(
	{ starts, days }: Pick<ChartRows, 'starts' | 'days'>,
	bucket: NonNullable<ChartConfig['bucket']>,
	date: string,
	end = date
) {
	if (!starts?.length || !days || date > days.end || end < days.start) return null;
	const at = (day: string) => {
		let i = starts.length - 1;
		while (i > 0 && starts[i] > day) i--;
		const from = +midnight(starts[i]);
		return i + (+midnight(day) - from) / (+nextBucket(midnight(starts[i]), bucket) - from);
	};
	const from = at(date < days.start ? days.start : date);
	return { from, to: Math.max(from, at(addDays(end > days.end ? days.end : end, 1))) };
}

type Cell = { sum: number; n: number };
/** Aggregate loaded rows for a chart: one value per x bucket and series. */
export function chartRows(
	rows: Record<string, unknown>[],
	config: ChartConfig,
	now = new Date()
): ChartRows {
	const { bucket, measure } = config;
	const closing = measure === 'closing' || measure === 'open';
	const read = dayReader(config);
	let points: Point[] = [];
	let skipped = 0;
	if (measure === 'open') ({ points, skipped } = openPoints(rows, config, read, now));
	else
		for (const row of rows) {
			const day = bucket ? read(row[config.x]) : null;
			if (bucket && !day) {
				skipped++;
				continue;
			}
			const raw = row[config.value ?? ''];
			points.push({
				x: day ?? label(row[config.x]),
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
	const earlier = new Map<string, number>();
	if (config.running && config.fromFirst && adds && days)
		for (const { x, name, number } of points)
			if (x < days.start && number !== null) {
				earlier.set(name, (earlier.get(name) ?? 0) + number);
				seriesNames.add(name);
			}
	const series = [...seriesNames].sort(named).map((name) => {
		const values = keys.map((at) => value(at, name));
		let total = earlier.get(name) ?? 0;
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
		...(bucket ? { starts: keys } : {}),
		...(days ? { days } : {}),
		...(average ? { average } : {})
	};
}

export type ChartConfig = {
	x: string;
	bucket?: 'day' | 'week' | 'month' | 'year';
	/** Closing sums a bucket's last recorded day; open counts rows open on its last day. */
	measure: 'count' | 'sum' | 'average' | 'closing' | 'open';
	value?: string;
	series?: string;
	/** A timeline draws each row from its start to its end; the others draw amounts. */
	kind?: 'bar' | 'area' | 'line' | 'timeline';
	/** When each row ends, for a timeline and the open measure; empty means still open. */
	ends?: string;
	/** The zone and start of a day for timed values; the device's midnight without them. */
	timeZone?: string;
	dayStart?: number;
	range?: ChartRange;
	start?: string;
	end?: string;
	/** Adds a count or sum up over time. A level is one already: false draws its change per bucket. */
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
	/** A timeline's pieces, by day drawn, with the hours of the day each covers. */
	spans?: { name: string; day: number; from: number; to: number }[];
};
/** Rows the hub added up stand for this many rows each, and this many numbers. */
type Totals = { _rows?: number; _values?: number };
const rowsOf = (row: Record<string, unknown>) => (row as Totals)._rows ?? 1;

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

type Point = { x: string; name: string; number: number | null; n?: number };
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
		series.set(start, (series.get(start) ?? 0) + rowsOf(row));
		if (end && end <= today) series.set(end, (series.get(end) ?? 0) - rowsOf(row));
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

/** Every piece of a row between midnights, on the clock of the chart's zone. */
function timeline(rows: Record<string, unknown>[], config: ChartConfig): ChartRows {
	const clock = new Intl.DateTimeFormat('en-CA', {
		timeZone: config.timeZone,
		dateStyle: 'short',
		timeStyle: 'medium',
		hourCycle: 'h23'
	});
	const read = (value: unknown) => {
		const at = typeof value === 'string' && value.length > 10 ? Date.parse(value) : NaN;
		if (!Number.isFinite(at)) return null;
		// A floating time is already wall-clock time where it happened.
		const local = /(Z|[+-]\d{2}:?\d{2})$/.test(value as string)
			? clock.format(at)
			: (value as string);
		const [hours, minutes, seconds = 0] = local.slice(-8).split(':').map(Number);
		return local === value
			? { at, day: local.slice(0, 10), hour: +local.slice(11, 13) + +local.slice(14, 16) / 60 }
			: { at, day: local.slice(0, 10), hour: hours + minutes / 60 + seconds / 3600 };
	};
	const pieces: { name: string; day: string; from: number; to: number }[] = [];
	let skipped = 0,
		min = '',
		max = '';
	for (const row of rows) {
		const start = read(row[config.x]),
			end = read(row[config.ends ?? '']);
		if (!start || !end || end.at < start.at) {
			skipped++;
			continue;
		}
		if (!min || start.day < min) min = start.day;
		if (start.day > max) max = start.day;
		const name = config.series ? label(row[config.series]) : '';
		// The length comes from the instants, so a clock change never stretches it.
		let from = start.hour,
			left = (end.at - start.at) / 36e5;
		for (let day = start.day; left > 0; day = addDays(day, 1), from = 0) {
			const to = Math.min(24, from + left);
			pieces.push({ name, day, from, to });
			left -= to - from;
		}
	}
	if (!min) return { labels: [], series: [], skipped, spans: [] };
	const days = chartDays(config, min, max);
	const starts: string[] = [];
	for (let day = days.start; day <= days.end && starts.length < 5000; day = addDays(day, 1))
		starts.push(day);
	const at = new Map(starts.map((day, i) => [day, i]));
	const series = new Map<string, number[]>();
	const spans = pieces.flatMap(({ name, day, from, to }) => {
		const index = at.get(day);
		if (index === undefined) return [];
		const values = series.get(name) ?? starts.map(() => 0);
		series.set(name, values);
		values[index] += (to - from) * 60;
		return [{ name, day: index, from, to }];
	});
	return {
		labels: starts.map((day) => dayLabel.format(midnight(day))),
		starts,
		series: [...series].sort(([a], [b]) => named(a, b)).map(([name, values]) => ({ name, values })),
		skipped,
		days,
		spans
	};
}

type Cell = { sum: number; n: number };
/** Aggregate loaded rows for a chart: one value per x bucket and series. */
export function chartRows(
	rows: Record<string, unknown>[],
	config: ChartConfig,
	now = new Date()
): ChartRows {
	if (config.kind === 'timeline') return timeline(rows, config);
	const { bucket, measure } = config;
	const numeric = !bucket && rows.some((row) => typeof row[config.x] === 'number');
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
				number: measure === 'count' ? rowsOf(row) : Number.isFinite(raw) ? (raw as number) : null,
				n: (row as Totals)._values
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
	for (const { x, name, number, n = 1 } of drawn) {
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
			cell.n += n;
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
	// Whole numbers close together, such as the hours of a day, leave no gap out either.
	const whole = numeric ? keys.filter((at) => at !== empty).map(Number) : [];
	const least = Math.min(...whole),
		most = Math.max(...whole);
	if (whole.length && whole.every(Number.isInteger) && most - least < 400)
		keys = [
			...Array.from({ length: most - least + 1 }, (_, i) => String(least + i)),
			...keys.filter((at) => at === empty)
		];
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
	// A level with its running total off draws how far it moved since the bucket before.
	const change = closing && config.running === false;
	const before = new Map<string, number>();
	let known = measure === 'open';
	if (change && days) {
		let last = '';
		for (const { x } of points) if (x < days.start && x > last) last = x;
		known ||= last !== '';
		for (const { x, name, number } of points)
			if (x === last) {
				before.set(name, (before.get(name) ?? 0) + (number ?? 0));
				seriesNames.add(name);
			}
	}
	const series = [...seriesNames].sort(named).map((name) => {
		const values = keys.map((at) => value(at, name));
		let total = earlier.get(name) ?? 0;
		// Nothing recorded before the first bucket leaves its change unknown, never the whole level.
		let level = known ? (before.get(name) ?? 0) : null;
		return {
			name,
			values: change
				? values.map((n) => {
						if (n === null) return null;
						const moved = level === null ? null : n - level;
						level = n;
						return moved;
					})
				: config.running && adds
					? values.map((n) => (total += n ?? 0))
					: values
		};
	});

	let average: ChartRows['average'];
	if (config.trailing && bucket && days) {
		const shown = days;
		const hidden = new Set(config.hidden);
		let daily = new Map<string, number>();
		const counts = new Map<string, number>();
		for (const { x, name, number, n = 1 } of points)
			if (!hidden.has(name) && number !== null) {
				daily.set(x, (daily.get(x) ?? 0) + number);
				counts.set(x, (counts.get(x) ?? 0) + n);
			}
		const running = Boolean(config.running && adds);
		if (running) {
			// A running total is a level on every day drawn, recorded or not.
			let total = 0;
			if (config.fromFirst) for (const [x, amount] of daily) if (x < shown.start) total += amount;
			const levels = new Map<string, number>();
			for (let day = shown.start; day <= shown.end; day = addDays(day, 1))
				levels.set(day, (total += daily.get(day) ?? 0));
			daily = levels;
		}
		const recordedDays = change ? [...daily.keys()].sort() : [];
		const span = (from: string, to: string) =>
			Math.round((+midnight(to) - +midnight(from)) / 864e5);
		average = keys.map((at) => {
			const next = addDays(key(nextBucket(midnight(at), bucket)), -1);
			const end = next < shown.end ? next : shown.end;
			const first = at > shown.start ? at : shown.start;
			if (change) {
				// The level's daily change between its last record and the one 14 days before it.
				const to = recordedDays.findLast((day) => day <= end);
				const from = recordedDays.findLast((day) => day <= addDays(end, -14));
				if (!to || !from || from === to) return null;
				return ((daily.get(to)! - daily.get(from)!) / span(from, to)) * (span(first, end) + 1);
			}
			let sum = 0,
				recorded = 0,
				rows = 0;
			for (let i = 0; i < 14; i++) {
				const day = addDays(end, -i);
				const amount = daily.get(day);
				if (amount !== undefined) {
					sum += amount;
					recorded++;
					rows += counts.get(day) ?? 0;
				}
			}
			if (measure === 'average') return rows ? sum / rows : null;
			if (closing || running) return recorded ? sum / recorded : null;
			return (sum / 14) * (span(first, end) + 1);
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

export type ChartConfig = {
	x: string;
	bucket?: 'day' | 'week' | 'month';
	measure: 'count' | 'sum' | 'average';
	value?: string;
	series?: string;
};
export type ChartRows = {
	labels: string[];
	series: { name: string; values: (number | null)[] }[];
	/** Rows left out because their date is empty or unreadable. */
	skipped: number;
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
	if (bucket === 'month') return new Date(day.getFullYear(), day.getMonth(), 1);
	// weeks start Monday
	if (bucket === 'week')
		return new Date(day.getFullYear(), day.getMonth(), day.getDate() - ((day.getDay() + 6) % 7));
	return day;
}
function nextBucket(start: Date, bucket: NonNullable<ChartConfig['bucket']>) {
	return bucket === 'month'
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

/** Aggregate loaded rows for a chart: one value per x bucket and series. */
export function chartRows(rows: Record<string, unknown>[], config: ChartConfig): ChartRows {
	const cells = new Map<string, Map<string, { sum: number; n: number }>>();
	const seriesNames = new Set<string>();
	let skipped = 0;
	for (const row of rows) {
		let x: string;
		if (config.bucket) {
			const day = localDay(row[config.x]);
			if (!day) {
				skipped++;
				continue;
			}
			x = key(bucketStart(day, config.bucket));
		} else x = label(row[config.x]);
		const name = config.series ? label(row[config.series]) : '';
		seriesNames.add(name);
		const column = cells.get(x) ?? new Map();
		cells.set(x, column);
		const cell = column.get(name) ?? { sum: 0, n: 0 };
		column.set(name, cell);
		if (config.measure === 'count') cell.n++;
		else {
			const raw = row[config.value ?? ''];
			const number = typeof raw === 'number' ? raw : NaN;
			if (Number.isFinite(number)) {
				cell.sum += number;
				cell.n++;
			}
		}
	}
	let keys = [...cells.keys()].sort(config.bucket ? undefined : named);
	if (config.bucket && keys.length) {
		// An empty bucket is visibly empty, never skipped.
		const filled: string[] = [];
		const last = keys[keys.length - 1];
		// shortcut: above 5,000 buckets the gaps stay closed; pick a wider bucket.
		for (
			let at = new Date(keys[0] + 'T00:00:00');
			key(at) <= last && filled.length < 5000;
			at = nextBucket(at, config.bucket)
		)
			filled.push(key(at));
		if (filled.length < 5000) keys = filled;
	}
	const value = (cell?: { sum: number; n: number }) =>
		config.measure === 'count'
			? (cell?.n ?? 0)
			: config.measure === 'sum'
				? (cell?.sum ?? 0)
				: cell?.n
					? cell.sum / cell.n
					: null;
	return {
		labels: keys.map((k) =>
			config.bucket
				? (config.bucket === 'month' ? monthLabel : dayLabel).format(new Date(k + 'T12:00:00'))
				: k
		),
		series: [...seriesNames]
			.sort(named)
			.map((name) => ({ name, values: keys.map((k) => value(cells.get(k)?.get(name))) })),
		skipped
	};
}

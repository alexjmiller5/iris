import type { Chart, ChartDataset } from 'chart.js';
import { chartRows, markerSpan, type ChartConfig } from './chart-rows';

export type ChartSettings = ChartConfig & {
	kind: NonNullable<ChartConfig['kind']>;
	/** The amounts are minutes, so they read as hours and minutes. */
	minutes?: boolean;
	percent?: boolean;
	hideAmounts?: boolean;
	/** Topics of the markers to show. */
	topics?: string[];
};
export type ChartMarker = {
	id: string;
	title: string | null;
	starts_on: string | null;
	ends_on?: string | null;
	color?: string | null;
	topics?: string | null;
};
/** A row of the optional `chart_values` table: the color and icon of one value charts split by. */
export type ChartValue = { title: string | null; color?: string | null; icon?: string | null };
/** Marker colors are the option color names; each borrows the nearest chart token. */
const markerTokens: Record<string, string> = {
	blue: '--chart-1',
	orange: '--chart-2',
	green: '--chart-3',
	yellow: '--chart-4',
	pink: '--chart-5',
	purple: '--chart-7',
	red: '--chart-8'
};
const charts = new WeakMap<HTMLCanvasElement, Chart>();
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export const chartColors = 24;
export function duration(minutes: number) {
	const total = Math.round(Math.abs(minutes));
	const hours = Math.floor(total / 60);
	const text = [hours && whole.format(hours) + 'h', (total % 60 || !hours) && (total % 60) + 'm']
		.filter(Boolean)
		.join(' ');
	return (minutes < 0 && total ? '-' : '') + text;
}
/** Axis steps that land on whole quarters, hours or days. */
export const durationStep = (most: number) =>
	[15, 30, 60, 120, 180, 360, 720, 1440].find((step) => most / step <= 7) ??
	Math.ceil(most / 7 / 1440) * 1440;
const clockTime = (hour: number) => {
	const minutes = Math.round(hour * 60) % 1440;
	const at = Math.floor(minutes / 60);
	return `${at % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${at < 12 ? 'AM' : 'PM'}`;
};

/** Chart.js draws a picture at its own size, so each icon is redrawn at the size of a swatch. */
const iconCanvases = new Map<string, HTMLCanvasElement>();
function iconCanvas(url: string) {
	let canvas = iconCanvases.get(url);
	if (canvas) return canvas;
	canvas = document.createElement('canvas');
	canvas.width = canvas.height = 14;
	iconCanvases.set(url, canvas);
	const image = new Image();
	image.onload = () => canvas.getContext('2d')!.drawImage(image, 0, 0, 14, 14);
	image.src = url;
	return canvas;
}
/** Shown in a tooltip before it says how many more there are. */
const tooltipRows = 20;

/** Draw a chart view's loaded rows; colors come from the workspace theme tokens. */
export async function renderChart(
	canvas: HTMLCanvasElement,
	rows: Record<string, unknown>[],
	config: ChartSettings,
	measureLabel: string,
	/** A narrow chart lists the touched bucket below instead of covering itself. */
	onPick?: (index: number) => void,
	markers: ChartMarker[] = [],
	values: ChartValue[] = []
) {
	const data = chartRows(rows, config);
	// A color belongs to a value of the whole view, so a shorter range never repaints it.
	const names = config.series
		? chartRows(rows, { x: config.series, series: config.series, measure: 'count' }).series.map(
				({ name }) => name
			)
		: [''];
	const slots = new Map(names.map((name, i) => [name, i]));
	const slot = (name: string) => slots.get(name) ?? 0;
	const looks = new Map(values.map((value) => [value.title, value]));
	const ownColor = (name: string) => {
		const color = looks.get(name)?.color;
		return color && /^#[0-9a-f]{6}$/i.test(color) ? color : undefined;
	};
	const iconOf = (name: string) => {
		const icon = looks.get(name)?.icon;
		return icon?.startsWith('https://') ? icon : undefined;
	};
	const hidden = new Set(config.hidden);
	const visible = data.series.filter(({ name }) => !hidden.has(name));
	const totals = data.labels.map((_, i) => visible.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
	const percent = Boolean(config.percent && config.measure !== 'average');
	const minutes = config.minutes || config.kind === 'timeline';
	const amount = (n: number) =>
		config.hideAmounts ? '•••' : minutes ? duration(n) : whole.format(n);
	const share = (n: number, i: number) => (totals[i] ? (100 * n) / totals[i] : 0);
	const shown = markers.flatMap((marker) => {
		const span =
			config.bucket && marker.starts_on
				? markerSpan(data, config.bucket, marker.starts_on, marker.ends_on ?? undefined)
				: null;
		const topics: string[] = JSON.parse(marker.topics || '[]');
		return span && topics.some((topic) => config.topics?.includes(topic))
			? [{ ...marker, title: config.hideAmounts ? '•••' : (marker.title ?? ''), span }]
			: [];
	});
	const result = {
		...data,
		visible,
		totals,
		slot,
		ownColor,
		iconOf,
		amount,
		share,
		markers: shown
	};
	const { Chart } = await import('chart.js/auto');
	if (!canvas.isConnected) return result;
	charts.get(canvas)?.destroy();
	// A canvas cannot read light-dark(), so each token resolves through a computed color.
	const token = (name: string) => {
		canvas.style.color = `var(${name})`;
		return getComputedStyle(canvas).color;
	};
	const [text, muted, line, surface] = ['--text', '--muted', '--line', '--chart-surface'].map(
		token
	);
	const timeline = config.kind === 'timeline';
	const bars = config.kind === 'bar' || timeline;
	// An average of averages is not a total, so only amounts stack.
	const adds = config.measure !== 'average';
	const colors = new Map<string, string>();
	const colorOf = (name: string) => {
		let color = colors.get(name);
		if (!color) {
			color = ownColor(name) ?? token('--chart-' + ((slot(name) % chartColors) + 1));
			colors.set(name, color);
		}
		return color;
	};
	const fills = new Map<string, string | CanvasPattern>();
	const fillOf = (name: string) => {
		let fill = fills.get(name);
		if (!fill) fills.set(name, (fill = paint(colorOf(name), name)));
		return fill;
	};
	const paint = (color: string, name: string) => {
		if (slot(name) < chartColors || ownColor(name)) return color;
		const tile = document.createElement('canvas');
		tile.width = tile.height = 8;
		const pen = tile.getContext('2d')!;
		pen.fillStyle = color;
		pen.fillRect(0, 0, 8, 8);
		pen.strokeStyle = surface;
		pen.lineWidth = 1.5;
		for (const x of [-8, 0, 8]) {
			pen.moveTo(x - 1, 9);
			pen.lineTo(x + 9, -1);
		}
		pen.stroke();
		return pen.createPattern(tile, 'repeat')!;
	};
	// Chart.js stacks refunds apart from spending, which breaks an area; its edges are summed here.
	const floor = data.labels.map(() => 0);
	// Chart.js slows down with the number of datasets, so stacked bars fill as few as they can:
	// the first holds each bucket's first piece, whatever its series, the second its second.
	const stacked = config.kind === 'bar' && adds;
	const pieces = data.labels.map((_, i) => (stacked ? visible.filter((s) => s.values[i]) : []));
	const spans = data.spans?.filter(({ name }) => !hidden.has(name)) ?? [];
	const seriesOf = ({ datasetIndex, dataIndex }: { datasetIndex: number; dataIndex: number }) =>
		stacked ? pieces[dataIndex]?.[datasetIndex] : visible[datasetIndex];
	const barStyle = {
		borderColor: surface,
		borderWidth: { top: 1.5 },
		borderRadius: 2,
		borderSkipped: false,
		maxBarThickness: 28
	};
	const datasets = (
		timeline
			? [
					{
						data: spans.map(({ day, from, to }) => ({ x: data.labels[day], y: [from, to] })),
						backgroundColor: spans.map(({ name }) => fillOf(name)),
						grouped: false,
						minBarLength: 1,
						maxBarThickness: 160
					}
				]
			: stacked
				? Array.from({ length: Math.max(1, ...pieces.map((list) => list.length)) }, (_, rank) => ({
						...barStyle,
						label: measureLabel,
						stack: 'values',
						data: pieces.map((list, i) => {
							const n = list[rank]?.values[i] ?? null;
							return percent && n !== null ? share(n, i) : n;
						}),
						backgroundColor: pieces.map((list) => (list[rank] ? fillOf(list[rank].name) : surface))
					}))
				: visible.map((series, order) => {
						const color = colorOf(series.name);
						const values = percent ? series.values.map((n, i) => share(n ?? 0, i)) : series.values;
						return {
							label: series.name || measureLabel,
							data:
								config.kind === 'area' && adds
									? values.map((n, i) => (floor[i] += n ?? 0))
									: values,
							borderColor: color,
							...(bars
								? { ...barStyle, backgroundColor: fillOf(series.name) }
								: {
										backgroundColor: color.startsWith('#')
											? color + '99'
											: color.replace(/^rgb\((.*)\)$/, 'rgba($1, 0.6)'),
										fill: config.kind === 'area' ? (order && adds ? '-1' : 'origin') : false,
										borderWidth: 2,
										pointRadius: data.labels.length > 1 ? 0 : 3,
										pointHoverRadius: 5,
										tension: 0.15
									})
						};
					})
	) as ChartDataset<'bar' | 'line'>[];
	const drawn = datasets.length;
	const highest = Math.max(0, ...totals);
	const nameOf = (item: { datasetIndex: number; dataIndex: number }) =>
		timeline ? spans[item.dataIndex]?.name : seriesOf(item)?.name;
	const listed = (index: number) =>
		visible.filter((s) => Math.abs(s.values[index] ?? 0) >= 0.5).length;
	const leading = new Map<number, Set<string>>();
	const leads = (index: number) => {
		let top = leading.get(index);
		if (!top) {
			const size = (s: (typeof visible)[number]) => Math.abs(s.values[index] ?? 0);
			top = new Set(
				[...visible]
					.sort((a, b) => size(b) - size(a))
					.slice(0, tooltipRows)
					.map(({ name }) => name)
			);
			leading.set(index, top);
		}
		return top;
	};
	if (data.average && !percent)
		datasets.push({
			type: 'line',
			label: '14-day average',
			data: data.average,
			borderColor: text,
			backgroundColor: text,
			borderDash: [5, 4],
			borderWidth: 2,
			pointRadius: data.labels.length > 1 ? 0 : 3,
			tension: 0.2,
			stack: 'average',
			order: -1
		} as ChartDataset<'bar' | 'line'>);
	const markerColors = shown.map(({ color }) => token(markerTokens[color ?? ''] ?? '--muted'));
	const markerLayer = {
		id: 'markers',
		afterDatasetsDraw({ ctx, chartArea, scales }: Chart) {
			const step =
				data.labels.length > 1
					? scales.x.getPixelForValue(1) - scales.x.getPixelForValue(0)
					: chartArea.width;
			// Bars are centered on their bucket; a line's point stands at its start.
			const zero = scales.x.getPixelForValue(0) - (bars || data.labels.length === 1 ? step / 2 : 0);
			const at = (n: number) =>
				Math.max(chartArea.left, Math.min(chartArea.right, zero + n * step));
			ctx.save();
			ctx.font = '11px ' + getComputedStyle(canvas).fontFamily;
			ctx.textBaseline = 'top';
			const taken: number[] = [];
			shown.forEach(({ title, span, ends_on }, i) => {
				const left = at(span.from),
					right = at(span.to);
				ctx.fillStyle = ctx.strokeStyle = markerColors[i];
				if (ends_on) {
					ctx.globalAlpha = 0.18;
					ctx.fillRect(left, chartArea.top, Math.max(2, right - left), chartArea.height);
					ctx.globalAlpha = 1;
				}
				ctx.setLineDash([4, 3]);
				ctx.beginPath();
				ctx.moveTo(left, chartArea.top);
				ctx.lineTo(left, chartArea.bottom);
				ctx.stroke();
				// A name shows where it fits; every name is listed under the chart.
				const width = ctx.measureText(title).width + 8;
				const x = Math.min(left + 4, chartArea.right - width);
				const line = [0, 1, 2].find((n) => (taken[n] ?? -Infinity) < x);
				if (line === undefined) return;
				taken[line] = x + width;
				ctx.fillStyle = text;
				ctx.fillText(title, x, chartArea.top - (line + 1) * 15);
			});
			ctx.restore();
		}
	};
	charts.set(
		canvas,
		new Chart(canvas, {
			plugins: shown.length ? [markerLayer] : [],
			type: bars ? 'bar' : 'line',
			data: { labels: data.labels, datasets },
			options: {
				animation: false,
				maintainAspectRatio: false,
				layout: { padding: { top: Math.min(shown.length, 3) * 15 } },
				interaction: timeline
					? { mode: 'nearest', axis: onPick ? 'x' : 'xy', intersect: !onPick }
					: { mode: 'index', intersect: false },
				scales: {
					x: {
						stacked: bars && adds,
						grid: { display: false },
						ticks: {
							color: muted,
							// Labels may turn or wrap on a label axis; only dates may be left out.
							autoSkip: Boolean(config.bucket),
							maxRotation: config.bucket ? 0 : 60,
							autoSkipPadding: 14
						}
					},
					y: {
						stacked: bars && adds && !timeline,
						beginAtZero: true,
						// A day reads from midnight down, as in a calendar.
						reverse: timeline,
						max: timeline ? 24 : percent ? 100 : undefined,
						grid: { color: line },
						border: { display: false },
						ticks: {
							color: muted,
							maxTicksLimit: timeline ? 9 : 7,
							stepSize: timeline
								? 3
								: minutes && adds && !percent
									? durationStep(highest)
									: undefined,
							callback: (value) =>
								timeline
									? clockTime(Number(value)).replace(':00', '')
									: percent
										? value + '%'
										: config.hideAmounts
											? '•••'
											: minutes
												? duration(Number(value))
												: compact.format(Number(value))
						}
					}
				},
				plugins: {
					legend: { display: false },
					tooltip: {
						enabled: !onPick,
						external: ({ tooltip }) => {
							// The tooltip leaves out empty amounts, but an empty bucket can be picked too.
							const index = tooltip.getActiveElements()[0]?.index;
							if (onPick && index !== undefined) onPick(timeline ? spans[index].day : index);
						},
						usePointStyle: true,
						filter: (item) => {
							if (timeline || item.datasetIndex >= drawn) return true;
							const series = seriesOf(item);
							return (
								Math.abs(series?.values[item.dataIndex] ?? 0) >= 0.5 &&
								leads(item.dataIndex).has(series!.name)
							);
						},
						itemSort: (a, b) =>
							(seriesOf(b)?.values[b.dataIndex] ?? -Infinity) -
							(seriesOf(a)?.values[a.dataIndex] ?? -Infinity),
						callbacks: {
							title: (items) =>
								data.labels[timeline ? spans[items[0]?.dataIndex]?.day : items[0]?.dataIndex],
							labelPointStyle: (item) => {
								const icon = iconOf(nameOf(item) ?? '');
								return { pointStyle: icon ? iconCanvas(icon) : 'rectRounded', rotation: 0 };
							},
							label: (item) => {
								if (timeline) {
									const { name, from, to } = spans[item.dataIndex];
									return ` ${name ? name + ': ' : ''}${clockTime(from)} to ${clockTime(to)} (${amount((to - from) * 60)})`;
								}
								const series = item.datasetIndex < drawn ? seriesOf(item) : undefined;
								const n = series ? (series.values[item.dataIndex] ?? 0) : Number(item.raw);
								return (
									` ${series?.name || item.dataset.label}: ${amount(n)}` +
									(series && adds && visible.length > 1
										? ` (${Math.round(share(n, item.dataIndex))}%)`
										: '')
								);
							},
							footer: (items) => {
								if (timeline || !items.length || !adds || visible.length < 2) return '';
								const index = items[0].dataIndex;
								const more = listed(index) - tooltipRows;
								return [...(more > 0 ? [more + ' more'] : []), 'Total: ' + amount(totals[index])];
							}
						}
					}
				}
			}
		})
	);
	return result;
}

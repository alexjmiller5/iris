import type { Chart, ChartDataset } from 'chart.js';
import { chartRows, markerSpan, type ChartConfig } from './chart-rows';

export type ChartSettings = ChartConfig & {
	kind: 'bar' | 'area' | 'line';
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

/** Draw a chart view's loaded rows; colors come from the workspace theme tokens. */
export async function renderChart(
	canvas: HTMLCanvasElement,
	rows: Record<string, unknown>[],
	config: ChartSettings,
	measureLabel: string,
	/** A narrow chart lists the touched bucket below instead of covering itself. */
	onPick?: (index: number) => void,
	markers: ChartMarker[] = []
) {
	const data = chartRows(rows, config);
	// A color belongs to a value of the whole view, so a shorter range never repaints it.
	const names = config.series
		? chartRows(rows, { x: config.series, series: config.series, measure: 'count' }).series.map(
				({ name }) => name
			)
		: [''];
	const slot = (name: string) => Math.max(0, names.indexOf(name));
	const hidden = new Set(config.hidden);
	const visible = data.series.filter(({ name }) => !hidden.has(name));
	const totals = data.labels.map((_, i) => visible.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
	const percent = Boolean(config.percent && config.measure !== 'average');
	const amount = (n: number) => (config.hideAmounts ? '•••' : whole.format(n));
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
	const result = { ...data, visible, totals, slot, amount, share, markers: shown };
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
	const bars = config.kind === 'bar';
	// An average of averages is not a total, so only amounts stack.
	const adds = config.measure !== 'average';
	const fillOf = (color: string, name: string) => {
		if (slot(name) < chartColors) return color;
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
	const datasets: ChartDataset<'bar' | 'line'>[] = visible.map((series, order) => {
		const color = token('--chart-' + ((slot(series.name) % chartColors) + 1));
		const values = percent ? series.values.map((n, i) => share(n ?? 0, i)) : series.values;
		return {
			label: series.name || measureLabel,
			data: config.kind === 'area' && adds ? values.map((n, i) => (floor[i] += n ?? 0)) : values,
			borderColor: bars ? surface : color,
			...(bars
				? {
						backgroundColor: fillOf(color, series.name),
						borderWidth: { top: 1.5 },
						borderRadius: 2,
						borderSkipped: false,
						maxBarThickness: 28,
						stack: 'values'
					}
				: {
						backgroundColor: color.replace(/^rgb\((.*)\)$/, 'rgba($1, 0.6)'),
						fill: config.kind === 'area' ? (order && adds ? '-1' : 'origin') : false,
						borderWidth: 2,
						pointRadius: data.labels.length > 1 ? 0 : 3,
						pointHoverRadius: 5,
						tension: 0.15
					})
		} as ChartDataset<'bar' | 'line'>;
	});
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
				interaction: { mode: 'index', intersect: false },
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
						stacked: bars && adds,
						beginAtZero: true,
						max: percent ? 100 : undefined,
						grid: { color: line },
						border: { display: false },
						ticks: {
							color: muted,
							maxTicksLimit: 7,
							callback: (value) =>
								percent ? value + '%' : config.hideAmounts ? '•••' : compact.format(Number(value))
						}
					}
				},
				plugins: {
					legend: { display: false },
					tooltip: {
						enabled: !onPick,
						external: ({ tooltip }) => {
							const index = tooltip.dataPoints?.[0]?.dataIndex;
							if (onPick && index !== undefined) onPick(index);
						},
						filter: (item) =>
							item.datasetIndex >= visible.length ||
							Math.abs(visible[item.datasetIndex].values[item.dataIndex] ?? 0) >= 0.5,
						itemSort: (a, b) =>
							(visible[b.datasetIndex]?.values[b.dataIndex] ?? -Infinity) -
							(visible[a.datasetIndex]?.values[a.dataIndex] ?? -Infinity),
						callbacks: {
							label: (item) => {
								const series = visible[item.datasetIndex];
								const n = series ? (series.values[item.dataIndex] ?? 0) : Number(item.raw);
								return (
									` ${item.dataset.label}: ${amount(n)}` +
									(series && adds && visible.length > 1
										? ` (${Math.round(share(n, item.dataIndex))}%)`
										: '')
								);
							},
							footer: (items) =>
								items.length && adds && visible.length > 1
									? 'Total: ' + amount(totals[items[0].dataIndex])
									: ''
						}
					}
				}
			}
		})
	);
	return result;
}

import type { Chart, ChartDataset } from 'chart.js';
import { chartRows, type ChartConfig } from './chart-rows';

export type ChartSettings = ChartConfig & {
	kind: 'bar' | 'area' | 'line';
	percent?: boolean;
	hideAmounts?: boolean;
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
	onPick?: (index: number) => void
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
	const result = { ...data, visible, totals, slot, amount, share };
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
	charts.set(
		canvas,
		new Chart(canvas, {
			type: bars ? 'bar' : 'line',
			data: { labels: data.labels, datasets },
			options: {
				animation: false,
				maintainAspectRatio: false,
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

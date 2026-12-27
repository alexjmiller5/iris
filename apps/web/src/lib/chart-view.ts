import type { Chart } from 'chart.js';
import { chartRows, type ChartConfig } from './chart-rows';

const charts = new WeakMap<HTMLCanvasElement, Chart>();
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** Draw a chart view's loaded rows; colors come from the workspace theme tokens. */
export async function renderChart(
	canvas: HTMLCanvasElement,
	rows: Record<string, unknown>[],
	config: ChartConfig & { kind: 'bar' | 'line' },
	measureLabel: string
) {
	const data = chartRows(rows, config);
	const { Chart } = await import('chart.js/auto');
	if (!canvas.isConnected) return data;
	charts.get(canvas)?.destroy();
	// A canvas cannot read light-dark(), so each token resolves through a computed color.
	const token = (name: string) => {
		canvas.style.color = `var(${name})`;
		return getComputedStyle(canvas).color;
	};
	const [text, muted, line, surface] = ['--text', '--muted', '--line', '--chart-surface'].map(
		token
	);
	// An average of averages is not a total, so only counts and sums stack.
	const stacked = config.kind === 'bar' && config.measure !== 'average';
	const split = data.series.length > 1;
	charts.set(
		canvas,
		new Chart(canvas, {
			type: config.kind,
			data: {
				labels: data.labels,
				datasets: data.series.map((series, index) => {
					const color = token('--chart-' + ((index % 8) + 1));
					return {
						label: series.name || measureLabel,
						data: series.values,
						backgroundColor: color,
						borderColor: config.kind === 'bar' ? surface : color,
						...(config.kind === 'bar'
							? {
									borderWidth: { top: 2 },
									borderRadius: 3,
									borderSkipped: false,
									maxBarThickness: 24
								}
							: { borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, tension: 0.2 })
					};
				})
			},
			options: {
				animation: false,
				maintainAspectRatio: false,
				interaction: { mode: 'index', intersect: false },
				scales: {
					x: { stacked, grid: { display: false }, ticks: { color: muted, maxRotation: 0 } },
					y: {
						stacked,
						beginAtZero: true,
						grid: { color: line },
						border: { display: false },
						ticks: { color: muted, callback: (value) => compact.format(Number(value)) }
					}
				},
				plugins: {
					legend: {
						display: split,
						position: 'bottom',
						labels: { color: text, usePointStyle: true, font: { size: 12 } }
					},
					tooltip: {
						itemSort: (a, b) => Number(b.parsed.y ?? 0) - Number(a.parsed.y ?? 0),
						callbacks: {
							footer: (items) =>
								stacked && split
									? 'Total: ' +
										items
											.reduce((sum, item) => sum + Number(item.parsed.y ?? 0), 0)
											.toLocaleString()
									: ''
						}
					}
				}
			}
		})
	);
	return data;
}

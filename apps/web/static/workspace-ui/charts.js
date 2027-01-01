// Chart views: the options menu, the range under a date axis, and the color key.
const chartMeasures = {
	count: 'Number of rows',
	sum: 'Sum',
	average: 'Average',
	closing: 'Last day of each period',
	open: 'Open on each day'
};
const chartCounts = (chart) => ['count', 'open'].includes(chart.measure);
// The chart_markers rows and topics, when the workspace has that table.
let chartMarkers = null;
// The color and icon of a split value: rows of chart_values, when the workspace has that table.
let chartValues = [];
const chartRanges = {
	last_7_days: 'Last 7 days',
	last_30_days: 'Last 30 days',
	last_90_days: 'Last 90 days',
	last_year: 'Last year',
	month_to_date: 'Month to date',
	year_to_date: 'Year to date'
};
const chartBuckets = { day: 'Day', week: 'Week', month: 'Month', year: 'Year' };
const chartKinds = { bar: 'Bars', area: 'Area', line: 'Line', timeline: 'Timeline' };
let drawnChart = null;
let chartKeyOpen = false;
const chartColumn = (id) => columns.find((column) => column.id === id);
const chartLabel = (id) => chartColumn(id)?.label ?? id;
const chartDated = (chart) => calendarTypes.includes(chartColumn(chart.x)?.type);
const chartTimeline = (chart) => chart.kind === 'timeline';
const chartTimes = () =>
	columns.filter(({ type }) => ['datetime', 'date_or_datetime'].includes(type));
const chartAdds = (chart) => chart.measure === 'count' || chart.measure === 'sum';
const chartLevel = (chart) => chart.measure === 'closing' || chart.measure === 'open';
// A level is a running total already, so its switch is on until it is turned off.
const chartRunning = (chart) =>
	chartLevel(chart) ? chart.running !== false : Boolean(chart.running);
function chartMeasureLabel(chart) {
	if (chartTimeline(chart)) return 'Time';
	if (chart.measure === 'count') return 'Rows';
	if (chart.measure === 'open') return chartRunning(chart) ? 'Open rows' : 'Change in open rows';
	if (chart.measure === 'closing')
		return (chartRunning(chart) ? '' : 'Change in ') + chartLabel(chart.value);
	return chartMeasures[chart.measure] + ' of ' + chartLabel(chart.value);
}
const chartTimed = (chart) =>
	['datetime', 'date_or_datetime'].some((type) =>
		[chart.x, chart.ends].some((id) => chartColumn(id)?.type === type)
	);
const chartZone = (zone) => zone.split('/').at(-1).replaceAll('_', ' ');
const chartDayStart = (minutes = 0) =>
	minutes
		? new Date(2000, 0, 1, 0, minutes).toLocaleTimeString('en-US', {
				hour: 'numeric',
				minute: '2-digit'
			})
		: 'Midnight';
function chartRangeLabel(chart, days) {
	if (chart.range) return chartRanges[chart.range];
	return chart.start && days
		? formatDateCell(days.start) + ' to ' + formatDateCell(days.end)
		: 'All dates';
}
function chartSwatch(result, name) {
	const slot = result.slot(name),
		own = result.ownColor(name),
		symbol = result.iconOf(name);
	if (symbol) return '<img class="chart-icon" alt="" loading="lazy" src="' + esc(symbol) + '">';
	return (
		'<span class="chart-swatch' +
		(slot >= 24 && !own ? ' striped' : '') +
		'" style="--swatch: ' +
		(own ?? 'var(--chart-' + ((slot % 24) + 1) + ')') +
		'"></span>'
	);
}

function chartView(db, data) {
	const chart = currentView().chart;
	if (drawnChart?.view !== currentView().id) drawnChart = null;
	if (!chart) {
		db.innerHTML = '<p class="chart-note">This chart\'s columns are unavailable.</p>';
		return;
	}
	// New rows redraw the same canvas: replacing it would end a finger's drag across it.
	const dated = chartDated(chart);
	const open = drawnChart && db.querySelector('.chart-view');
	if (open && Boolean(open.querySelector('.chart-range')) === dated) {
		void drawChart(data);
		return;
	}
	db.innerHTML =
		'<div class="chart-view"><p class="chart-note" aria-live="polite"></p>' +
		'<div class="chart-box"><canvas role="img"></canvas></div>' +
		(dated
			? '<div class="chart-range"><button type="button" data-chart-day="start"></button>' +
				'<div class="chart-track"><div class="chart-span" data-chart-handle="span"></div>' +
				['start', 'end']
					.map(
						(edge) =>
							'<div class="chart-handle" role="slider" tabindex="0" data-chart-handle="' +
							edge +
							'" aria-label="' +
							(edge === 'start' ? 'Start date' : 'End date') +
							'"></div>'
					)
					.join('') +
				'</div><button type="button" data-chart-day="end"></button></div>'
			: '') +
		'<div class="chart-key"></div><ul class="chart-markers" aria-label="Markers"></ul></div>';
	void drawChart(data);
}
async function drawChart(data = visibleRows()) {
	const saved = currentView()?.chart;
	// Minutes read as hours and minutes, by the naming rule for durations.
	const chart = saved && {
		...saved,
		minutes: !chartCounts(saved) && /(^|_)minutes$/.test(chartColumn(saved.value)?.source ?? '')
	};
	const box = $('#database .chart-view');
	if (!chart || !box) return;
	const measure = chartMeasureLabel(chart);
	const canvas = box.querySelector('canvas');
	const note = box.querySelector('.chart-note');
	canvas.setAttribute('aria-label', measure + ' by ' + chartLabel(chart.x));
	let result;
	try {
		result = await backend.renderChart(
			canvas,
			data,
			chart,
			measure,
			matchMedia('(max-width: 630px)').matches ? showChartDetail : undefined,
			chartMarkers?.rows,
			chartValues
		);
	} catch (error) {
		note.textContent = 'Could not draw the chart. ' + error.message;
		return;
	}
	if (!box.isConnected || currentView()?.chart !== saved) return;
	const picked = drawnChart?.index;
	drawnChart = { view: currentView().id, chart: saved, result };
	const last = result.totals.at(-1) ?? 0;
	const sum = result.totals.reduce((total, n) => total + n, 0);
	note.textContent = [
		measure + ' by ' + chartLabel(chart.x),
		chart.measure === 'average'
			? ''
			: chartRunning(chart)
				? 'Now ' + result.amount(last)
				: 'Total ' + result.amount(sum),
		chart.bucket && chart.measure !== 'average' && !chartRunning(chart) && result.labels.length > 1
			? result.amount(sum / result.labels.length) +
				' per ' +
				(chartTimeline(chart) ? 'day' : chart.bucket)
			: '',
		moreRows ? 'only the first ' + data.length + ' rows' : '',
		result.skipped ? result.skipped + ' without a date left out' : ''
	]
		.filter(Boolean)
		.join(' · ');
	if (picked < result.labels.length) showChartDetail(picked);
	else drawChartKey();
	drawChartRange(result.days);
	box.querySelector('.chart-markers').innerHTML = result.markers
		.map(
			({ title, starts_on, ends_on }) =>
				'<li>' +
				esc(title || 'Untitled') +
				' <span>' +
				formatDateCell(starts_on) +
				(ends_on ? ' to ' + formatDateCell(ends_on) : '') +
				'</span></li>'
		)
		.join('');
}
function drawChartKey() {
	const { chart, result } = drawnChart;
	const key = $('#database .chart-key');
	if (!chart.series) {
		key.innerHTML = '';
		return;
	}
	const size = ({ values }) => values.reduce((sum, n) => sum + Math.abs(n ?? 0), 0);
	const series = result.series.filter(size).sort((a, b) => size(b) - size(a));
	const room = matchMedia('(max-width: 630px)').matches ? 8 : 16;
	key.innerHTML =
		(chartKeyOpen ? series : series.slice(0, room))
			.map(({ name }) => {
				const hidden = chart.hidden?.includes(name);
				return (
					'<button type="button" data-chart-series="' +
					esc(name) +
					'" aria-pressed="' +
					!hidden +
					'"' +
					(hidden ? ' class="is-hidden"' : '') +
					'>' +
					chartSwatch(result, name) +
					esc(name) +
					'</button>'
				);
			})
			.join('') +
		(series.length > room
			? '<button type="button" data-chart-key>' +
				(chartKeyOpen ? 'Show fewer' : series.length - room + ' more') +
				'</button>'
			: '');
}
function showChartDetail(index) {
	if (!drawnChart || drawnChart.index === index) return;
	drawnChart.index = index;
	const { chart, result } = drawnChart;
	const rows = result.visible
		.map(({ name, values }) => ({ name, value: values[index] ?? 0 }))
		.filter(({ value }) => Math.abs(value) >= 0.5)
		.sort((a, b) => b.value - a.value);
	$('#database .chart-key').innerHTML =
		'<div class="chart-detail"><div><span>' +
		esc(result.labels[index]) +
		'</span><span>' +
		(chart.measure === 'average' ? '' : result.amount(result.totals[index])) +
		'</span></div>' +
		(chart.series
			? rows
					.map(
						({ name, value }) =>
							'<div>' +
							chartSwatch(result, name) +
							'<span>' +
							esc(name) +
							'</span><span>' +
							result.amount(value) +
							(chart.measure === 'average'
								? ''
								: ' · ' + Math.round(result.share(value, index)) + '%') +
							'</span></div>'
					)
					.join('')
			: '') +
		'</div>';
}

// A canvas keeps the colors it was drawn with, so a theme change draws it again.
const redrawChart = () => {
	if (drawnChart && $('#database .chart-view')) void drawChart();
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redrawChart);
new MutationObserver(redrawChart).observe(document.documentElement, {
	attributeFilter: ['data-appearance']
});

// The range under the axis
const chartDay = 864e5;
const dayNumber = (day) => Math.round(Date.parse(day) / chartDay);
const dayText = (number) => new Date(number * chartDay).toISOString().slice(0, 10);
function drawChartRange(days) {
	const range = $('#database .chart-range');
	if (!range) return;
	range.hidden = !days || days.min === days.max;
	if (range.hidden) return;
	const min = dayNumber(days.min),
		size = dayNumber(days.max) - min;
	const at = (day) => ((dayNumber(day) - min) / size) * 100;
	const span = range.querySelector('.chart-span');
	span.style.left = at(days.start) + '%';
	span.style.right = 100 - at(days.end) + '%';
	for (const edge of ['start', 'end']) {
		range.querySelector('[data-chart-day=' + edge + ']').textContent = formatDateCell(days[edge]);
		const handle = range.querySelector('.chart-handle[data-chart-handle=' + edge + ']');
		handle.style.left = at(days[edge]) + '%';
		handle.setAttribute('aria-valuemin', edge === 'start' ? 0 : dayNumber(days.start) - min);
		handle.setAttribute('aria-valuemax', edge === 'end' ? size : dayNumber(days.end) - min);
		handle.setAttribute('aria-valuenow', dayNumber(days[edge]) - min);
		handle.setAttribute('aria-valuetext', formatDateCell(days[edge]));
	}
}
function chartRangeChange(start, end) {
	const { min, max } = drawnChart.result.days;
	const all = start <= min && end >= max;
	return { range: undefined, start: all ? undefined : start, end: all ? undefined : end };
}
document.addEventListener('pointerdown', (event) => {
	const track = event.target.closest?.('#database .chart-track');
	if (!track || !drawnChart?.result.days || event.button) return;
	event.preventDefault();
	const { days } = drawnChart.result;
	const rect = track.getBoundingClientRect();
	const min = dayNumber(days.min),
		size = dayNumber(days.max) - min;
	const first = dayNumber(days.start) - min,
		last = dayNumber(days.end) - min;
	const read = (x) =>
		Math.max(0, Math.min(size, Math.round(((x - rect.left) / rect.width) * size)));
	const from = read(event.clientX);
	let handle = event.target.dataset.chartHandle;
	if (!handle) handle = Math.abs(from - first) < Math.abs(from - last) ? 'start' : 'end';
	track.querySelector('.chart-handle[data-chart-handle=' + handle + ']')?.focus();
	let moved = null;
	const move = (pointer) => {
		const to = read(pointer.clientX);
		let start = first,
			end = last;
		if (handle === 'start') start = Math.min(to, last);
		else if (handle === 'end') end = Math.max(to, first);
		else {
			start = Math.max(0, Math.min(size - (last - first), first + to - from));
			end = start + last - first;
		}
		if (start === first && end === last && !moved) return;
		moved = chartRangeChange(dayText(min + start), dayText(min + end));
		changeChart(moved, false);
	};
	const finish = () => {
		removeEventListener('pointermove', move);
		removeEventListener('pointerup', finish);
		removeEventListener('pointercancel', finish);
		if (moved) changeChart(moved);
	};
	if (!event.target.dataset.chartHandle) move(event);
	addEventListener('pointermove', move);
	addEventListener('pointerup', finish);
	addEventListener('pointercancel', finish);
});
document.addEventListener('keydown', (event) => {
	const edge = event.target.closest?.('#database .chart-handle')?.dataset.chartHandle;
	const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -7, PageUp: 7 }[
		event.key
	];
	if (!edge || !step || !drawnChart?.result.days) return;
	event.preventDefault();
	const { min, max, start, end } = drawnChart.result.days;
	const day = dayText(dayNumber(edge === 'start' ? start : end) + step);
	if (edge === 'start' ? day < min || day > end : day > max || day < start) return;
	changeChart(chartRangeChange(edge === 'start' ? day : start, edge === 'end' ? day : end));
});

// Every change is drawn at once and saved to the view, as filters are.
let chartSave = Promise.resolve();
function changeChart(changes, save = true) {
	const view = currentView();
	if (!view?.chart) return;
	view.chart = { ...view.chart, ...changes };
	const drawing = drawChart();
	if (!save || !view.revision) return drawing;
	const table = activeTableId;
	const chart = view.chart;
	pendingWrites++;
	clearWriteError();
	chartSave = chartSave.then(async () => {
		try {
			// A newer change to the same view carries this one with it.
			if (view.chart === chart)
				view.revision = (
					await backend.saveViewChart(table, view.id, view.revision, chart)
				).revision;
		} catch (error) {
			showWriteError(
				error?.violations?.[0]?.message || error?.message || 'Could not save the chart.'
			);
		} finally {
			pendingWrites--;
			flushDeferredRefresh();
		}
	});
	return drawing;
}

// Options menu
function chartOptionRows() {
	const { chart, result } = drawnChart;
	const dated = chartDated(chart);
	const timeline = chartTimeline(chart);
	const row = (section, label, value, symbol) =>
		'<button type="button" class="option" data-chart-section="' +
		section +
		'">' +
		symbol +
		'<span>' +
		label +
		'</span><span class="option-value">' +
		esc(value) +
		'</span>' +
		icon('right') +
		'</button>';
	// A switch that cannot apply stays in place and says why.
	const toggle = (key, label, why = '', on = chart[key]) =>
		'<button type="button" class="date-option" data-chart-toggle="' +
		key +
		'" role="switch" aria-checked="' +
		Boolean(!why && on) +
		'"' +
		(why ? ' disabled' : '') +
		'><span>' +
		label +
		(why ? '<small>' + why + '</small>' : '') +
		'</span><span class="switch"></span></button>';
	const undated = dated ? '' : 'Needs a date on the horizontal axis';
	const clock = timeline ? 'A timeline shows hours, not amounts' : '';
	const hidden = result.series.filter(({ name }) => chart.hidden?.includes(name)).length;
	return (
		'<div class="chart-options">' +
		menuLabel('Chart options') +
		row('kind', 'Draw as', chartKinds[chart.kind], icon('chart')) +
		'<div class="divider"></div>' +
		menuLabel('Horizontal axis') +
		row('x', 'Column', chartLabel(chart.x), propIcon(chartColumn(chart.x))) +
		(dated
			? (timeline ? '' : row('bucket', 'Group by', chartBuckets[chart.bucket], icon('grid'))) +
				row('range', 'Range', chartRangeLabel(chart, result.days), icon('minus'))
			: '') +
		(dated && chartTimed(chart) && !timeline
			? row(
					'dayStart',
					'Day starts',
					chartDayStart(chart.dayStart) + (chart.timeZone ? ', ' + chartZone(chart.timeZone) : ''),
					icon('clock')
				)
			: '') +
		(dated && chartMarkers?.topics.length
			? row('topics', 'Markers', chart.topics?.join(', ') || 'None', icon('map-pin'))
			: '') +
		'<div class="divider"></div>' +
		menuLabel('Vertical axis') +
		(timeline ? '' : row('measure', 'Show', chartMeasures[chart.measure], icon('bullet'))) +
		(timeline || chart.measure === 'open'
			? row('ends', 'Ends', chartLabel(chart.ends), propIcon(chartColumn(chart.ends)))
			: '') +
		(chartCounts(chart)
			? ''
			: row('value', 'Column', chartLabel(chart.value), propIcon(chartColumn(chart.value)))) +
		row('series', 'Split by', chart.series ? chartLabel(chart.series) : 'None', icon('layers')) +
		(chart.series
			? row(
					'hidden',
					'Visible values',
					hidden ? result.series.length - hidden + ' of ' + result.series.length : 'All',
					icon('eye')
				)
			: '') +
		'<div class="divider"></div>' +
		toggle(
			'percent',
			'Percent of total',
			clock || (chart.measure === 'average' ? 'Averages have no total to share' : '')
		) +
		toggle(
			'running',
			'Running total',
			clock || undated || (chart.measure === 'average' ? 'Averages cannot be added up' : ''),
			chartRunning(chart)
		) +
		(dated && chartAdds(chart) && chart.running
			? toggle('fromFirst', 'Count from the first record')
			: '') +
		toggle('trailing', '14-day average', clock || undated) +
		toggle('hideAmounts', 'Hide amounts') +
		'</div>'
	);
}
function chartChoices(section) {
	const { chart, result } = drawnChart;
	const names = (types) =>
		Object.fromEntries(
			columns
				.filter((column) => types.includes(column.type))
				.map((column) => [column.id, column.label])
		);
	const back = (label) =>
		'<button type="button" class="option" data-chart-section="">' +
		icon('left') +
		'<b>' +
		label +
		'</b></button><div class="divider"></div>';
	if (section === 'hidden')
		return (
			'<div class="chart-options">' +
			back('Visible values') +
			'<label class="chart-find">' +
			icon('search') +
			'<input type="text" placeholder="Search" aria-label="Search values"></label>' +
			'<div class="chart-all"><button type="button" data-chart-all="show">Show all</button>' +
			'<button type="button" data-chart-all="hide">Hide all</button></div>' +
			result.series
				.map(({ name }) => {
					const hidden = chart.hidden?.includes(name);
					return (
						'<button type="button" class="option" data-chart-series="' +
						esc(name) +
						'" aria-pressed="' +
						!hidden +
						'">' +
						chartSwatch(result, name) +
						'<span class="visibility-label">' +
						esc(name) +
						'</span><span class="tick">' +
						icon(hidden ? 'eye-off' : 'eye') +
						'</span></button>'
					);
				})
				.join('') +
			'</div>'
		);
	if (section === 'topics')
		return (
			'<div class="chart-options">' +
			back('Markers') +
			chartMarkers.topics
				.map((v) => {
					const shown = chart.topics?.includes(v) ?? false;
					return (
						'<button type="button" class="option" data-chart-topic="' +
						esc(v) +
						'" aria-pressed="' +
						shown +
						'"><span class="visibility-label">' +
						esc(v) +
						'</span><span class="tick">' +
						icon(shown ? 'eye' : 'eye-off') +
						'</span></button>'
					);
				})
				.join('') +
			'<div class="divider"></div>' +
			'<button type="button" class="option" data-action="open-table" data-id="chart_markers">' +
			icon('table') +
			'<span>Edit markers</span></button></div>'
		);
	const numbers = names(['number', 'int']);
	const ends = names(chartTimeline(chart) ? ['datetime', 'date_or_datetime'] : calendarTypes);
	delete ends[chart.x];
	const [title, choices, selected] = {
		kind: [
			'Draw as',
			Object.fromEntries(
				Object.entries(chartKinds).filter(([key]) => key !== 'timeline' || chartTimes().length > 1)
			),
			chart.kind
		],
		x: [
			'Horizontal axis',
			chartTimeline(chart)
				? names(['datetime', 'date_or_datetime'])
				: names([...calendarTypes, ...chartLabelTypes, ...chartNumberTypes]),
			chart.x
		],
		bucket: ['Group by', chartBuckets, chart.bucket],
		range: ['Range', { '': 'All dates', ...chartRanges }, chart.range ?? (chart.start ? null : '')],
		measure: [
			'Show',
			Object.fromEntries(
				Object.entries(chartMeasures).filter(
					([key]) =>
						key === 'count' ||
						(key === 'open'
							? chartDated(chart) && Object.keys(ends).length
							: Object.keys(numbers).length && (key !== 'closing' || chartDated(chart)))
				)
			),
			chart.measure
		],
		value: ['Number column', numbers, chart.value],
		ends: ['Ends', ends, chart.ends],
		dayStart: [
			'Day starts',
			Object.fromEntries(
				[...new Set([0, 60, 120, 180, 240, 300, 360, chart.dayStart ?? 0])].map((minutes) => [
					minutes,
					chartDayStart(minutes)
				])
			),
			String(chart.dayStart ?? 0)
		],
		series: ['Split by', { '': 'None', ...names(chartLabelTypes) }, chart.series ?? '']
	}[section];
	return (
		'<div class="chart-options">' +
		back(title) +
		Object.entries(choices)
			.map(
				([value, label]) =>
					'<button type="button" class="option" data-chart-choice="' +
					section +
					'" data-value="' +
					esc(value) +
					'" aria-pressed="' +
					(value === selected) +
					'">' +
					(['x', 'value', 'series', 'ends'].includes(section) && value
						? propIcon(chartColumn(value))
						: '') +
					'<span>' +
					esc(label) +
					'</span>' +
					(value === selected ? '<span class="tick">' + icon('check') + '</span>' : '') +
					'</button>'
			)
			.join('') +
		'</div>'
	);
}
function findChartValues(text) {
	const input = $('#menu .chart-find input');
	input.value = text;
	for (const option of $('#menu').querySelectorAll('[data-chart-series]'))
		option.hidden = !option.dataset.chartSeries.toLowerCase().includes(text.trim().toLowerCase());
}
document.addEventListener('input', (event) => {
	if (event.target.matches?.('#menu .chart-find input')) findChartValues(event.target.value);
});
function openChartOptions(anchor, section = '') {
	if (!drawnChart) return;
	showMenu(anchor, section ? chartChoices(section) : chartOptionRows(), 'button');
	anchor.setAttribute('aria-expanded', 'true');
	if (anchor.dataset.action === 'settings') $('#menu').dataset.settings = 'true';
}
function chooseChartOption(section, value) {
	const { chart } = drawnChart;
	if (section === 'kind' && (value === 'timeline' || chartTimeline(chart))) {
		if (value !== 'timeline')
			return { kind: value, ends: undefined, bucket: chart.bucket ?? 'day', measure: 'count' };
		const times = chartTimes();
		const start = times.find(({ id }) => id === chart.x) ?? times[0];
		return {
			kind: value,
			x: start.id,
			ends: (times[times.indexOf(start) + 1] ?? times.find(({ id }) => id !== start.id)).id,
			measure: 'count',
			value: undefined,
			bucket: 'day',
			percent: undefined,
			running: undefined,
			trailing: undefined,
			// Every row is drawn, so a week is a readable start.
			...(chart.range || chart.start ? {} : { range: 'last_7_days' })
		};
	}
	if (section === 'range') return { range: value || undefined, start: undefined, end: undefined };
	if (section === 'series') return { series: value || undefined, hidden: undefined };
	if (section === 'measure')
		return {
			measure: value,
			// Off means something else for a level, so the switch starts over between the two.
			...(chartLevel({ measure: value }) === chartLevel(chart) ? {} : { running: undefined }),
			ends:
				value === 'open'
					? (chart.ends ??
						columns.find(({ id, type }) => id !== chart.x && calendarTypes.includes(type))?.id)
					: undefined,
			value: chartCounts({ measure: value })
				? undefined
				: (chart.value ?? columns.find(({ type }) => ['number', 'int'].includes(type))?.id)
		};
	if (section === 'dayStart')
		return {
			dayStart: Number(value) || undefined,
			// A day boundary belongs to one place; without it the chart would move with the device.
			timeZone: chart.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
		};
	if (section === 'x') {
		const dated = calendarTypes.includes(chartColumn(value)?.type);
		return {
			x: value,
			bucket: dated ? (chart.bucket ?? 'month') : undefined,
			measure: dated
				? chart.measure
				: ({ closing: 'sum', open: 'count' }[chart.measure] ?? chart.measure),
			topics: dated ? chart.topics : undefined,
			range: undefined,
			start: undefined,
			end: undefined
		};
	}
	return { [section]: value };
}
document.addEventListener('click', (event) => {
	const button = event.target.closest?.(
		'[data-chart-section], [data-chart-choice], [data-chart-toggle], [data-chart-series], [data-chart-topic], [data-chart-all], [data-chart-key], [data-chart-day]'
	);
	if (!button || !drawnChart || button.disabled) return;
	// The workspace click handler would close the menu this click is about to open.
	event.stopImmediatePropagation();
	const inMenu = $('#menu').contains(button);
	const anchor = menuAnchor;
	const {
		chartSection,
		chartChoice,
		chartToggle,
		chartSeries,
		chartTopic,
		chartAll,
		chartDay: edge
	} = button.dataset;
	if (chartSection !== undefined) {
		openChartOptions(anchor, chartSection);
		return;
	}
	if ('chartKey' in button.dataset) {
		chartKeyOpen = !chartKeyOpen;
		drawChartKey();
		return;
	}
	if (edge) {
		const day = { due: drawnChart.result.days[edge], dueEnd: '' };
		datePicker(button, day, {
			currentAnchor: () => $('#database [data-chart-day=' + edge + ']'),
			onChange: () => {
				const { min, max, start, end } = drawnChart.result.days;
				if (!day.due) changeChart(chartRangeChange(min, max));
				else
					changeChart(
						edge === 'start'
							? chartRangeChange(day.due < end ? day.due : end, end)
							: chartRangeChange(start, day.due > start ? day.due : start)
					);
			}
		});
		return;
	}
	const { chart } = drawnChart;
	let drawing;
	if (chartSeries !== undefined) {
		const hidden = chart.hidden ?? [];
		drawing = changeChart({
			hidden: hidden.includes(chartSeries)
				? hidden.filter((name) => name !== chartSeries)
				: [...hidden, chartSeries]
		});
	} else if (chartAll)
		drawing = changeChart({
			hidden: chartAll === 'hide' ? drawnChart.result.series.map(({ name }) => name) : undefined
		});
	else if (chartTopic) {
		const topics = chart.topics ?? [];
		drawing = changeChart({
			topics: topics.includes(chartTopic)
				? topics.filter((topic) => topic !== chartTopic)
				: [...topics, chartTopic]
		});
	} else if (chartToggle)
		drawing = changeChart({
			[chartToggle]: chartToggle === 'running' ? !chartRunning(chart) : !chart[chartToggle]
		});
	else if (chartChoice) drawing = changeChart(chooseChartOption(chartChoice, button.dataset.value));
	if (!inMenu) return;
	// The menu shows the new state once the chart has drawn it.
	const section = chartTopic
		? 'topics'
		: chartSeries !== undefined || chartAll
			? 'hidden'
			: // Which date ends a page is a guess until it is chosen.
				chartChoice === 'measure' && button.dataset.value === 'open'
				? 'ends'
				: '';
	const scroll = $('#menu').scrollTop;
	void drawing?.then(() => {
		if ($('#menu').hidden || !anchor?.isConnected) return;
		const search = $('#menu .chart-find input')?.value;
		openChartOptions(anchor, section);
		if (search) findChartValues(search);
		$('#menu').scrollTop = scroll;
	});
});

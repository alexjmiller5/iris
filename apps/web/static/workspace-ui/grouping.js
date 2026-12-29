// Grouped tables: the rows of the group tree, the Group menu, and which groups are open.
const groupBuckets = {
	day: 'Day',
	week: 'Week',
	month: 'Month',
	quarter: 'Quarter',
	year: 'Year'
};
const groupCalculations = {
	count: 'Number of values',
	sum: 'Sum',
	average: 'Average',
	min: 'Lowest',
	max: 'Highest',
	list: 'List of values'
};
/** The group tree on screen ({ items, rowCount }), or null for an ungrouped table. */
let groupTree = null;
/** How much of each group is loaded, for the view they belong to. */
let groupLimits = { view: null, values: {} };
const groupField = (id) => columns.find((col) => col.id === id || col.source === id);
const groupFieldLabel = (id) => groupField(id)?.label ?? id;
const tableGrouping = () => (currentView()?.type === 'table' ? currentView().grouping : undefined);
const groupColumn = { id: 'group:rows', width: 220 };
const activeGroupColumn = () => {
	if (!groupTree) return null;
	groupColumn.width = narrowSidebar.matches ? 180 : 220;
	return groupColumn;
};

// Open groups are remembered on this device only.
const openGroupsKey = (table, view) =>
	'iris.workspace.open-groups.' + JSON.stringify([workspaceTabsKey(), table, view ?? null]);
/** Handed to the loader, which knows which view it is opening. */
function groupStateFor(table, searching) {
	return (view) => {
		const open = readLegacyPreference(openGroupsKey(table ?? activeTableId, view));
		const same = groupLimits.view === openGroupsKey(table ?? activeTableId, view);
		return {
			open: Array.isArray(open) ? open : null,
			limits: same ? groupLimits.values : {},
			search: searching ? query : ''
		};
	};
}
function reloadGroups() {
	if (writingOrEditing()) {
		deferredRefresh = true;
		return;
	}
	void openLocalTable(activeTableId, currentView()?.id ?? current, { refresh: true });
}
let groupSearchTimer;
/** Totals follow the search, so the core runs it over every row. */
function searchGroups() {
	clearTimeout(groupSearchTimer);
	groupSearchTimer = setTimeout(reloadGroups, 180);
}
function toggleGroup(path) {
	const item = groupTree?.items.find((entry) => entry.kind === 'group' && entry.path === path);
	if (!item) return;
	const key = openGroupsKey(activeTableId, currentView()?.id);
	const saved = readLegacyPreference(key);
	const open = new Set(
		Array.isArray(saved)
			? saved
			: groupTree.items.flatMap((entry) => (entry.open ? [entry.path] : []))
	);
	if (item.open) open.delete(path);
	else open.add(path);
	try {
		localStorage.setItem(key, JSON.stringify([...open]));
	} catch {
		showWriteError('This browser could not remember which groups are open.');
		return;
	}
	announce((item.open ? 'Closed ' : 'Opened ') + groupText(item));
	reloadGroups();
}
const groupContinuationObserver = new IntersectionObserver(
	(entries) => {
		const seen = entries.filter((entry) => entry.isIntersecting && entry.target.isConnected);
		if (!seen.length || !groupTree) return;
		const view = openGroupsKey(activeTableId, currentView()?.id);
		if (groupLimits.view !== view) groupLimits = { view, values: {} };
		for (const { target } of seen) {
			groupContinuationObserver.unobserve(target);
			groupLimits.values[target.dataset.groupMore] = Number(target.dataset.loaded) * 2;
		}
		if (loadingTable) deferredRefresh = true;
		else reloadGroups();
	},
	{ root: document.querySelector('#iris-workspace-main'), rootMargin: '0px 0px 900px 0px' }
);

// Labels
const groupNumber = (value) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const tidyNumber = (value) => Number(value.toPrecision(12));
function groupLevelLabel(level) {
	if (!level) return '';
	if (level.sql !== undefined) return level.label || 'SQL';
	return (
		groupFieldLabel(level.column) +
		(level.bucket
			? ' by ' + groupBuckets[level.bucket].toLowerCase()
			: level.step
				? ' in steps of ' + level.step
				: '')
	);
}
/** One stored value as a cell would write it. */
function groupValueText(col, value) {
	if (value === null || value === undefined || value === '') return '';
	if (['bool', 'checkbox'].includes(col?.type)) return value ? 'Yes' : 'No';
	if (col?.refTable)
		return propertyList(value)
			.map((id) => backend.referenceTitle(col.refTable, String(id)) ?? 'Untitled')
			.join(', ');
	if (typeof value === 'string' && value.startsWith('[')) return propertyList(value).join(', ');
	if (calendarTypes.includes(col?.type) && typeof value === 'string') return formatDateCell(value);
	return String(value);
}
function groupText({ depth, group: { key } }) {
	const level = tableGrouping()?.levels[depth];
	if (key === null) return 'No value';
	if (level?.bucket) {
		const date = localDate(key);
		if (level.bucket === 'month') return monthTitle.format(date);
		if (level.bucket === 'quarter')
			return 'Q' + (Math.floor(date.getMonth() / 3) + 1) + ' ' + date.getFullYear();
		if (level.bucket === 'year') return String(date.getFullYear());
		return (level.bucket === 'week' ? 'Week of ' : '') + formatDateCell(key);
	}
	if (level?.step)
		return [key, key + 1].map((n) => groupNumber(tidyNumber(n * level.step))).join(' to ');
	return groupValueText(groupField(level?.column), key);
}
function groupTotalText({ column, value, values, more }) {
	const total = tableGrouping()?.totals?.find((entry) => entry.column === column);
	const col = columns.find((entry) => entry.source === column || entry.id === column);
	if (values)
		return (
			values.map((entry) => groupValueText(col, entry)).join(', ') +
			(more ? ' and ' + groupNumber(more) + ' more' : '')
		);
	if (value === null) return '';
	// The lowest and highest are stored values; everything else is a result.
	if (['min', 'max'].includes(total?.show)) return groupValueText(col, value);
	return typeof value === 'number' ? groupNumber(value) : String(value);
}

// Rows
/** What the table draws, in order: group headings, their rows, then pages added since. */
function groupedItems() {
	const byId = new Map(rows.map((row) => [row.id, row]));
	const items = groupTree.items.flatMap((item) => {
		if (item.kind !== 'row') return [item];
		const row = byId.get(item.id);
		byId.delete(item.id);
		return row ? [{ ...item, row }] : [];
	});
	return [...items, ...[...byId.values()].map((row) => ({ kind: 'row', depth: 0, row }))];
}
function groupRowOpening(item) {
	if (item.kind === 'group') return '<tr class="group-row"><td class="selection-cell"></td>';
	return (
		'<tr class="group-more" data-group-more="' +
		esc(item.path) +
		'" data-loaded="' +
		item.loaded +
		'"><td class="selection-cell"></td>'
	);
}
function groupRowCells(item, cols) {
	if (item.kind === 'more')
		return (
			'<td colspan="' +
			(cols.length + 1) +
			'"><span class="cell read-only muted">' +
			groupNumber(item.left) +
			' more ' +
			(item.depth === tableGrouping()?.levels.length ? 'rows' : 'groups') +
			' load as you scroll</span></td>'
		);
	const text = groupText(item);
	return (
		cols
			.map((col) => {
				if (col === groupColumn)
					return (
						'<td class="pinned-column">' +
						action(
							'toggle-group',
							'',
							icon('right') +
								'<span class="group-label">' +
								esc(text) +
								'</span><span class="group-count">' +
								groupNumber(item.group.count) +
								'</span>',
							'cell group-toggle',
							'data-group-path="' +
								esc(item.path) +
								'" aria-expanded="' +
								item.open +
								'" aria-label="' +
								esc(
									text +
										', ' +
										groupNumber(item.group.count) +
										(item.group.count === 1 ? ' row' : ' rows')
								) +
								'" style="--depth:' +
								item.depth +
								'"',
							text
						) +
						'</td>'
					);
				const total = item.group.totals.find(({ column }) => [col.source, col.id].includes(column));
				const value = total ? groupTotalText(total) : '';
				return (
					'<td data-col="' +
					esc(col.id) +
					'"><span class="cell read-only"' +
					(value ? ' title="' + esc(value) + '"' : '') +
					'><span class="cell-text">' +
					esc(value) +
					'</span></span></td>'
				);
			})
			.join('') + '<td></td>'
	);
}
/** The group column beside a row: the exact value behind a date range or a step. */
function groupColumnCell(item) {
	const level = tableGrouping()?.levels.findLast((entry) => entry.bucket || entry.step);
	const col = level && groupField(level.column);
	const value = item.row && col ? groupValueText(col, item.row[col.id]) : '';
	return (
		'<td class="pinned-column"><span class="cell read-only group-value" style="--depth:' +
		item.depth +
		'">' +
		esc(value) +
		'</span></td>'
	);
}
function groupColumnHeading() {
	const label = tableGrouping()?.levels.map(groupLevelLabel).join(', then ') ?? 'Group';
	return (
		'<th scope="col" class="pinned-column">' +
		action(
			'group',
			'Group options',
			icon('layers') + '<span class="column-label">' + esc(label) + '</span>',
			'head-cell',
			'aria-haspopup="dialog" aria-controls="menu" aria-expanded="false"',
			label
		) +
		'</th>'
	);
}

// Options menu. A change runs and saves before the menu shows it; a mistake stays beside its box.
let groupSaving = false;
let groupPlace = '';
const cleanGrouping = (grouping) => {
	const totals = grouping.totals ?? [];
	const orderable = new Set(
		totals.filter(({ show }) => show !== 'list').map(({ column }) => column)
	);
	return {
		levels: grouping.levels.map((level) =>
			level.order?.total !== undefined && !orderable.has(level.order.total)
				? { ...level, order: { direction: level.order.direction } }
				: level
		),
		...(totals.length ? { totals } : {})
	};
};
async function changeGrouping(next, place) {
	const view = currentView();
	if (groupSaving || !view) return;
	const table = activeTableId;
	groupSaving = true;
	pendingWrites++;
	$('#menu .group-options')?.setAttribute('aria-busy', 'true');
	let saved;
	try {
		saved = await backend.saveViewGrouping(
			table,
			view.id,
			view.revision,
			next && cleanGrouping(next)
		);
	} catch (error) {
		const message = error?.violations?.[0]?.message || error?.message || String(error);
		const alert = $('#menu .group-error');
		if (alert) {
			alert.textContent = message;
			alert.hidden = false;
			alert.scrollIntoView({ block: 'nearest' });
			$('#menu .group-sql')?.setAttribute('aria-invalid', 'true');
		} else showWriteError(message);
	} finally {
		groupSaving = false;
		pendingWrites--;
		$('#menu .group-options')?.removeAttribute('aria-busy');
	}
	if (!saved) {
		flushDeferredRefresh();
		return;
	}
	if (activeTableId !== table || currentView() !== view) return;
	groupLimits = { view: null, values: {} };
	clearSelection();
	deferredRefresh = false;
	const showing = Boolean($('#menu .group-options'));
	await openLocalTable(table, saved.id, { refresh: true, allowQueryDialog: true });
	if (!showing || !$('#menu .group-options') || activeTableId !== table) return;
	if (next) openGroupOptions(null, place);
	else closeMenu();
}
const groupBack = (place, label) =>
	'<button type="button" class="option" data-group-place="' +
	esc(place) +
	'">' +
	icon('left') +
	'<b>' +
	esc(label) +
	'</b></button><div class="divider"></div>';
const groupOption = (place, label, value, symbol) =>
	'<button type="button" class="option" data-group-place="' +
	esc(place) +
	'">' +
	symbol +
	'<span>' +
	esc(label) +
	'</span><span class="option-value">' +
	esc(value) +
	'</span>' +
	icon('right') +
	'</button>';
const groupChoice = (change, value, label, selected, symbol = '') =>
	'<button type="button" class="option" data-group-change="' +
	change +
	'" data-value="' +
	esc(value) +
	'" aria-pressed="' +
	selected +
	'">' +
	symbol +
	'<span>' +
	esc(label) +
	'</span>' +
	(selected ? '<span class="tick">' + icon('check') + '</span>' : '') +
	'</button>';
const groupRemove = (change, label) =>
	'<div class="divider"></div><button type="button" class="option danger" data-group-change="' +
	change +
	'">' +
	icon('trash') +
	label +
	'</button>';
function groupSQLEditor(value, change, label, example, name) {
	return (
		'<form class="group-sql-form" data-group-sql="' +
		change +
		'">' +
		(name === undefined
			? ''
			: '<label>Heading<input class="menu-input" name="label" maxlength="100" placeholder="SQL" value="' +
				esc(name) +
				'"></label>') +
		'<label>' +
		label +
		'<textarea class="menu-input group-sql" name="sql" rows="4" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="' +
		esc(example) +
		'">' +
		esc(value) +
		'</textarea></label><div class="group-names" role="group" aria-label="Insert a column">' +
		columns
			.filter((col) => col.source)
			.map(
				(col) =>
					'<button type="button" data-group-insert="' +
					esc(col.source) +
					'" title="' +
					esc(col.label) +
					'">' +
					esc(col.source) +
					'</button>'
			)
			.join('') +
		'</div><button type="submit" class="group-apply">Use this SQL</button></form>'
	);
}
function groupMenu(place) {
	const grouping = tableGrouping() ?? { levels: [] };
	const totals = grouping.totals ?? [];
	const [section, argument] = place.split(/:(.*)/s);
	const index = Number(argument);
	const level = grouping.levels[index];
	const fields = (skip = () => false) => columns.filter((col) => col.source && !skip(col));
	if (section === 'column')
		return (
			groupBack(level ? 'level:' + index : '', 'Group by') +
			groupOption('sql:' + index, 'Your own SQL', '', icon('code')) +
			fields()
				.map((col) =>
					groupChoice('column', col.id, col.label, level?.column === col.id, propIcon(col))
				)
				.join('')
		);
	if (section === 'sql')
		return (
			groupBack(level ? 'level:' + index : 'column:' + index, 'Group by your own SQL') +
			groupSQLEditor(
				level?.sql ?? '',
				'level-sql',
				'Value to group by',
				"case when amount >= 100 then 'Big' else 'Small' end",
				level?.label ?? ''
			)
		);
	if (section === 'level' && level) {
		const type = groupField(level.column)?.type;
		const order = level.order ?? { direction: 'asc' };
		return (
			groupBack('', index ? 'Group inside' : 'Group by') +
			(level.sql === undefined
				? groupOption(
						'column:' + index,
						'Column',
						groupFieldLabel(level.column),
						propIcon(groupField(level.column) ?? {})
					)
				: groupOption('sql:' + index, level.label || 'SQL', level.sql, icon('code')) +
					groupOption('column:' + index, 'Use a column instead', '', icon('table'))) +
			(calendarTypes.includes(type)
				? '<div class="divider"></div>' +
					menuLabel('By') +
					Object.entries(groupBuckets)
						.map(([value, label]) => groupChoice('bucket', value, label, level.bucket === value))
						.join('') +
					groupChoice('bucket', '', 'Exact value', !level.bucket)
				: '') +
			(['number', 'int'].includes(type)
				? '<form class="group-sql-form" data-group-sql="step"><label>In steps of' +
					'<input class="menu-input" name="step" inputmode="decimal" autocomplete="off" placeholder="Every value on its own" value="' +
					esc(level.step ?? '') +
					'"></label><button type="submit" class="group-apply">Apply</button></form>'
				: '') +
			'<div class="divider"></div>' +
			menuLabel('Order') +
			groupChoice('order', '', 'By the group', order.total === undefined) +
			totals
				.filter(({ show }) => show !== 'list')
				.map(({ column }) =>
					groupChoice(
						'order',
						column,
						'By ' + groupFieldLabel(column),
						order.total === column,
						propIcon(groupField(column) ?? {})
					)
				)
				.join('') +
			'<div class="divider"></div>' +
			groupChoice('direction', 'desc', 'Highest or newest first', order.direction === 'desc') +
			groupChoice('direction', 'asc', 'Lowest or oldest first', order.direction === 'asc') +
			groupRemove('remove-level', index ? 'Remove this level' : 'Remove')
		);
	}
	if (section === 'add-total')
		return (
			groupBack('', 'Show on the group row') +
			fields((col) => totals.some(({ column }) => column === col.id))
				.map(
					(col) =>
						'<button type="button" class="option" data-group-place="total:' +
						esc(col.id) +
						'">' +
						propIcon(col) +
						'<span>' +
						esc(col.label) +
						'</span></button>'
				)
				.join('')
		);
	if (section === 'total' || section === 'total-sql') {
		const total = totals.find(({ column }) => column === argument);
		const numeric = ['number', 'int'].includes(groupField(argument)?.type);
		if (section === 'total-sql')
			return (
				groupBack('total:' + argument, groupFieldLabel(argument)) +
				groupSQLEditor(
					total?.sql ?? '',
					'total-sql',
					'Total for each group',
					"sum(amount) filter (where status = 'Done')"
				)
			);
		return (
			groupBack(total ? '' : 'add-total', groupFieldLabel(argument)) +
			Object.entries(groupCalculations)
				.filter(([key]) => numeric || !['sum', 'average'].includes(key))
				.map(([key, label]) => groupChoice('show', key, label, total?.show === key))
				.join('') +
			groupOption('total-sql:' + argument, 'Your own SQL', total?.sql ?? '', icon('code')) +
			(total ? groupRemove('remove-total', 'Remove') : '')
		);
	}
	return (
		menuLabel('Group by') +
		grouping.levels
			.map((entry, at) =>
				groupOption(
					'level:' + at,
					groupLevelLabel(entry),
					'',
					entry.sql === undefined ? propIcon(groupField(entry.column) ?? {}) : icon('code')
				)
			)
			.join('') +
		(grouping.levels.length < 3
			? groupOption(
					'column:' + grouping.levels.length,
					grouping.levels.length ? 'Group inside each group' : 'Choose a column or SQL',
					'',
					icon('plus')
				)
			: '') +
		(grouping.levels.length
			? '<div class="divider"></div>' +
				menuLabel('Shown on the group row') +
				totals
					.map(({ column, show, sql }) =>
						groupOption(
							'total:' + column,
							groupFieldLabel(column),
							sql === undefined ? groupCalculations[show] : 'SQL',
							propIcon(groupField(column) ?? {})
						)
					)
					.join('') +
				groupOption('add-total', 'Add a total', '', icon('plus')) +
				groupRemove('remove', 'Stop grouping')
			: '')
	);
}
function openGroupOptions(anchor, place = '') {
	const from = anchor ?? $('#toolbar [data-action=group]');
	if (!from) return;
	groupPlace = place;
	showMenu(
		from,
		'<div class="chart-options group-options">' +
			groupMenu(place) +
			'<p class="group-error" role="alert" hidden></p></div>',
		'[name=sql], button'
	);
	from.setAttribute('aria-expanded', 'true');
}
function groupingWith(change, value) {
	const grouping = structuredClone(tableGrouping() ?? { levels: [] });
	const [section, argument] = groupPlace.split(/:(.*)/s);
	const index = Number(argument);
	const level = grouping.levels[index];
	switch (change) {
		case 'column': {
			const dated = calendarTypes.includes(groupField(value)?.type);
			grouping.levels[index] = {
				column: value,
				...(dated ? { bucket: 'month' } : {}),
				order: { direction: dated ? 'desc' : 'asc' }
			};
			return [grouping, 'level:' + index];
		}
		case 'bucket':
			if (value) level.bucket = value;
			else delete level.bucket;
			return [grouping, groupPlace];
		case 'step':
			if (value) level.step = Number(value.replaceAll(',', ''));
			else delete level.step;
			return [grouping, groupPlace];
		case 'level-sql':
			grouping.levels[index] = {
				sql: value.sql,
				...(value.label.trim() ? { label: value.label.trim() } : {}),
				order: level?.order ?? { direction: 'asc' }
			};
			return [grouping, 'level:' + index];
		case 'order':
			level.order = {
				...(value ? { total: value } : {}),
				direction: value ? 'desc' : (level.order?.direction ?? 'asc')
			};
			return [grouping, groupPlace];
		case 'direction':
			level.order = { ...level.order, direction: value };
			return [grouping, groupPlace];
		case 'show':
		case 'total-sql': {
			const next = {
				column: argument,
				...(change === 'show' ? { show: value } : { sql: value.sql })
			};
			const at = (grouping.totals ??= []).findIndex(({ column }) => column === argument);
			if (at < 0) grouping.totals.push(next);
			else grouping.totals[at] = next;
			// A total cannot show in a column that is out of sight.
			if (hiddenColumns.has(argument)) changeColumnVisibility(argument);
			return [grouping, ''];
		}
		case 'remove-total':
			grouping.totals = grouping.totals.filter(({ column }) => column !== argument);
			return [grouping, ''];
		case 'remove-level':
			grouping.levels.splice(index, 1);
			return [grouping.levels.length ? grouping : null, ''];
		default:
			return [null, ''];
	}
}
document.addEventListener('click', (event) => {
	const button = event.target.closest?.(
		'[data-group-place], [data-group-change], [data-group-insert]'
	);
	if (!button) return;
	// The workspace click handler would close the menu this click is about to change.
	event.stopImmediatePropagation();
	if (groupSaving) return;
	const { groupPlace: place, groupChange: change, groupInsert: name, value } = button.dataset;
	if (place !== undefined) openGroupOptions(menuAnchor, place);
	else if (change) void changeGrouping(...groupingWith(change, value));
	else {
		const input = $('#menu .group-sql');
		const plain = /^[a-z_][a-z0-9_]*$/i.test(name);
		input.focus();
		input.setRangeText(
			plain ? name : '"' + name.replaceAll('"', '""') + '"',
			input.selectionStart,
			input.selectionEnd,
			'end'
		);
	}
});
// Captured, because the router takes any form submit that reaches the page's container.
document.addEventListener(
	'submit',
	(event) => {
		const form = event.target.closest?.('[data-group-sql]');
		if (!form) return;
		event.preventDefault();
		if (groupSaving) return;
		const values = Object.fromEntries(new FormData(form));
		const change = form.dataset.groupSql;
		void changeGrouping(...groupingWith(change, change === 'step' ? values.step.trim() : values));
	},
	true
);
document.addEventListener('keydown', (event) => {
	if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
	const form = event.target.closest?.('[data-group-sql]');
	if (!form) return;
	event.preventDefault();
	event.stopImmediatePropagation();
	form.requestSubmit();
});

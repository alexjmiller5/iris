const $ = (selector) => document.querySelector(selector);
const esc = (value = '') =>
	String(value ?? '').replace(
		/[&<>"']/g,
		(char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
	);
const action = (name, label, content, cls = '', extra = '', tooltip = label) =>
	'<button type="button" data-action="' +
	name +
	'" class="' +
	cls +
	'" ' +
	extra +
	(label ? ' aria-label="' + esc(label) + '"' : '') +
	(tooltip ? ' title="' + esc(tooltip) + '"' : '') +
	'>' +
	content +
	'</button>';
const glyph = (name, label, symbol, cls = 'tool') => action(name, label, icon(symbol), cls);
const workspaceRoot = document.querySelector('.iris-workspace');
const backend = window.irisWorkspaceBackend;
let options = {};
let columns = [];
let catalogColumns = [];
const copyIdColumn = { id: 'button:copy-id', label: 'Copy ID', type: 'button', width: 94 };
let rows = [];
let title = 'Iris workspace';
let current = null;
let views = [];
let defaultViewId = null;
let writable = false;
let viewCreationError = 'Choose a table.';
const viewIcons = {
	table: 'table',
	board: 'board',
	calendar: 'calendar',
	gallery: 'grid',
	chart: 'chart'
};
const selectedRows = new Set();
let selectionAnchor = null;
let showMonth = new Date();
let query = '',
	peekId = null,
	recordMode = 'center',
	favorite = true,
	searchOpen = false;
let newRecord = null;
let recordOpeningMode = 'center';
const recordLayouts = [
	['center', 'Center view', 'centerView'],
	['side', 'Side view', 'panel'],
	['full', 'Full screen', 'expand']
];
// A linked page open over another table. The grid behind it keeps its own columns and rows.
let linkedPage = null;
const peekRecord = () => linkedPage?.row ?? findRecord(peekId);
const pageTable = (inPeek) => (inPeek && linkedPage ? linkedPage.table : activeTableId);
const pageColumns = (inPeek) => (inPeek && linkedPage ? linkedPage.columns : columns);
const pageWritable = (inPeek) => (inPeek && linkedPage ? !linkedPage.readOnly : writable);
let lastPress;
document.addEventListener('pointerdown', (event) => (lastPress = event), { capture: true });
/** A click outside an open dialog. A drag, such as a text selection, that only ends outside is not one. */
function clickedOutside(dialog, event) {
	const box = dialog.getBoundingClientRect();
	return [lastPress, event].every(
		(point) =>
			point?.target === dialog &&
			(point.clientX < box.left ||
				point.clientX > box.right ||
				point.clientY < box.top ||
				point.clientY > box.bottom)
	);
}
const columnOptions = (col) => col.choices ?? options[col.id];
const findRecord = (id) =>
	newRecord?.id === id
		? newRecord
		: (rows.find((row) => row.id === id) ?? (remoteRecord?.id === id ? remoteRecord : null));
let drag = null,
	resizing = null;
let hiddenColumns = new Set();
let wrappedColumns = new Set();
let inlineEdit = null;
let recordTitleDraft = null;
let pendingWrites = 0;
let deferredRefresh = false;
function animateSurface(node, keyframes, duration, easing = 'cubic-bezier(.2,.7,.25,1)') {
	if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
		node.animate?.(keyframes, { duration, easing });
}
function skeletonRows(rows, columns) {
	return ('<div aria-hidden="true">' + '<span></span>'.repeat(columns) + '</div>').repeat(rows);
}
/** Rows still on their way to this device, in the table's own columns. */
function ghostRows(count, columns) {
	return (
		'<tr class="ghost-row" aria-hidden="true"><td class="selection-cell"></td>' +
		'<td><span></span></td>'.repeat(columns) +
		'<td></td></tr>'
	).repeat(count);
}
function workspaceSkeleton(label, rows, columns) {
	return (
		'<div class="loading-skeleton" role="status" aria-label="' +
		esc(label) +
		'" style="--skeleton-columns:' +
		columns +
		'">' +
		skeletonRows(rows, columns) +
		'</div>'
	);
}
const announce = (message) => {
	$('#live').textContent = message;
};
const optionTone = (value, choices) => {
	const candidate = choices?.find(([label]) => label === value)?.[1];
	return ['gray', 'blue', 'green', 'red', 'orange', 'purple', 'pink', 'yellow'].includes(candidate)
		? candidate
		: 'gray';
};
const badge = (key, value, choices = options[key]) => {
	const status = key === 'status';
	const tone = optionTone(value, choices);
	return (
		'<span class="pill ' +
		tone +
		(status ? ' status' : '') +
		'">' +
		(status ? '<span class="dot"></span>' : '') +
		'<span class="pill-label">' +
		esc(value) +
		'</span></span>'
	);
};
const display = (col, row) => {
	const value = row[col.id];
	if (value === null || value === undefined || value === '')
		return col.id === 'name' ? '<span class="muted">Untitled</span>' : '';
	if (['bool', 'checkbox'].includes(col.type)) return value ? icon('check') : '';
	if (columnOptions(col)?.length)
		return (col.type === 'multi_select' ? propertyList(value) : [value])
			.map((label) => badge(col.id, label, columnOptions(col)))
			.join('');
	if (isCalendarProperty(col) && typeof value === 'string')
		return '<span class="cell-text">' + esc(formatDateCell(value)) + '</span>';
	const text = Array.isArray(value)
		? value.join(', ')
		: typeof value === 'object'
			? JSON.stringify(value)
			: value;
	return '<span class="cell-text">' + esc(text) + '</span>';
};
const narrowSidebar = matchMedia('(max-width: 630px)');
// Every open starts with the sidebar closed.
let desktopSidebarOpen = false;
let mobileSidebarOpen = false;
const collapsedSections = new Set();
const sidebarIsOpen = () => (narrowSidebar.matches ? mobileSidebarOpen : desktopSidebarOpen);
function layoutSidebar() {
	const open = sidebarIsOpen();
	workspaceRoot.classList.toggle('sidebar-closed', !open);
	$('#sidebar').inert = !open;
	$('#sidebar-backdrop').hidden = !narrowSidebar.matches || !open;
	const button = $('#top [data-action="expand-sidebar"]');
	if (button) button.hidden = open;
}
function setSidebar(open, track = true) {
	workspaceRoot.classList.add('sidebar-animate');
	if (narrowSidebar.matches) mobileSidebarOpen = open;
	else {
		desktopSidebarOpen = open;
	}
	closeMenu();
	layoutSidebar();
	$(
		open ? '#sidebar [data-action="collapse-sidebar"]' : '#top [data-action="expand-sidebar"]'
	)?.focus({ preventScroll: true });
	if (track) recordNavigation();
}
narrowSidebar.addEventListener('change', () => {
	mobileSidebarOpen = false;
	const focusInSidebar = $('#sidebar').contains(document.activeElement);
	layoutSidebar();
	if (focusInSidebar && !sidebarIsOpen())
		$('#top [data-action="expand-sidebar"]')?.focus({ preventScroll: true });
});
function sidebarSection(id, label, extra = '') {
	const open = !collapsedSections.has(id);
	return (
		'<div class="side-label">' +
		action(
			'sidebar-section',
			'',
			icon(open ? 'down' : 'right') + label,
			'section-toggle',
			'data-section="' + id + '" aria-controls="' + id + '-pages" aria-expanded="' + open + '"'
		) +
		extra +
		'</div>' +
		'<div id="' +
		id +
		'-pages" ' +
		(open ? '' : 'hidden') +
		'>' +
		tableLinks(id === 'favorite') +
		'</div>'
	);
}
function sidebar() {
	$('#sidebar').innerHTML =
		'<div class="sidebar-header">' +
		action(
			'workspace',
			'Workspace menu',
			'<img src="/favicon.svg" alt="" width="26" height="26">',
			'workspace-name'
		) +
		action(
			'collapse-sidebar',
			'Collapse sidebar',
			icon('collapse'),
			'collapse-sidebar',
			'aria-controls="sidebar" aria-expanded="true" aria-keyshortcuts="Meta+\\ Control+\\ Meta+Shift+\\ Control+Shift+\\"'
		) +
		'</div>' +
		action(
			'global-search',
			'Search workspace',
			icon('search') + ' Search',
			'',
			'aria-keyshortcuts="Meta+K Control+K"'
		) +
		action('home', '', icon('home') + ' Home') +
		(tableEntries.some((table) => table.favorite) ? sidebarSection('favorite', 'Favorites') : '') +
		sidebarSection('private', 'Private');
}
const syncIcons = {
	connect: 'link',
	reconnect: 'link-off',
	clean: 'cloud-check',
	syncing: 'refresh',
	queued: 'cloud-upload',
	offline: 'wifi-off',
	review: 'clipboard-text',
	error: 'alert-triangle'
};
const syncActions = {
	connect: ['connect', 'Connect to a hub'],
	reconnect: ['connect', 'Reconnect'],
	clean: ['connect', 'Connection settings'],
	review: ['connect', 'Review edits'],
	error: ['retry-sync', 'Retry sync']
};
const syncButton = $('#workspace-sync');
const syncPanel = $('#workspace-sync-panel');
function positionSyncPanel() {
	const rect = syncButton.getBoundingClientRect();
	syncPanel.style.top = rect.bottom + 6 + 'px';
	syncPanel.style.right = Math.max(8, innerWidth - rect.right) + 'px';
}
syncPanel.addEventListener('beforetoggle', (event) => {
	if (event.newState === 'open') positionSyncPanel();
});
window.addEventListener('resize', () => {
	if (syncPanel.matches(':popover-open')) positionSyncPanel();
});
window.irisWorkspaceConnectionChanged = () => {
	const state = backend?.syncIndicator?.();
	if (!state) return;
	if (syncButton.dataset.tone !== state.tone) {
		syncButton.dataset.tone = state.tone;
		syncButton.innerHTML = icon(syncIcons[state.tone]);
	}
	syncButton.setAttribute('aria-label', state.label);
	$('#workspace-sync-heading').textContent = state.label;
	$('#workspace-sync-detail').textContent = state.detail;
	const panelAction = $('#workspace-sync-action');
	const next = syncActions[state.tone];
	if (!next && document.activeElement === panelAction)
		$('#workspace-sync-heading').focus({ preventScroll: true });
	panelAction.hidden = !next;
	if (next) [panelAction.dataset.action, panelAction.textContent] = next;
};
function renderTop() {
	$('#top .left').innerHTML = action(
		'expand-sidebar',
		'Expand sidebar',
		icon('expandSidebar'),
		'tool',
		'aria-controls="sidebar" aria-expanded="false" aria-keyshortcuts="Meta+\\ Control+\\ Meta+Shift+\\ Control+Shift+\\"' +
			(sidebarIsOpen() ? ' hidden' : '')
	);
	$('#top .top-actions').innerHTML =
		(activeTableId
			? action(
					'favorite',
					favorite ? 'Remove from favorites' : 'Add to favorites',
					icon('star'),
					favorite ? 'starred' : '',
					favoriteState.unavailable ? 'aria-disabled="true"' : '',
					favoriteState.unavailable || (favorite ? 'Remove from favorites' : 'Add to favorites')
				)
			: '') + glyph('page-menu', 'Row menu', 'more', '');
	window.irisWorkspaceConnectionChanged();
}
function heading() {
	const table = tableEntries.find((entry) => entry.id === activeTableId);
	$('#heading').innerHTML =
		'<span class="big-icon">' +
		icon('table') +
		'</span><h1>' +
		esc(title) +
		'</h1>' +
		(hubWindow && !downloading
			? '<span class="window-count" title="Recent rows kept on this device">' +
				esc(hubWindow.label) +
				'</span>'
			: '') +
		viewMark(table) +
		tableMark(table) +
		linkedTablesButton(table);
}
const viewStripObserver = new ResizeObserver(layoutViewTabs);
function layoutViewTabs() {
	const strip = $('#toolbar .view-strip');
	const more = strip.querySelector('[data-action="more-views"]');
	const buttons = [...strip.querySelectorAll('[role="tab"]')];
	if (!buttons.length) return;

	const previousHidden = buttons.filter((button) => button.hidden);
	const focused = document.activeElement;
	const active = buttons.find((button) => button.classList.contains('current')) ?? buttons[0];
	for (const button of buttons) button.hidden = false;
	more.hidden = false;
	active.style.maxWidth = '';

	const width = (element) => element.getBoundingClientRect().width;
	const gap = parseFloat(getComputedStyle(strip).columnGap);
	const available = width(strip) - width(strip.querySelector('[data-action="add-view"]')) - gap;
	const widths = buttons.map(width);
	const total = widths.reduce((sum, value) => sum + value + gap, -gap);
	const overflowing = buttons.length > 1 && total > available;
	const limit = available - (overflowing ? width(more) + gap : 0);
	const activeWidth = width(active);
	let spare = limit - activeWidth;

	// Keep the active tab visible and use the rest of the strip for an ordered prefix.
	if (spare < 0) active.style.maxWidth = Math.max(0, limit) + 'px';
	buttons.forEach((button, index) => {
		if (button === active) return;
		spare -= widths[index] + gap;
		button.hidden = overflowing && spare < 0;
	});
	more.hidden = !overflowing;
	if (menuAnchor === more) {
		const hidden = buttons.filter((button) => button.hidden);
		if (
			hidden.length !== previousHidden.length ||
			hidden.some((button, index) => button !== previousHidden[index])
		) {
			closeMenu();
			(more.hidden ? active : more).focus({ preventScroll: true });
		} else positionMenu(more);
	} else if (buttons.includes(menuAnchor) && menuAnchor.hidden) {
		closeMenu();
		more.focus({ preventScroll: true });
	} else if (focused === more && more.hidden) {
		active.focus({ preventScroll: true });
	} else if (buttons.includes(focused) && focused.hidden) {
		more.focus({ preventScroll: true });
	}
}
function openViewOverflow(button, last = false) {
	const hidden = [...$('#toolbar .tabs').querySelectorAll('[role="tab"][hidden]')];
	if (!hidden.length) return;
	showMenu(
		button,
		hidden
			.map((tab) =>
				item(
					'overflow-view',
					tab.innerHTML,
					'',
					'data-view="' + esc(tab.dataset.view) + '"',
					'overflow-view'
				)
			)
			.join('')
	);
	const menu = $('#menu');
	menu.setAttribute('aria-label', 'More views');
	button.setAttribute('aria-expanded', 'true');
	menu.querySelector(last ? 'button:last-child' : 'button').focus();
}
function toolbar() {
	const view = currentView();
	const savedFilters = savedFilterLabels(view);
	const hasFilters = savedFilters.length > 0;
	viewStripObserver.disconnect();
	const find = $('#query');
	const caret = searchOpen &&
		document.activeElement === find && [find.selectionStart, find.selectionEnd];
	$('#toolbar').innerHTML =
		'<div class="view-strip"><div class="tabs" role="tablist" aria-label="Database views">' +
		views
			.map((view) =>
				action(
					'view',
					'',
					(icon(view.icon) || icon(viewIcons[view.type] ?? 'table')) +
						'<span>' +
						esc(view.name) +
						'</span>' +
						tableMark(tableEntries.find((entry) => entry.id === activeTableId)),
					current === view.name ? 'current' : '',
					'role="tab" aria-selected="' +
						(current === view.name) +
						'" data-view="' +
						esc(view.name) +
						'" data-view-id="' +
						esc(viewIdentity(view)) +
						'" aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"' +
						(view.icon && /^[a-z0-9-]+$/.test(view.icon) && !icon(view.icon)
							? ' data-tabler-icon="' + view.icon + '"'
							: ''),
					view.name
				)
			)
			.join('') +
		'</div>' +
		action(
			'more-views',
			'More views',
			icon('more'),
			'tool',
			'aria-haspopup="dialog" aria-controls="menu" aria-expanded="false" hidden'
		) +
		action(
			'add-view',
			'Add a view',
			icon('plus'),
			'tool',
			viewCreationError ? 'aria-disabled="true"' : 'aria-haspopup="dialog"',
			viewCreationError || 'Add a view'
		) +
		'</div><div class="tools">' +
		glyph('filter', 'Filter', 'filter', 'tool') +
		(currentView()?.type === 'chart' ? '' : glyph('sort', 'Sort', 'sort', 'tool')) +
		(currentView()?.type === 'table'
			? action(
					'group',
					'Group',
					icon('layers'),
					currentView().grouping ? 'tool on' : 'tool',
					viewCreationError
						? 'aria-disabled="true"'
						: 'aria-haspopup="dialog" aria-controls="menu" aria-expanded="false"',
					viewCreationError || 'Group'
				)
			: '') +
		'<div class="table-search' +
		(searchOpen ? ' open-search' : '') +
		'">' +
		action(
			'search',
			'Search database',
			icon('search'),
			query ? 'tool on' : 'tool',
			'aria-keyshortcuts="Meta+F Control+F" aria-controls="query" aria-expanded="' +
				searchOpen +
				'"' +
				(searchOpen ? ' inert' : '')
		) +
		'<input id="query" class="search-inline" placeholder="Type to search…" aria-label="Search database" ' +
		(searchOpen ? '' : 'inert ') +
		'value="' +
		esc(query) +
		'"></div>' +
		(currentView()?.chart
			? action(
					'chart-options',
					'Chart options',
					icon('sliders'),
					'tool',
					'aria-expanded="false" aria-controls="menu"'
				)
			: '') +
		action(
			'settings',
			'View settings',
			icon('settings'),
			'tool',
			'aria-expanded="false" aria-controls="menu"'
		) +
		newPageButton() +
		'</div>';
	if (caret) {
		// Replacing the focused input blurs it, which closes an empty search.
		toggleSearch(true);
		$('#query').setSelectionRange(...caret);
	}
	layoutViewTabs();
	viewStripObserver.observe($('#toolbar .view-strip'));
	loadCustomViewIcons($('#toolbar .tabs'), backend.loadTablerIconSet);
	const definition = getViewQuery(view);
	const sorts = definition.sorts
		.map((sort) => sort.saved?.label ?? queryField(sort.field)?.col.label)
		.filter(Boolean);
	const viewChip = (section, label) =>
		action(
			section,
			'',
			icon(section) + '<span>' + esc(label) + '</span>' + icon('down'),
			'view-chip',
			'aria-haspopup="dialog" aria-controls="view-options" aria-expanded="' +
				Boolean(
					$('#view-options').open &&
					viewMenuAnchor?.chip &&
					viewMenuSection === section &&
					viewMenuAnchor.button.textContent === label
				) +
				'"'
		);
	$('#filterbar').innerHTML =
		hasFilters || sorts.length
			? savedFilters.map((label) => viewChip('filter', label)).join('') +
				(sorts.length
					? viewChip('sort', sorts.length === 1 ? sorts[0] : sorts.length + ' sorts')
					: '') +
				action(
					'collapse-query-pills',
					'Hide filter and sort pills',
					icon('up'),
					'query-pills-collapse'
				)
			: '';
	$('#toolbar [data-action=filter]')?.classList.toggle('on', hasFilters);
	$('#toolbar [data-action=sort]')?.classList.toggle('on', Boolean(sorts.length));
	updateQueryPills();
}
function updateQueryPills() {
	const bar = $('#filterbar');
	bar.hidden = !bar.childElementCount || Boolean(currentView()?.layout?.filterPillsHidden);
}
function setQueryPillsCollapsed(collapsed) {
	const view = currentView();
	if (!view || Boolean(view.layout?.filterPillsHidden) === collapsed) return;
	view.layout = { ...view.layout, filterPillsHidden: collapsed };
	rememberWorkspaceChange();
	updateQueryPills();
}
function visibleRows() {
	const view = currentView();
	// The core already searched and ordered the rows inside the open groups.
	if (groupTree) return groupedItems().flatMap((item) => (item.row ? [item.row] : []));
	const text = query.toLowerCase();
	const references = text ? columns.filter((col) => col.refTable) : [];
	const list = rows.filter(
		(row) =>
			!text ||
			Object.values(row).some((value) => String(value).toLowerCase().includes(text)) ||
			references.some((col) =>
				propertyList(row[col.id]).some((id) =>
					backend.referenceTitle(col.refTable, id)?.toLowerCase().includes(text)
				)
			)
	);
	return configuredRows(list, view);
}
function cell(col, row, inPeek = false) {
	if (['document', 'attachment'].includes(col.type)) return resourceCell(col, row, inPeek);
	if (col.refTable) return referenceCell(col, row, inPeek);
	if (col.id === copyIdColumn.id)
		return action(
			'copy-row-id',
			col.label,
			esc(col.label),
			'cell row-action',
			'data-row="' + esc(row.id) + '"'
		);
	if (col.actionId)
		return action(
			'row-action',
			col.label,
			esc(col.label),
			'cell row-action',
			'data-row="' + esc(row.id) + '" data-row-action="' + esc(col.actionId) + '"'
		);

	if (
		col.readOnly ||
		!pageWritable(inPeek) ||
		['button', 'derived', 'system', 'relation', 'attachment', 'document'].includes(col.type)
	)
		return (
			'<span class="cell read-only">' +
			(display(col, row) || (inPeek ? '<span class="muted">Empty</span>' : '')) +
			'</span>'
		);
	const attrs =
		'data-field="' +
		esc(col.id) +
		'" data-row="' +
		esc(row.id) +
		'"' +
		(inPeek ? ' data-peek=""' : '');
	if (['bool', 'checkbox'].includes(col.type))
		return action(
			'toggle-property',
			col.label + ' for ' + (row.name || 'Untitled'),
			icon(row[col.id] ? 'checkbox' : 'square'),
			'cell check-cell',
			attrs + ' aria-pressed="' + Boolean(row[col.id]) + '"'
		);
	return action(
		'cell',
		col.label + ' for ' + (row.name || 'Untitled'),
		display(col, row) || (inPeek ? '<span class="muted">Empty</span>' : ''),
		'cell',
		attrs,
		col.id === 'name' && !inPeek ? '' : undefined
	);
}
function currentView() {
	return views.find((view) => view.name === current);
}
async function changeView(name, fromOverflow = false) {
	const view = views.find((item) => item.name === name);
	if (view && name !== current) await openLocalTable(activeTableId, view.id ?? name);
	if (fromOverflow) {
		const target =
			name === current
				? $('#toolbar [aria-selected="true"]')
				: $('#toolbar [data-action="more-views"]');
		target?.focus({ preventScroll: true });
	}
}
function calendarColumns() {
	const view = currentView();
	return {
		start:
			columns.find((column) => column.id === view?.dateField) ?? columns.find(isCalendarProperty),
		end: columns.find((column) => column.id === view?.endDateField)
	};
}
function canDragCalendarRow(row, start, end) {
	return writable && start && !start.readOnly && !(end?.readOnly && row[end.id]);
}
let calendarYears = [];
const monthNames = Array.from({ length: 12 }, (_, month) =>
	new Intl.DateTimeFormat('en-US', { month: 'long' }).format(new Date(2000, month, 1))
);
function monthMenu(kind) {
	const year = showMonth.getFullYear(),
		month = showMonth.getMonth();
	const choices =
		kind === 'pick-month'
			? monthNames.map((label, index) => [label, index === month, year, index])
			: calendarYears.map((value) => [String(value), value === year, value, month]);
	return choices
		.map(([label, chosen, toYear, toMonth]) =>
			action(
				'go-month',
				label,
				label + (chosen ? '<span class="tick">' + icon('check') + '</span>' : ''),
				'option',
				'data-from="' +
					kind +
					'" data-year="' +
					toYear +
					'" data-month="' +
					toMonth +
					'" aria-pressed="' +
					chosen +
					'"'
			)
		)
		.join('');
}
function goToMonth(year, month, focusAction) {
	showMonth = new Date(year, month, 1);
	database();
	$('#database [data-action="' + focusAction + '"]')?.focus();
	recordNavigation();
}
/** What an entry says: the row's title beside the linked titles the view lists, in its order. */
function calendarEntryLabel(row, shown) {
	const parts = shown.some((column) => column.refTable)
		? shown.flatMap((column) =>
				column.id === 'name'
					? [row.name]
					: column.refTable
						? propertyList(row[column.id]).map((id) => backend.referenceTitle(column.refTable, id))
						: []
			)
		: [row.name];
	return parts.filter(Boolean).join(' · ') || 'Untitled';
}
function calendar(data) {
	const first = new Date(showMonth.getFullYear(), showMonth.getMonth(), 1 - showMonth.getDay());
	const { start: startColumn, end: endColumn } = calendarColumns();
	const field = startColumn?.id;
	const endField = endColumn?.id;
	const spans = field
		? data.flatMap((row) => {
				const start = datePickerValue(row[field]).due;
				if (!start) return [];
				const end = endField ? datePickerValue(row[endField]).due : '';
				return [{ row, start, end: end > start ? end : start }];
			})
		: [];
	calendarYears = [
		...new Set([
			new Date().getFullYear(),
			showMonth.getFullYear(),
			...spans.flatMap(({ start, end }) => [Number(start.slice(0, 4)), Number(end.slice(0, 4))])
		])
	].sort((a, b) => b - a);
	const shown = (currentView()?.entryFields ?? []).flatMap(
		(id) => columns.find((column) => column.id === id) ?? []
	);
	const colored = shown.find((column) => column.type === 'select');
	const firstKey = dateKey(first),
		lastKey = dateKey(new Date(first.getFullYear(), first.getMonth(), first.getDate() + 41));
	const present = new Set(
		colored
			? spans
					.filter(({ start, end }) => start <= lastKey && firstKey <= end)
					.map(({ row }) => row[colored.id])
			: []
	);
	const picker = (name, label, text) =>
		action(name, label, text + icon('down'), 'month-picker', 'aria-expanded="false"');
	return (
		'<div class="month-controls"><strong>' +
		picker('pick-month', 'Choose month', monthNames[showMonth.getMonth()]) +
		picker('pick-year', 'Choose year', showMonth.getFullYear()) +
		'</strong>' +
		(present.size
			? '<div class="month-key">' +
				(columnOptions(colored) ?? [])
					.filter(([value]) => present.has(value))
					.map(([value]) => badge(colored.id, value, columnOptions(colored)))
					.join('') +
				'</div>'
			: '') +
		glyph('prev-month', 'Previous month', 'left') +
		glyph('next-month', 'Next month', 'right') +
		'</div>' +
		'<div class="month-grid">' +
		['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
			.map((day) => '<span class="month-weekday">' + day + '</span>')
			.join('') +
		Array.from({ length: 42 }, (_, index) => {
			const date = new Date(first.getFullYear(), first.getMonth(), first.getDate() + index);
			const key = dateKey(date);
			const entries = spans.filter(({ start, end }) => start <= key && key <= end);
			return (
				'<div class="month-date' +
				(date.getMonth() === showMonth.getMonth() ? '' : ' adjacent') +
				'" data-calendar-date="' +
				key +
				'"><span>' +
				date.getDate() +
				'</span>' +
				entries
					.map(({ row }) => {
						const label = calendarEntryLabel(row, shown);
						return action(
							'open-row',
							'Open ' + label,
							esc(label),
							'month-entry' +
								(colored ? ' toned ' + optionTone(row[colored.id], columnOptions(colored)) : ''),
							'data-row="' +
								esc(row.id) +
								'"' +
								(canDragCalendarRow(row, startColumn, endColumn) ? ' draggable="true"' : '')
						);
					})
					.join('') +
				'</div>'
			);
		}).join('') +
		'</div>'
	);
}
// Ordered reference lists: the id order is data, so moving a chip rewrites the list.
function reorderReference(list, from, to) {
	const inPeek = Boolean(list.closest('#peek'));
	const row = inPeek ? peekRecord() : findRecord(list.dataset.row);
	const col = pageColumns(inPeek).find((column) => column.id === list.dataset.field);
	if (!row || !col?.ordered || from === to) return;
	const ids = propertyList(row[col.id]);
	if (from < 0 || from >= ids.length || to < 0 || to >= ids.length) return;
	const [moved] = ids.splice(from, 1);
	ids.splice(to, 0, moved);
	// Note Files and Files hold {id, title} and save through their own revisioned write.
	const saved = ['document', 'attachment'].includes(col.type)
		? backend
				.reorderResources(
					pageTable(inPeek),
					row.id,
					col.id,
					ids.map((item) => item.id)
				)
				.then(
					() => window.irisWorkspaceRefresh?.(),
					(cause) => showWriteError(cause instanceof Error ? cause.message : String(cause), inPeek)
				)
		: writeValue(row, col, ids, inPeek);
	void Promise.resolve(saved).then(() =>
		$(
			(inPeek ? '#peek' : '#database') +
				' .file-list[data-reorder][data-field="' +
				CSS.escape(col.id) +
				'"] [data-index="' +
				to +
				'"]'
		)?.focus()
	);
}
// While a chip is dragged, the others move out of its way; the drop saves the order shown.
let referenceDrag = null;
document.addEventListener('dragstart', (event) => {
	const chip = event.target.closest?.('.file-list[data-reorder] [data-index]');
	if (!chip || !event.dataTransfer || writingOrEditing()) return;
	referenceDrag = {
		list: chip.closest('.file-list'),
		chip,
		from: Number(chip.dataset.index),
		next: chip.nextSibling,
		over: null,
		dropped: false
	};
	event.dataTransfer.effectAllowed = 'move';
	event.dataTransfer.setData('application/x-iris-reference', chip.dataset.value);
	chip.classList.add('reference-dragging');
});
document.addEventListener('dragover', (event) => {
	if (!referenceDrag) return;
	const { list, chip } = referenceDrag;
	if (!list.contains(event.target)) return;
	event.preventDefault();
	event.dataTransfer.dropEffect = 'move';
	const over = event.target.closest?.('[data-index]');
	// One move per chip entered: a wider neighbour must not swap back and forth under the pointer.
	if (over === referenceDrag.over) return;
	referenceDrag.over = over;
	if (!over || over === chip || over.parentNode !== list) return;
	const before = chip.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_PRECEDING;
	list.insertBefore(chip, before ? over : over.nextSibling);
});
document.addEventListener('drop', (event) => {
	if (!referenceDrag?.list.contains(event.target)) return;
	event.preventDefault();
	referenceDrag.dropped = true;
});
document.addEventListener('dragend', () => {
	if (!referenceDrag) return;
	const { list, chip, from, next, dropped } = referenceDrag;
	referenceDrag = null;
	chip.classList.remove('reference-dragging');
	const to = [...list.querySelectorAll('[data-index]')].indexOf(chip);
	// A drop outside the list, or Escape, puts the chip back.
	if (!dropped || to === from) list.insertBefore(chip, next);
	else reorderReference(list, from, to);
});
document.addEventListener('keydown', (event) => {
	if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
	const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
	const chip = step && event.target.closest?.('.file-list[data-reorder] [data-index]');
	if (!chip) return;
	event.preventDefault();
	const from = Number(chip.dataset.index);
	reorderReference(chip.closest('.file-list'), from, from + step);
});
let calendarDrag = null;
function calendarDropTarget(event) {
	const day = event.target.closest('.month-date');
	return day?.closest('.month-grid') === calendarDrag?.grid ? day : null;
}
function clearCalendarDrag() {
	if (!calendarDrag) return;
	calendarDrag.card.classList.remove('calendar-dragging');
	calendarDrag.target?.classList.remove('calendar-drop-target');
	calendarDrag = null;
}
$('#database').addEventListener('dragstart', (event) => {
	const card = event.target.closest('.month-entry[draggable="true"]');
	if (!card) return;
	const row = findRecord(card.dataset.row);
	const { start, end } = calendarColumns();
	if (!row || !event.dataTransfer || writingOrEditing() || !canDragCalendarRow(row, start, end)) {
		event.preventDefault();
		return;
	}
	const day = card.closest('.month-date').dataset.calendarDate;
	calendarDrag = { card, grid: card.closest('.month-grid'), row, day, start, end, target: null };
	event.dataTransfer.effectAllowed = 'move';
	event.dataTransfer.setData('application/x-iris-calendar', 'move');
	card.classList.add('calendar-dragging');
});
$('#database').addEventListener('dragover', (event) => {
	if (!calendarDrag) return;
	const target = calendarDropTarget(event);
	if (calendarDrag.target !== target) {
		calendarDrag.target?.classList.remove('calendar-drop-target');
		calendarDrag.target = null;
	}
	if (!target || target.dataset.calendarDate === calendarDrag.day) return;
	event.preventDefault();
	event.dataTransfer.dropEffect = 'move';
	target.classList.add('calendar-drop-target');
	calendarDrag.target = target;
});
$('#database').addEventListener('dragleave', (event) => {
	const target = calendarDrag?.target;
	if (target?.contains(event.target) && !target.contains(event.relatedTarget)) {
		target.classList.remove('calendar-drop-target');
		calendarDrag.target = null;
	}
});
$('#database').addEventListener('drop', async (event) => {
	const target = calendarDropTarget(event);
	if (!calendarDrag || !target) return;
	event.preventDefault();
	const { row, day, start, end } = calendarDrag;
	const date = target.dataset.calendarDate;
	clearCalendarDrag();
	const days = (Date.parse(date) - Date.parse(day)) / 86_400_000;
	if (!days) {
		flushDeferredRefresh();
		return;
	}
	const values = { [start.id]: shiftCalendarValue(row[start.id], days) };
	if (end && row[end.id]) values[end.id] = shiftCalendarValue(row[end.id], days);
	if (await writeValues(row, values, false))
		announce(
			'Rescheduled to ' + calendarDay.format(localDate(datePickerValue(values[start.id]).due)) + '.'
		);
});
document.addEventListener('dragend', () => {
	if (!calendarDrag) return;
	clearCalendarDrag();
	flushDeferredRefresh();
});
function gallery(data) {
	return (
		'<div class="gallery">' +
		data
			.map((row) =>
				action(
					'open-row',
					'Open ' + (row.name || 'Untitled'),
					'<strong>' +
						icon('file') +
						' ' +
						esc(row.name || 'Untitled') +
						'</strong>' +
						'<span class="gallery-details">' +
						(row.status ? badge('status', row.status) : '') +
						(Array.isArray(row.area) ? row.area : []).map((tag) => badge('area', tag)).join('') +
						'</span>',
					'gallery-card',
					'data-row="' + esc(row.id) + '"',
					''
				)
			)
			.join('') +
		'</div>'
	);
}
function layoutGallery(gallery) {
	const width = gallery.clientWidth;
	if (!width || gallery.dataset.layoutWidth === String(width)) return;
	gallery.dataset.layoutWidth = width;
	const style = getComputedStyle(gallery);
	const gap = parseFloat(style.getPropertyValue('--gallery-gap'));
	const minimum = parseFloat(style.getPropertyValue('--gallery-min-width'));
	const paddingTop = parseFloat(style.paddingTop),
		paddingBottom = parseFloat(style.paddingBottom);
	const count = Math.max(1, Math.floor((width + gap) / (minimum + gap)));
	const cardWidth = (width - gap * (count - 1)) / count;
	const bottoms = Array(count).fill(paddingTop);
	const cards = [...gallery.children];
	gallery.style.setProperty('--gallery-card-width', cardWidth + 'px');
	const heights = cards.map((card) => card.getBoundingClientRect().height);
	cards.forEach((card, index) => {
		const column = index % count;
		card.style.left = column * (cardWidth + gap) + 'px';
		card.style.top = bottoms[column] + 'px';
		bottoms[column] += heights[index] + gap;
	});
	gallery.style.height =
		(cards.length ? Math.max(...bottoms) - gap + paddingBottom : paddingTop + paddingBottom) + 'px';
}
const galleryObserver = new ResizeObserver(([entry]) => {
	if (entry) layoutGallery(entry.target);
});
function clearSelection() {
	selectedRows.clear();
	selectionAnchor = null;
}
function deselectRows() {
	clearSelection();
	for (const checkbox of $('#database').querySelectorAll('[data-select-row]:checked'))
		checkbox.checked = false;
	updateBulk();
}
function selectedVisibleRows() {
	return visibleRows().filter((row) => selectedRows.has(row.id));
}
function positionBulkBar() {
	const bar = $('#bulkbar');
	if (!bar.classList.contains('floating') || bar.hidden) return;
	const toolbar = $('#toolbar').getBoundingClientRect();
	const ceiling = $('#top').getBoundingClientRect().bottom + 6;
	const first = [...$('#database').querySelectorAll('[data-select-row]:checked')]
		.map((input) => input.closest('tr').getBoundingClientRect())
		.find((rect) => rect.bottom > ceiling && rect.top < innerHeight);
	bar.style.visibility = first ? 'visible' : 'hidden';
	if (first) {
		bar.style.left = Math.max(8, Math.min(toolbar.left, innerWidth - bar.offsetWidth - 8)) + 'px';
		bar.style.top = Math.max(ceiling, first.top - bar.offsetHeight - 5) + 'px';
	}
}
function updateBulk() {
	const bar = $('#bulkbar');
	const ids = selectedVisibleRows();
	bar.hidden = ids.length === 0;
	bar.classList.toggle('floating', ids.length > 0);
	if (!ids.length) bar.style.visibility = '';
	bar.innerHTML = ids.length
		? '<span>' +
			ids.length +
			' selected</span>' +
			(canCreate()
				? action(
						'bulk-duplicate',
						'Duplicate',
						icon('duplicate'),
						'bulk-icon',
						'aria-keyshortcuts="Meta+D Control+D"'
					)
				: '') +
			glyph('bulk-copy', 'Copy row IDs', 'clipboard-text', 'bulk-icon') +
			(writable ? glyph('bulk-trash', 'Move to trash', 'trash', 'bulk-icon') : '') +
			glyph('clear-selection', 'Clear selection', 'close', 'bulk-icon')
		: '';
	const all = $('#database [data-select-all]');
	const total = $('#database').querySelectorAll('[data-select-row]').length;
	if (all) {
		all.checked = ids.length === total && total > 0;
		all.indeterminate = ids.length > 0 && ids.length < total;
	}
	positionBulkBar();
}
function gridColumns(includeHidden = false) {
	const view = currentView();
	const visible = (col) => !hiddenColumns.has(col.id) && (!col.secondary || view?.showSecondary);
	const result = columns.filter((col) => includeHidden || visible(col));
	if (!writable || view?.type !== 'table') return result;
	const actions = view.actionColumns ?? [];
	for (const col of actions) result.splice(col.index, 0, col);
	const order = view.layout?.order ?? [];
	if (actions.some(({ id }) => order.includes(id))) {
		const rank = new Map(order.map((id, index) => [id, index]));
		result.sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
	}
	return result;
}
function moveGridColumn(id, target, after) {
	const view = currentView();
	const order = gridColumns(true).map((col) => col.id);
	move(order, id, target, after);
	const rank = new Map(order.map((id, index) => [id, index]));
	columns.sort((a, b) => rank.get(a.id) - rank.get(b.id));
	view.layout = { ...view.layout, order };
	rememberWorkspaceChange();
}
/** The column that stays in view while the table scrolls sideways: the title, else the first. */
function pinnedColumn(cols = gridColumns()) {
	return activeGroupColumn() ?? cols.find((col) => col.id === 'name') ?? cols[0];
}
function gridWidth() {
	return (
		70 + (activeGroupColumn()?.width ?? 0) + gridColumns().reduce((sum, col) => sum + col.width, 0)
	);
}
// Scroll events run before paint. IntersectionObserver delivery can be a frame
// too late when the thumb jumps past the buffered rows.
let fillVisibleRows;
function prepareTableViewport(main, body, data, renderCells) {
	const records = Array.from(body.rows).slice(0, data.length);
	const mounted = new Set();
	records.forEach((row, i) => {
		if (row.cells.length > 1) mounted.add(i);
	});
	return () => {
		const viewport = main.getBoundingClientRect();
		// Locate the first visible row even if an editor has expanded a cell.
		let low = 0;
		let high = records.length;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (records[mid].getBoundingClientRect().bottom <= viewport.top) low = mid + 1;
			else high = mid;
		}
		// Unwrapped rows are at least 36px. Buffer a screen in each direction.
		const screenRows = Math.ceil(viewport.height / 36) + 1;
		const start = Math.max(0, low - screenRows);
		const end = Math.min(records.length, low + 2 * screenRows);
		// Keep the checkbox and row geometry, including during rapid reversals.
		for (const i of mounted) {
			if (i >= start && i < end) continue;
			const row = records[i];
			if (
				row.contains(document.activeElement) ||
				row.contains(inlineEdit) ||
				row.contains(menuAnchor)
			)
				continue;
			row.replaceChildren(row.firstElementChild);
			mounted.delete(i);
		}
		for (let i = start; i < end; i++) {
			if (mounted.has(i)) continue;
			records[i].insertAdjacentHTML('beforeend', renderCells(data[i]));
			mounted.add(i);
		}
	};
}
$('#iris-workspace-main').addEventListener('scroll', () => fillVisibleRows?.(), { passive: true });
window.addEventListener('resize', () => fillVisibleRows?.());
new ResizeObserver(([{ target }]) =>
	target.style.setProperty('--pane-width', target.clientWidth + 'px')
).observe($('#iris-workspace-main'));

function database({ append = false } = {}) {
	if (inlineEdit || finishInlineRecord) return;
	hideColumnDescription();
	galleryObserver.disconnect();
	fillVisibleRows = undefined;
	tableContinuationObserver.disconnect();
	groupContinuationObserver.disconnect();
	deferredTableContinuation = false;
	if (currentView()) currentView().layout = layoutForCurrentView();
	const db = $('#database');
	db.style.setProperty('--table-width', gridWidth() + 'px');
	// The workspace scrolls a table both ways, so its header and pinned column can stick to it.
	// Other layouts scroll sideways inside the grid.
	const main = $('#iris-workspace-main');
	const top = main.scrollTop,
		left = main.scrollLeft;
	const focusedAction = db.querySelector('[data-row-action]:focus')?.dataset;
	const focusedGroup = db.querySelector('[data-group-path]:focus')?.dataset.groupPath;
	const horizontal = db.scrollLeft,
		vertical = db.scrollTop;
	if (!activeTableId) {
		db.replaceChildren();
		updateBulk();
		return;
	}
	const data = visibleRows();
	const type = currentView()?.type ?? 'table';
	if (downloading && !data.length && type !== 'table')
		db.innerHTML = workspaceSkeleton('Loading rows', 6, 5);
	else if (type === 'calendar') db.innerHTML = calendar(data);
	else if (type === 'chart') chartView(db, data);
	else if (type === 'gallery') {
		db.innerHTML = gallery(data);
		const panel = db.firstElementChild;
		layoutGallery(panel);
		galleryObserver.observe(panel);
	} else if (type === 'board') {
		const field = currentView()?.groupBy ?? (options.status ? 'status' : null);
		const values = field
			? [
					...new Set([
						...(options[field] ?? []).map(([value]) => value),
						...data.map((row) => row[field] ?? '')
					])
				]
			: [''];
		db.innerHTML =
			'<div class="board">' +
			values
				.map((value) => {
					const cards = field ? data.filter((row) => (row[field] ?? '') === value) : data;
					return (
						'<section class="lane" data-lane="' +
						esc(value) +
						'"><h3>' +
						badge(field, value || 'No value') +
						' <span class="muted">' +
						cards.length +
						'</span></h3>' +
						cards
							.map((row) =>
								action(
									'open-row',
									'',
									'<span class="board-card-title">' + esc(row.name || 'Untitled') + '</span>',
									'card',
									'data-row="' + esc(row.id) + '"'
								)
							)
							.join('') +
						(canCreate()
							? action(
									'new',
									'',
									icon('plus') + ' New row',
									'footer-new',
									field
										? 'data-group-field="' + esc(field) + '" data-group-value="' + esc(value) + '"'
										: ''
								)
							: '') +
						'</section>'
					);
				})
				.join('') +
			'</div>';
	} else {
		const cols = gridColumns();
		if (groupTree) cols.unshift(groupColumn);
		const pinned = pinnedColumn(cols);
		const items = groupTree ? groupedItems() : data.map((row) => ({ kind: 'row', row }));
		db.style.setProperty('--pinned-width', (pinned?.width ?? 0) + 'px');
		const columnClass = (col, ...names) =>
			` class="${[col === pinned && 'pinned-column', ...names].filter(Boolean).join(' ')}"`;
		// Keep row identity, height and checkboxes for the full page. Wrapped rows
		// need their content immediately to establish their natural height.
		const defer = items.length > 100 && !cols.some((col) => wrappedColumns.has(col.id));
		const start = defer ? Math.max(0, Math.floor(top / 36) - 20) : 0;
		const end = defer ? Math.ceil((top + main.clientHeight) / 36) + 16 : items.length;
		const renderCells = (item) =>
			item.kind === 'row' ? rowCells(item) : groupRowCells(item, cols);
		const rowCells = (item) =>
			cols
				.map((col) => {
					if (col === groupColumn) return groupColumnCell(item);
					const { row } = item;
					return (
						'<td data-col="' +
						esc(col.id) +
						'"' +
						columnClass(
							col,
							wrappedColumns.has(col.id)
								? 'wrapped-column'
								: ['text', 'markdown', 'derived', 'url', 'email', 'phone', 'json'].includes(
										col.type
									) &&
										!options[col.id]?.length &&
										'fill-text'
						) +
						'>' +
						(col.id === 'name'
							? titleCell(cell(col, row), {
									name: row.name,
									action: 'open-row',
									idAttribute: 'data-row',
									id: row.id
								})
							: cell(col, row)) +
						'</td>'
					);
				})
				.join('') + '<td></td>';
		const header =
			'<table aria-label="' +
			esc(title) +
			'" style="width:' +
			gridWidth() +
			'px"><colgroup><col style="width:36px">' +
			cols
				.map((col) => '<col data-col="' + esc(col.id) + '" style="width:' + esc(col.width) + 'px">')
				.join('') +
			'<col style="width:34px"></colgroup><thead><tr><th scope="col" class="selection-cell"><input data-select-all type="checkbox" aria-label="Select visible rows"><span class="selection-mark" aria-hidden="true"></span></th>' +
			cols
				.map((col) =>
					col === groupColumn
						? groupColumnHeading()
						: '<th scope="col" data-col="' +
							esc(col.id) +
							'"' +
							columnClass(col, wrappedColumns.has(col.id) && 'wrapped-column') +
							'>' +
							(col.actionId
								? '<span class="head-cell">' +
									propIcon(col) +
									'<span class="column-label">' +
									esc(col.label) +
									'</span></span>'
								: action(
										'column',
										col.label + ' column',
										propIcon(col) +
											'<span class="column-label">' +
											esc(col.label) +
											'</span>' +
											columnInfoMarkup(col) +
											columnMark(col),
										'head-cell',
										'data-field="' +
											esc(col.id) +
											'" aria-haspopup="dialog" aria-controls="menu" aria-expanded="' +
											($('#menu').dataset.column === col.id) +
											'"'
									)) +
							'<span class="resize" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize ' +
							esc(col.label) +
							' column" title="Drag to resize. Double-click to fit." data-resize="' +
							esc(col.id) +
							'"></span>' +
							'</th>'
				)
				.join('') +
			'<th>' +
			action(
				'add-property',
				'Add column',
				icon('plus'),
				'tool',
				'aria-haspopup="dialog" aria-controls="add-property-dialog"' +
					(writable && backend?.addProperty ? '' : ' aria-disabled="true"'),
				writable ? 'Add column' : 'This table is read-only'
			) +
			'</th></tr></thead><tbody>';
		// Only extend a stable prefix. Sorting or promoting a retained record
		// can put new rows between existing ones and needs a fresh layout.
		const existing = append && db.querySelector('tbody');
		const extend =
			existing &&
			Array.from(existing.rows).every((tr, i) => tr.dataset.record === items[i]?.row?.id);
		const offset = extend ? existing.rows.length : 0;
		const markup =
			items
				.slice(offset)
				.map((item, index) => {
					const { row } = item;
					return (
						(row
							? '<tr data-record="' +
								esc(row.id) +
								'"><td class="selection-cell">' +
								'<input type="checkbox" data-select-row="' +
								esc(row.id) +
								'" aria-label="Select ' +
								esc(row.name || 'Untitled') +
								'" ' +
								(selectedRows.has(row.id) ? 'checked' : '') +
								'><span class="selection-mark" aria-hidden="true"></span></td>'
							: groupRowOpening(item)) +
						(index + offset >= start && index + offset < end ? renderCells(item) : '') +
						'</tr>'
					);
				})
				.join('') +
			(downloading && !moreRows
				? ghostRows(6, cols.length)
				: !items.length && !moreRows
					? '<tr><td class="selection-cell"></td><td colspan="' +
						(cols.length + 1) +
						'" class="empty">' +
						'No matching rows' +
						'</td></tr>'
					: '') +
			(!moreRows && canCreate()
				? '<tr><td class="selection-cell"></td><td colspan="' +
					(cols.length + 1) +
					'">' +
					action('new', '', icon('plus') + ' New row', 'footer-new') +
					'</td></tr>'
				: '');
		const tail = moreRows
			? '<div class="table-continuation" aria-hidden="true"></div>'
			: downloading
				? '<div class="sr-only" role="status">Loading rows</div>'
				: '<div class="count">Count ' +
					(groupTree?.rowCount ?? data.length) +
					(hubWindow?.more && !hubWindow.unreachable
						? ' ' + action('hub-more', '', 'More from hub', 'chip')
						: '') +
					'</div>';

		if (extend) {
			existing.insertAdjacentHTML('beforeend', markup);
			db.querySelector('.table-continuation')?.remove();
			db.insertAdjacentHTML('beforeend', tail);
		} else {
			db.innerHTML = header + markup + '</tbody></table>' + tail;
		}
		if (defer) {
			fillVisibleRows = prepareTableViewport(main, db.querySelector('tbody'), items, renderCells);
		}
		const continuation = db.querySelector('.table-continuation');
		if (continuation) tableContinuationObserver.observe(continuation);
		for (const more of db.querySelectorAll('.group-more')) groupContinuationObserver.observe(more);
	}
	if (type !== 'table' && type !== 'chart' && moreRows)
		db.insertAdjacentHTML(
			'beforeend',
			'<div class="count">' + action('load-more', '', 'Load more', 'chip') + '</div>'
		);
	db.scrollLeft = horizontal;
	db.scrollTop = vertical;
	updateBulk();
	main.scrollTo(left, top);
	if (top) fillVisibleRows?.();
	if (focusedGroup)
		db.querySelector('[data-group-path="' + CSS.escape(focusedGroup) + '"]')?.focus({
			preventScroll: true
		});
	if (focusedAction) {
		const row = CSS.escape(focusedAction.row);
		const actionId = CSS.escape(focusedAction.rowAction);
		db.querySelector(`[data-row="${row}"][data-row-action="${actionId}"]`)?.focus({
			preventScroll: true
		});
	}
}
function layoutControls(surface, mode) {
	return recordLayouts
		.map(([id, label, iconName]) =>
			action(
				'set-layout',
				label,
				icon(iconName),
				'layout-toggle',
				'data-layout-surface="' +
					surface +
					'" data-layout-mode="' +
					id +
					'" aria-pressed="' +
					(mode === id) +
					'"'
			)
		)
		.join('');
}
function applyRecordMode() {
	const node = $('#peek');
	const modal = peekId !== null && recordMode !== 'side';
	$('#record-backdrop').hidden = peekId === null || recordMode !== 'center';
	node.classList.toggle('centered', recordMode === 'center');
	node.classList.toggle('side-peek', recordMode === 'side');
	node.classList.toggle('full-window', recordMode === 'full');
	node.setAttribute('aria-modal', String(modal));
	$('#iris-workspace-main').inert = modal;
	$('#sidebar').inert = modal || !sidebarIsOpen();
	node
		.querySelectorAll('[data-layout-mode]')
		.forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.layoutMode === recordMode)));
}
let peekTools;
function peek(shouldFocus = false) {
	const node = $('#peek');
	const row = peekRecord();
	const top = node.querySelector('.peek-top'),
		paper = node.querySelector('.paper');
	node.hidden = !row;
	applyRecordMode();
	if (!row) {
		top.replaceChildren();
		paper.replaceChildren();
		delete node.dataset.row;
		return;
	}
	const same = node.dataset.row === String(row.id);
	node.dataset.row = row.id;
	const tools =
		glyph('close-peek', 'Close row', 'close', '') +
		(linkedPage
			? action(
					'open-table',
					'Open the ' + linkedPage.title + ' table',
					icon('table') + '<span>' + esc(linkedPage.title) + '</span>' + icon('open'),
					'peek-table',
					'data-table="' + esc(linkedPage.table) + '"'
				)
			: '') +
		'<div class="panel-tools"><span class="panel-layouts" role="group" aria-label="Record layout">' +
		layoutControls('record', recordMode) +
		'</span>' +
		action(
			'peek-menu',
			'Row actions',
			icon('more'),
			'',
			'aria-haspopup="dialog" aria-controls="menu" aria-expanded="false"'
		) +
		'</div>';
	// Replacing a button between pointer down and up would drop the click.
	if (tools !== peekTools || !top.childElementCount) top.innerHTML = peekTools = tools;
	const editable =
		pageWritable(true) && !pageColumns(true).find((col) => col.id === 'name')?.readOnly;
	const title = esc(row.name ?? '');
	const recordHidden = linkedPage ? null : currentView()?.layout?.recordHidden;
	paper.innerHTML =
		'<div class="record-heading" data-title="' +
		title +
		'"><textarea class="record-title" rows="1" aria-label="Row title" aria-required="true" aria-describedby="record-error" placeholder="Untitled" data-row="' +
		esc(row.id) +
		'"' +
		(editable ? '' : ' readonly') +
		'>\n' +
		title +
		'</textarea></div>' +
		'<p id="record-error" class="catalog-error" role="alert" hidden></p>' +
		'<div class="properties">' +
		pageColumns(true)
			.filter((col) => col.id !== 'name' && !recordHidden?.includes(col.id))
			.map(
				(col) =>
					'<span class="record-property-label" data-sync-field="' +
					esc(col.source || col.id) +
					'">' +
					propIcon(col) +
					'<span>' +
					esc(col.label) +
					'</span></span>' +
					cell(col, row, true)
			)
			.join('') +
		'</div>' +
		(row === newRecord ? action('save-record', '', 'Create row', 'new-button save-record') : '');
	if (row !== newRecord && backend.linkGroups) void showLinkGroups(pageTable(true), row.id, paper);
	if (row !== newRecord && backend.recordSyncIssues)
		void showRecordSyncIssues(pageTable(true), row.id, paper.querySelector('.properties'));
	if (pageTable(true) === 'catalog_columns' && !String(row.description ?? '').trim())
		void offerColumnDescriptionRepair(row.id, paper.querySelector('#record-error'));
	if (!same) $('#record-scroll').scrollTop = 0;
	if (shouldFocus) node.querySelector('.record-title').focus();
}
// Link tables pointing at this page, as rows below its properties; the last
// render is reused while the fresh read is in flight so edits do not flicker.
let linkGroupsShown = { key: '', html: '' };
async function showLinkGroups(table, id, paper) {
	const key = JSON.stringify([table, id]);
	const host = document.createElement('div');
	host.className = 'properties link-groups';
	host.innerHTML = linkGroupsShown.key === key ? linkGroupsShown.html : '';
	paper.querySelector('.properties').after(host);
	const groups = await backend.linkGroups(table, id).catch(() => []);
	const html = groups
		.filter((group) => group.rows.length)
		.map(
			(group) =>
				'<span class="record-property-label">' +
				icon('link') +
				'<span>' +
				esc(group.title) +
				'</span></span><div class="link-group">' +
				group.rows
					.map(
						(link) =>
							'<div class="link-entry">' +
							(link.farTitle == null
								? '<span class="file-property unavailable">' +
									icon('file') +
									'<span class="cell-text">Unavailable</span></span>'
								: action(
										'open-reference',
										'Open ' + link.farTitle,
										icon('file') + '<span class="cell-text">' + esc(link.farTitle) + '</span>',
										'file-property',
										'data-table="' + esc(group.farTable) + '" data-value="' + esc(link.far) + '"'
									)) +
							'<span class="link-fields">' +
							link.fields
								.filter((field) => field.value !== '')
								.map((field) => esc(field.label) + ' <strong>' + esc(field.value) + '</strong>')
								.join(' · ') +
							'</span>' +
							action(
								'open-reference',
								'Edit this ' + group.title + ' link',
								icon('pencil'),
								'file-add',
								'data-table="' + esc(group.table) + '" data-value="' + esc(link.id) + '"'
							) +
							'</div>'
					)
					.join('') +
				'</div>'
		)
		.join('');
	linkGroupsShown = { key, html };
	if (host.isConnected) host.innerHTML = html;
}
async function showRecordSyncIssues(table, id, properties) {
	const issues = await backend.recordSyncIssues(table, id).catch(() => []);
	if (!properties.isConnected) return;
	for (const { col, message } of issues) {
		const label = properties.querySelector('[data-sync-field="' + CSS.escape(col) + '"]');
		if (!label?.nextElementSibling) continue;
		const control = label.nextElementSibling;
		const group = document.createElement('div');
		const note = document.createElement('small');
		note.className = 'record-sync-issue';
		note.id = 'record-sync-issue-' + col;
		note.textContent = message;
		const editor = control.querySelector('[data-action="cell"]') ?? control;
		editor.setAttribute('aria-describedby', note.id);
		control.replaceWith(group);
		group.append(control, note);
	}
}
async function offerColumnDescriptionRepair(id, anchor) {
	if (!backend.columnDescriptionRepair) return;
	const repair = await backend.columnDescriptionRepair(id).catch(() => null);
	if (!repair || !anchor.isConnected || pageTable(true) !== 'catalog_columns' || peekId !== id)
		return;
	anchor.insertAdjacentHTML(
		'afterend',
		'<form id="column-description-repair"><label>Column description' +
			'<textarea name="description" required rows="2"></textarea></label>' +
			'<button type="submit" class="new-button">Retry change</button>' +
			'<p role="alert" class="catalog-error" hidden></p></form>'
	);
	const form = $('#column-description-repair');
	const input = form.elements.description;
	const submit = form.querySelector('button');
	const alert = form.querySelector('[role=alert]');
	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		if (submit.disabled) return;
		alert.hidden = true;
		submit.disabled = input.readOnly = true;
		pendingWrites++;
		let table;
		try {
			table = await backend.repairColumnDescription(id, repair.revision, input.value);
		} catch (error) {
			alert.textContent =
				error?.violations?.map((violation) => violation.message).join(' ') ||
				error?.message ||
				String(error);
			alert.hidden = false;
		} finally {
			pendingWrites--;
			submit.disabled = input.readOnly = false;
		}
		if (!table || !form.isConnected) return;
		closePeek(false);
		deferredRefresh = false;
		if (await openLocalTable(table))
			announce('Column description saved. Sync will retry the edit.');
	});
}
function refresh() {
	sidebar();
	renderTop();
	heading();
	toolbar();
	database();
}
function openRow(id, focus = true, linked = null) {
	const row = linked?.row ?? findRecord(id);
	if (!row) return;
	if (row !== newRecord) {
		newRecord = null;
		if (!linked) rememberSearchTarget('record', id);
	}
	const panel = $('#peek');
	const opening = panel.hidden || peekId === null;
	if (recordTitleDraft && peekId !== id) {
		showWriteError('Finish or close your edit before opening another row.', true);
		return;
	}
	panel.getAnimations().forEach((animation) => animation.cancel());
	panel.inert = false;
	linkedPage = linked;
	peekId = id;
	recordMode = recordOpeningMode;
	peek(focus);
	if (opening)
		animateSurface(
			panel,
			[
				{ transform: 'translateY(8px) scale(.987)', opacity: 0.4 },
				{ transform: 'none', opacity: 1 }
			],
			165
		);
	recordNavigation();
}
function closePeek(track = true) {
	const old = peekId;
	const wasNew = newRecord?.id === old;
	if (pendingWrites && old !== null) return;
	if (wasNew) newRecord = null;
	recordTitleDraft = null;
	const linked = linkedPage;
	linkedPage = null;
	peekId = null;
	peek();
	const opener =
		old &&
		$(
			linked
				? '#database [data-action="open-reference"][data-value="' + CSS.escape(old) + '"]'
				: '#database [data-action="open-row"][data-row="' + CSS.escape(old) + '"]'
		);
	if (linked && opener) opener.focus({ preventScroll: true });
	else if (opener?.getClientRects().length) opener.focus({ preventScroll: true });
	else if (opener) opener.previousElementSibling?.focus({ preventScroll: true });
	else if (wasNew || old !== null)
		$('#toolbar [data-action=new-page]')?.focus({ preventScroll: true });
	if (track) recordNavigation();
	queueMicrotask(flushDeferredRefresh);
}
function openNewRecord() {
	if (!canCreate() || pendingWrites || inlineEdit || finishInlineRecord || recordTitleDraft) return;
	if (newRecord) {
		$('#peek .record-title').focus();
		return;
	}
	newRecord = { id: crypto.randomUUID(), name: '', ...newPageValues(true) };
	openRow(newRecord.id);
}
async function saveNewRecord() {
	if (!newRecord || pendingWrites) return;
	const row = newRecord;
	const input = $('#peek .record-title');
	row.name = input.value.trim();
	if (!row.name) {
		showWriteError('Enter a row title.', true);
		input.focus();
		return;
	}
	input.disabled = true;
	const button = $('#peek [data-action=save-record]');
	button.disabled = true;
	try {
		const { id, ...fields } = row;
		// Let Soma evaluate inherited defaults at commit, including tag exceptions.
		const created = await persistRow(pageCreationPatch(fields), true);
		if (!created) return;
		newRecord = null;
		if (peekId === id) peekId = created.id;
		rows.unshift(created);
		rememberSearchTarget('record', created.id);
		peek();
		database();
		announceNewRecord(created, $('#peek .record-title'));
		recordNavigation();
	} finally {
		input.disabled = false;
		button.disabled = false;
		flushDeferredRefresh();
	}
}
let cellNoticeTimer;
function hideCellNotice() {
	clearTimeout(cellNoticeTimer);
	$('#cell-notice').hidden = true;
}
function showCellNotice(anchor, message, untilEdit = false, tone = 'info') {
	const notice = $('#cell-notice');
	const content = $('#cell-notice-message');
	notice.dataset.tone = tone;
	notice.querySelector('[data-workspace-icon]').innerHTML = icon(
		tone === 'error' ? 'close' : 'info'
	);
	if (content.textContent !== message) content.textContent = message;
	notice.hidden = false;
	const rect = anchor.getBoundingClientRect();
	const height = notice.offsetHeight;
	notice.style.left = Math.max(8, Math.min(rect.left, innerWidth - notice.offsetWidth - 8)) + 'px';
	notice.style.top =
		Math.max(8, rect.bottom + height + 14 < innerHeight ? rect.bottom + 7 : rect.top - height - 7) +
		'px';
	clearTimeout(cellNoticeTimer);
	if (!untilEdit) cellNoticeTimer = setTimeout(hideCellNotice, 3600);
}
function announceNewRecord(row, anchor) {
	if (!visibleRows().includes(row) && anchor) {
		showCellNotice(anchor, 'Row saved. Find it with workspace search.');
	} else announce('Row created');
}
function dismissScrolledPopups() {
	hideColumnDescription();
	if (menuAnchor && !$('#menu').hidden) {
		const rect = menuAnchor.getBoundingClientRect();
		const viewport = menuAnchor
			.closest('#iris-workspace-main,#record-scroll')
			?.getBoundingClientRect();
		const left = Math.max(0, viewport?.left ?? 0),
			right = Math.min(innerWidth, viewport?.right ?? innerWidth);
		const top = Math.max(0, viewport?.top ?? 0),
			bottom = Math.min(innerHeight, viewport?.bottom ?? innerHeight);
		if (
			!menuAnchor.isConnected ||
			rect.bottom <= top ||
			rect.top >= bottom ||
			rect.right <= left ||
			rect.left >= right
		)
			closeMenu();
		else positionMenu(menuAnchor);
	}
	if (!$('#cell-notice').hidden) hideCellNotice();
}
let menuAnchor = null;
function closeAnchoredMenu(anchor) {
	if (menuAnchor !== anchor || $('#menu').hidden) return false;
	closeMenu();
	return true;
}
// A redraw replaces the cell an open picker hangs from; follow it to the new cell.
function reanchorMenu() {
	if (!menuAnchor || menuAnchor.isConnected || $('#menu').hidden || !menuAnchor.dataset.field)
		return;
	const next = propertyAnchor(
		{ id: menuAnchor.dataset.row ?? '' },
		menuAnchor.dataset.field,
		menuAnchor.hasAttribute('data-peek')
	);
	if (next) positionMenu(next);
}
function closeMenu() {
	if (
		[
			'page-defaults',
			'more-views',
			'chart-options',
			'group',
			'pick-month',
			'pick-year',
			'linked-tables'
		].includes(menuAnchor?.dataset.action)
	)
		menuAnchor.setAttribute('aria-expanded', 'false');
	menuAnchor = null;
	const menu = $('#menu');
	menu.removeAttribute('aria-label');
	menu.getAnimations().forEach((animation) => animation.cancel());
	if (menu.dataset.settings === 'true')
		$('#toolbar [data-action=settings]')?.setAttribute('aria-expanded', 'false');
	delete menu.dataset.settings;
	if (menu.dataset.column)
		columnButton(menu.dataset.column)?.setAttribute('aria-expanded', 'false');
	delete menu.dataset.column;
	if (menu.dataset.recordMenu)
		$('#peek [data-action=peek-menu]')?.setAttribute('aria-expanded', 'false');
	delete menu.dataset.recordMenu;
	menu.hidden = true;
	queueMicrotask(flushDeferredRefresh);
}
const item = (actionName, label, symbol, extra = '', cls = '') =>
	action(actionName, '', (symbol ? icon(symbol) : '') + label, 'option ' + cls, extra);
function showMenu(anchor, html, focusSelector) {
	hideColumnDescription();
	closeMenu();
	const menu = $('#menu');
	menu.innerHTML = html;
	menu.hidden = false;
	positionMenu(anchor);
	animateSurface(
		menu,
		[
			{ opacity: 0, transform: 'translateY(-3px) scale(.99)' },
			{ opacity: 1, transform: 'none' }
		],
		110
	);
	if (focusSelector) menu.querySelector(focusSelector)?.focus();
}
function showWriteError(message, fromPeek = false) {
	const alert = $(fromPeek ? '#record-error' : '#workspace-error');
	if (alert) {
		alert.textContent = message;
		alert.hidden = false;
	}
}
function clearWriteError(fromPeek = false) {
	const alert = $(fromPeek ? '#record-error' : '#workspace-error');
	if (alert) alert.hidden = true;
}
async function persistRow(patch, fromPeek = false) {
	pendingWrites++;
	clearWriteError(fromPeek);
	try {
		return (await backend.write(pageTable(fromPeek), patch)) ?? true;
	} catch (error) {
		const detail = error?.violations
			?.map((item) => item.message)
			.filter(Boolean)
			.join(' ');
		showWriteError(detail || 'Could not save. ' + (error?.message ?? error), fromPeek);
		return false;
	} finally {
		pendingWrites--;
	}
}
async function undoSavedWorkspaceChange() {
	if (!activeTableId || pendingWrites || !backend.undoSavedChange) return;
	const fromPeek = peekId !== null;
	if (
		inlineEdit ||
		finishInlineRecord ||
		recordTitleDraft ||
		newRecord ||
		$('#column-description-repair')
	) {
		showWriteError('Finish or cancel your current edit before undoing a saved change.', fromPeek);
		return;
	}
	closeMenu();
	clearWriteError(fromPeek);
	pendingWrites++;
	let undone;
	try {
		undone = await backend.undoSavedChange();
	} catch (error) {
		const detail = error?.violations?.map((violation) => violation.message).join(' ');
		showWriteError(
			detail || 'Could not undo the saved change. ' + (error?.message ?? error),
			fromPeek
		);
	} finally {
		pendingWrites--;
	}
	if (!undone) {
		if ($(fromPeek ? '#record-error' : '#workspace-error')?.hidden)
			announce('No saved change to undo.');
		flushDeferredRefresh();
		return;
	}
	const table = activeTableId;
	const view = currentView()?.id ?? current;
	if (undone.table === table && undone.rowId === peekId) {
		if (undone.kind === 'create') closePeek(false);
		else if (remoteRecord?.id === peekId)
			remoteRecord = await backend.loadRecord(table, undone.rowId).catch(() => null);
	}
	deferredRefresh = false;
	await openLocalTable(table, view, { refresh: true, track: false });
	recordNavigation(true);
	announce('Undid the last saved change.');
}

function showGridActionResult(button, bounds, message, tone) {
	if (button?.isConnected) {
		const color = tone === 'success' ? 'var(--action-press)' : 'var(--grid-action-error)';
		animateSurface(button, [{ backgroundColor: color }, {}], tone === 'success' ? 180 : 360);
	}
	if (tone === 'success') {
		announce(message);
		return;
	}
	showCellNotice(
		button?.isConnected ? button : { getBoundingClientRect: () => bounds },
		message,
		false,
		tone
	);
}

async function copyGridRowId(button, row) {
	if (!row || button.disabled) return;
	const bounds = button.getBoundingClientRect();
	button.setAttribute('aria-busy', 'true');
	button.disabled = true;
	hideCellNotice();
	try {
		await navigator.clipboard.writeText(row.id);
		showGridActionResult(button, bounds, 'Row ID copied', 'success');
	} catch {
		showGridActionResult(button, bounds, 'Could not copy the row ID.', 'error');
	} finally {
		button.disabled = false;
		button.removeAttribute('aria-busy');
	}
}

async function runGridAction(button, row) {
	const view = currentView();
	if (
		!writable ||
		pendingWrites ||
		loadingTable ||
		inlineEdit ||
		finishInlineRecord ||
		!row ||
		!view?.id ||
		!view.revision
	)
		return;
	const table = activeTableId;
	const actionId = button.dataset.rowAction;
	const label = button.getAttribute('aria-label');
	const restoreFocus = button.matches(':focus');
	const selector = '#database [data-row-action="' + CSS.escape(actionId) + '"]';
	// Offscreen rows may not have mounted their action buttons yet.
	const index = button.closest('tr')?.sectionRowIndex ?? -1;
	const bounds = button.getBoundingClientRect();
	pendingWrites++;
	button.setAttribute('aria-busy', 'true');
	button.disabled = true;
	hideCellNotice();
	clearWriteError();
	try {
		const saved = await backend.runAction(table, view.id, view.revision, actionId, row.id);
		Object.assign(row, saved);
		database();
	} catch (error) {
		const message = 'Could not run this action. ' + (error?.message ?? error);
		showWriteError(message);
		showGridActionResult(button, bounds, message, 'error');
		if (restoreFocus) {
			button.disabled = false;
			button.focus({ preventScroll: true });
		}
		return;
	} finally {
		pendingWrites--;
		button.disabled = false;
		button.removeAttribute('aria-busy');
	}
	deferredRefresh = false;
	await openLocalTable(table, view.id, { refresh: true });
	if (activeTableId !== table || currentView()?.id !== view.id) return;
	const updatedButton = $(selector + '[data-row="' + CSS.escape(row.id) + '"]');
	if (restoreFocus && document.activeElement === document.body) {
		// A filtered-out row should leave keyboard navigation at the same place.
		const records = document.querySelectorAll('#database tr[data-record]');
		const nearby = records[Math.min(index, records.length - 1)]?.querySelector(selector);
		(updatedButton ?? nearby ?? $('#toolbar [aria-selected="true"]'))?.focus({
			preventScroll: true
		});
	}
	showGridActionResult(updatedButton, bounds, label + ' applied.', 'success');
}
function sameValue(left, right) {
	return (
		Object.is(left, right) ||
		(left != null && right != null && JSON.stringify(left) === JSON.stringify(right))
	);
}
async function writeValue(row, col, value, fromPeek = false) {
	if (!pageWritable(fromPeek) || !col || col.readOnly) return false;
	if (col.id === 'name' && !String(value ?? '').trim()) {
		showWriteError('Enter a row title.', fromPeek);
		return false;
	}
	return writeValues(row, { [col.id]: value }, fromPeek);
}
async function writeValues(row, values, fromPeek) {
	const changes = Object.fromEntries(
		Object.entries(values).filter(([id, value]) => !sameValue(row[id], value))
	);
	if (!Object.keys(changes).length) return true;
	if (row === newRecord) {
		const titleInput = $('#peek .record-title');
		if (titleInput) row.name = titleInput.value;
		Object.assign(row, changes);
		peek();
		return true;
	}
	if (!(await persistRow({ id: row.id, ...changes }, fromPeek))) {
		flushDeferredRefresh();
		return false;
	}
	Object.assign(row, changes);
	// The linked page's title can appear in the grid behind it.
	if (row === linkedPage?.row) {
		if (!inlineEdit && !recordTitleDraft) peek();
		database();
		reanchorMenu();
		flushDeferredRefresh();
		return true;
	}
	if (activeTableId && (rows.includes(row) || remoteRecord === row)) {
		if (fromPeek && peekId === row.id && !inlineEdit && !recordTitleDraft) peek();
		database();
		reanchorMenu();
	}
	flushDeferredRefresh();
	return true;
}
function editCell(button, row, col) {
	if (!button || col.readOnly || inlineEdit || pendingWrites) return;
	const fromPeek = button.hasAttribute('data-peek');
	if (isCalendarProperty(col)) {
		workspaceDatePicker(button, row, col);
		return;
	}
	if (['ref', 'multi_ref'].includes(col.type) && backend.referenceOptions) {
		referencePicker(button, row, col);
		return;
	}
	if (columnOptions(col)?.length) {
		optionPicker(button, row, col);
		return;
	}
	const multiline = fromPeek && col.type === 'markdown';
	const expanding =
		!fromPeek && ['text', 'markdown', 'url', 'email', 'phone', 'json'].includes(col.type);

	const input = document.createElement(multiline || expanding ? 'textarea' : 'input');
	input.className = multiline
		? 'cell-input markdown-input'
		: expanding
			? 'cell-input expanding-cell-input'
			: 'cell-input';
	if (expanding) input.rows = 1;
	if (!multiline && !expanding)
		input.type = ['int', 'number'].includes(col.type) ? 'number' : 'text';
	if (col.type === 'number') input.step = 'any';
	input.value =
		typeof row[col.id] === 'object' && row[col.id] !== null
			? JSON.stringify(row[col.id])
			: (row[col.id] ?? '');
	input.setAttribute('aria-label', col.label);
	const gridCell = expanding ? button.closest('td') : null;
	const previousCellHeight = gridCell?.style.height;
	const originalHeight = gridCell?.getBoundingClientRect().height ?? 0;
	if (gridCell) gridCell.style.height = originalHeight + 'px';
	button.replaceWith(input);
	function sizeEditor() {
		input.style.height = 'auto';
		const available = Math.max(34, innerHeight - input.getBoundingClientRect().top - 8);
		input.style.height =
			Math.max(originalHeight, Math.min(available, Math.max(input.scrollHeight, 34))) + 'px';
	}
	if (expanding) sizeEditor();
	input.focus({ preventScroll: true });
	if (input.type === 'text' || expanding) input.select();
	let finishing = false;
	let failed = false;
	inlineEdit = input;
	async function finish(cancel = false, focus = false) {
		if (finishing || !input.isConnected) return;
		const parsed = parsePropertyInput(input, col);
		if (!cancel) {
			if (parsed.error) {
				showCellNotice(input, parsed.error, true);
				input.setAttribute('aria-invalid', 'true');
				failed = true;
				return;
			}
			finishing = true;
			input.readOnly = true;
			const saved = await writeValue(row, col, parsed.value, fromPeek);
			input.readOnly = false;
			finishing = false;
			if (!saved) {
				const error = $(fromPeek ? '#record-error' : '#workspace-error');
				showCellNotice(input, error.textContent, true);
				clearWriteError(fromPeek);
				input.setAttribute('aria-invalid', 'true');
				failed = true;
				return;
			}
		}
		const wrapper = document.createElement('div');
		wrapper.innerHTML = cell(col, row, fromPeek);
		const replacement = wrapper.firstElementChild;
		const toggle = input.nextElementSibling;
		if (gridCell) gridCell.style.height = previousCellHeight;
		input.replaceWith(replacement);
		hideCellNotice();
		inlineEdit = null;
		if (toggle?.classList.contains('title-cell-open')) updateTitleOpen(toggle, row.name);
		if (focus) replacement.focus({ preventScroll: true });
		clearWriteError(fromPeek);
		if (fromPeek || (!cancel && query)) database();
		flushDeferredRefresh();
	}
	input.addEventListener('blur', () => {
		if (!failed) void finish();
	});
	input.addEventListener('input', () => {
		if (expanding) sizeEditor();
		if (failed) hideCellNotice();
		failed = false;
		input.removeAttribute('aria-invalid');
	});
	input.addEventListener('keydown', (event) => {
		if (
			event.isComposing ||
			(event.key !== 'Enter' && event.key !== 'Escape') ||
			(multiline && event.key === 'Enter' && !event.ctrlKey && !event.metaKey)
		)
			return;
		event.preventDefault();
		event.stopPropagation();
		void finish(event.key === 'Escape', true);
	});
}
function move(list, from, to, after) {
	const original = list.indexOf(from);
	const target = list.indexOf(to);
	if (original < 0 || target < 0 || original === target) return;
	list.splice(original, 1);
	list.splice(list.indexOf(to) + (after ? 1 : 0), 0, from);
}
function rememberWorkspaceChange() {
	if (!activeTableId || !currentView()) return;
	const view = currentView();
	view.layout = layoutForCurrentView();
	writePreference(viewPreference(activeTableId, view), view.layout, activeTableId);
}
async function duplicateRows(targets) {
	if (!canCreate() || !targets.length || writingOrEditing()) return;
	const table = activeTableId;
	const view = currentView()?.id ?? current;
	pendingWrites++;
	clearWriteError();
	let copied = 0;
	try {
		for (const row of targets) {
			await backend.duplicateRow(table, row.id);
			selectedRows.delete(row.id);
			copied++;
		}
	} catch (error) {
		const detail = error?.violations?.map((violation) => violation.message).join(' ');
		showWriteError(detail || 'Could not duplicate the row. ' + (error?.message ?? error));
	} finally {
		pendingWrites--;
	}
	if (copied) {
		deferredRefresh = false;
		await openLocalTable(table, view, { refresh: true, track: false });
		announce(copied === 1 ? 'Row duplicated' : copied + ' rows duplicated');
	}
	flushDeferredRefresh();
}
async function trashRows(targets) {
	const inPeek = targets[0] === linkedPage?.row;
	if (!pageWritable(inPeek) || !targets.length || pendingWrites) return;
	const table = pageTable(inPeek);
	pendingWrites++;
	clearWriteError();
	let removed = 0;
	try {
		for (const row of targets) {
			await backend.trash(table, row.id);
			if (!inPeek) {
				selectedRows.delete(row.id);
				rows = rows.filter((entry) => entry.id !== row.id);
			}
			if (peekId === row.id) {
				linkedPage = null;
				peekId = null;
				remoteRecord = null;
				recordTitleDraft = null;
				peek();
				recordNavigation();
			}
			removed++;
		}
	} catch (error) {
		showWriteError('Could not move to trash. ' + (error?.message ?? error), peekId !== null);
	} finally {
		pendingWrites--;
		if (removed) {
			database();
			announce(removed === 1 ? 'Moved to trash' : removed + ' rows moved to trash');
		}
		flushDeferredRefresh();
	}
}
function toggleSearch(open) {
	if (!open && query) return;
	searchOpen = open;
	const input = $('#query');
	const trigger = $('#toolbar [data-action="search"]');
	input.closest('.table-search').classList.toggle('open-search', open);
	trigger.setAttribute('aria-expanded', String(open));
	input.inert = !open;
	trigger.inert = open;
	trigger.classList.toggle('on', Boolean(query));
	if (open) input.focus({ preventScroll: true });
}
function closeFindBar() {
	toggleSearch(false);
	$('#toolbar [data-action=search]').focus({ preventScroll: true });
}
$('#iris-workspace-main').addEventListener('scroll', positionBulkBar, { passive: true });
$('#database').addEventListener('scroll', positionBulkBar, { passive: true });
window.addEventListener('resize', positionBulkBar);
for (const selector of ['#database', '#iris-workspace-main', '#record-scroll']) {
	$(selector).addEventListener('scroll', dismissScrolledPopups, { passive: true });
}
// Notion-style sections: a divider before each non-empty group.
const menuGroups = (...groups) =>
	groups
		.filter(Boolean)
		.map((group) => '<div class="divider"></div>' + group)
		.join('');
function menuFor(kind, button) {
	const row = kind === 'peek-menu' ? peekRecord() : findRecord(button.dataset.row ?? peekId);
	const col = columns.find((item) => item.id === button.dataset.field);
	const rowId = row ? 'data-row="' + esc(row.id) + '"' : '';
	const field = col ? 'data-field="' + esc(col.id) + '"' : '';
	switch (kind) {
		case 'column':
			return (
				columnEditorMarkup(col) +
				menuGroups(
					col.refTable
						? item(
								'open-table',
								'Open ' +
									(tableEntries.find(({ id }) => id === col.refTable)?.title ?? col.refTable) +
									' table',
								'table',
								'data-table="' + esc(col.refTable) + '"'
							)
						: '',
					(queryField(col.id) ? item('column-filter', 'Filter', 'filter', field) : '') +
						(compileSort({ field: col.id })
							? item('column-sort', 'Sort ascending', 'up', field + ' data-value="asc"') +
								item('column-sort', 'Sort descending', 'down', field + ' data-value="desc"')
							: ''),
					item('fit-column', 'Fit to content', 'expand', field) +
						(col.type === 'button'
							? ''
							: item(
									'wrap-column',
									wrappedColumns.has(col.id) ? 'Unwrap text' : 'Wrap text',
									'wrap',
									field
								)) +
						(col.id === 'name' ? '' : item('hide-column', 'Hide in view', 'close', field)) +
						visibilityItem(field)
				)
			);
		case 'settings':
			return (
				menuLabel('View settings') +
				item('filter', 'Filter', 'filter') +
				(currentView()?.type === 'chart' ? '' : item('sort', 'Sort', 'sort')) +
				(currentView()?.type === 'table' && !viewCreationError
					? item('group', 'Group', 'layers')
					: '') +
				'<div class="divider"></div>' +
				'<div role="group" aria-label="Open rows in">' +
				menuLabel('Open rows in') +
				recordLayouts
					.map(([mode, label, symbol]) =>
						action(
							'set-record-opening',
							label,
							icon(symbol) +
								esc(label) +
								(recordOpeningMode === mode
									? '<span class="tick">' + icon('check') + '</span>'
									: ''),
							'option',
							'data-value="' + mode + '" aria-pressed="' + (recordOpeningMode === mode) + '"'
						)
					)
					.join('') +
				'</div>' +
				(currentView()?.chart
					? '<div class="divider"></div>' +
						action(
							'chart-options',
							'Chart options',
							icon('sliders') + 'Chart options<span class="tick">' + icon('right') + '</span>',
							'option'
						)
					: '')
			);
		case 'peek-menu':
			return row === newRecord
				? item('discard-new', 'Discard new row', 'close')
				: row && pageWritable(true)
					? item('undo-saved', 'Undo last saved change') +
						item('delete', 'Move to trash', 'trash', rowId, 'danger')
					: item('undo-saved', 'Undo last saved change');
		case 'page-menu':
			return (
				(activeWorkspaceTab?.index > 0
					? item('workspace-tab-back', 'Go back in tab', 'left')
					: '') +
				(activeWorkspaceTab?.index < activeWorkspaceTab?.entries.length - 1
					? item('workspace-tab-forward', 'Go forward in tab', 'right')
					: '') +
				(closedWorkspaceTabs.length ? item('reopen-workspace-tab', 'Reopen closed tab') : '') +
				item('undo-saved', 'Undo last saved change') +
				(activeTableId && !favoriteState.unavailable
					? item('favorite', favorite ? 'Remove from favorites' : 'Add to favorites', 'star')
					: '') +
				item('copy-link', 'Copy link', 'link')
			);
		case 'workspace':
			return (
				menuLabel('Iris workspace') +
				item('connect', 'Connect to Soma', 'link') +
				'<div class="divider"></div>' +
				irisAppearanceControl()
			);
		default:
			return '';
	}
}
function openColumnMenu(button) {
	showMenu(button, menuFor('column', button));
	$('#menu').dataset.column = button.dataset.field;
	button.setAttribute('aria-expanded', 'true');
}
function changeColumnVisibility(field) {
	if (hiddenColumns.has(field)) hiddenColumns.delete(field);
	else hiddenColumns.add(field);
	rememberWorkspaceChange();
	database();
}
document.addEventListener('click', (event) => {
	if (!workspaceRoot.contains(event.target)) return;
	if (searchOpen && !event.target.closest('.table-search')) toggleSearch(false);
	let button = event.target.closest('button[data-action]');
	if (!button && !event.target.closest('input, textarea, select, a, [contenteditable]')) {
		button = event.target
			.closest('#database td[data-col]')
			?.querySelector('button:is([data-action="cell"], [data-action="toggle-property"]):enabled');
	}
	if (!button) {
		if (!event.composedPath().includes($('#menu'))) closeMenu();
		return;
	}
	// A control that cannot apply stays tappable, so a phone can show its reason too.
	if (button.getAttribute('aria-disabled') === 'true') {
		showCellNotice(button, button.title);
		return;
	}
	const type = button.dataset.action;
	if ((type === 'column' || type === 'view') && (drag || suppressedStripClick === type)) return;
	if (closeAnchoredMenu(button)) return;
	const inPeek = Boolean(button.closest('#peek'));
	const page = inPeek ? peekRecord() : findRecord(button.dataset.row);
	const col = pageColumns(inPeek).find((column) => column.id === button.dataset.field);
	const value = button.dataset.value ?? '';
	const anchor = $('#menu').contains(button)
		? {
				filter: $('#toolbar [data-action="filter"]'),
				sort: $('#toolbar [data-action="sort"]'),
				group: $('#toolbar [data-action="group"]')
			}[type] || button
		: button;
	if (type !== 'toggle-column' && !['filter', 'sort'].includes(type)) {
		if (
			![
				'column',
				'column-description',
				'peek-menu',
				'settings',
				'page-menu',
				'workspace',
				'global-search'
			].includes(type)
		)
			closeMenu();
	}
	switch (type) {
		case 'workspace-tab-back':
			moveWorkspaceHistory(-1);
			break;
		case 'workspace-tab-forward':
			moveWorkspaceHistory(1);
			break;
		case 'reopen-workspace-tab':
			void reopenWorkspaceTab();
			break;
		case 'new-workspace-tab':
			void newWorkspaceTab();
			break;
		case 'switch-workspace-tab': {
			const tab = workspaceTabs.find((item) => item.id === button.dataset.workspaceTab);
			if (tab) selectWorkspaceTab(tab, event.shiftKey);
			break;
		}
		case 'close-workspace-tab':
			void closeWorkspaceTab(workspaceTabs.find((item) => item.id === button.dataset.workspaceTab));
			break;
		case 'collapse-sidebar':
			setSidebar(false);
			break;
		case 'expand-sidebar':
			setSidebar(true);
			break;
		case 'sidebar-section': {
			const section = button.dataset.section;
			const open = collapsedSections.has(section);
			if (open) collapsedSections.delete(section);
			else collapsedSections.add(section);
			button.setAttribute('aria-expanded', String(open));
			button.querySelector('svg').outerHTML = icon(open ? 'down' : 'right');
			$('#' + section + '-pages').hidden = !open;
			break;
		}
		case 'linked-tables':
			showMenu(button, linkedTablesMenu(tableEntries.find((entry) => entry.id === activeTableId)));
			button.setAttribute('aria-expanded', 'true');
			break;
		case 'undo-saved':
			void undoSavedWorkspaceChange();
			break;
		case 'connect':
			if (syncPanel.matches(':popover-open')) syncPanel.hidePopover();
			backend?.connect();
			break;
		case 'retry-sync':
			backend?.retrySync();
			break;
		case 'open-table':
			if (narrowSidebar.matches && mobileSidebarOpen) setSidebar(false, false);
			openLocalTable(button.dataset.table);
			break;
		case 'home':
			if (narrowSidebar.matches && mobileSidebarOpen) setSidebar(false, false);
			if (views[0])
				void changeView((views.find(({ id }) => id === defaultViewId) ?? views[0]).name);
			break;
		case 'favorite':
			void toggleFavorite(button);
			break;
		case 'rename-view': {
			const view = views.find(({ id }) => id === button.dataset.savedView);
			if (view) {
				const tab = $('#toolbar [data-view-id="' + CSS.escape(view.id) + '"]');
				openViewCreator(tab, view);
			}
			break;
		}
		case 'default-view':
			void makeDefaultView(button.dataset.savedView);
			break;
		case 'delete-view':
			void removeView(button.dataset.savedView);
			break;
		case 'view-icon-settings':
			void restoreNavigation({
				table: 'view_icons',
				row: button.dataset.iconRecord || undefined
			}).then(() => recordNavigation());
			break;
		case 'add-property':
			openPropertyCreator(button);
			break;
		case 'add-view':
			openViewCreator(button);
			break;
		case 'more-views':
			openViewOverflow(button);
			break;
		case 'overflow-view':
		case 'view':
			void changeView(button.dataset.view, type === 'overflow-view');
			break;
		case 'prev-month':
		case 'next-month':
			goToMonth(
				showMonth.getFullYear(),
				showMonth.getMonth() + (type === 'next-month' ? 1 : -1),
				type
			);
			break;
		case 'pick-month':
		case 'pick-year':
			showMenu(button, monthMenu(type), '[aria-pressed=true]');
			button.setAttribute('aria-expanded', 'true');
			break;
		case 'go-month':
			closeMenu();
			goToMonth(Number(button.dataset.year), Number(button.dataset.month), button.dataset.from);
			break;
		case 'clear-selection':
			deselectRows();
			break;
		case 'bulk-copy': {
			const ids = selectedVisibleRows().map((row) => row.id);
			navigator.clipboard
				?.writeText(ids.join(String.fromCharCode(10)))
				.then(() => announce('Copied ' + ids.length + ' row IDs'))
				.catch(() => announce('Copy unavailable'));
			break;
		}
		case 'bulk-duplicate':
			void duplicateRows(selectedVisibleRows());
			break;
		case 'bulk-trash':
			void trashRows(selectedVisibleRows());
			break;
		case 'new':
			openInlineRecord(button);
			break;
		case 'page-defaults':
			openPageDefaults(button);
			break;
		case 'new-page':
			openNewRecord();
			break;
		case 'discard-new':
			if (newRecord) closePeek();
			break;
		case 'copy-row-id':
			void copyGridRowId(button, page);
			break;
		case 'row-action':
			void runGridAction(button, page);
			break;
		case 'toggle-property':
			if (page && col) writeValue(page, col, !page[col.id], button.hasAttribute('data-peek'));
			break;
		case 'save-record':
			void saveNewRecord();
			break;
		case 'open-row':
			if (page) openRow(page.id);
			break;
		case 'close-peek':
			closePeek();
			break;
		case 'peek-menu': {
			const menu = $('#menu');
			if (!menu.hidden && menu.dataset.recordMenu) {
				closeMenu();
				break;
			}
			showMenu(button, menuFor('peek-menu', button));
			menu.dataset.recordMenu = 'true';
			button.setAttribute('aria-expanded', 'true');
			break;
		}
		case 'set-layout':
			$('#peek')
				.getAnimations()
				.forEach((animation) => animation.cancel());
			recordMode = button.dataset.layoutMode;
			applyRecordMode();
			recordNavigation();
			break;
		case 'resource':
		case 'add-resource':
			if (page && col) void openResource(button, page, col, type === 'resource' ? value : null);
			break;
		case 'open-reference':
			void openReference(button.dataset.table, value);
			break;
		case 'cell':
			if (page && col) editCell(button, page, col);
			break;
		case 'search':
			toggleSearch(true);
			break;
		case 'set-record-opening':
			recordOpeningMode = value;
			writePreference('iris.workspace.record-layout', recordOpeningMode);
			$('#toolbar [data-action=settings]').focus({ preventScroll: true });
			break;
		case 'chart-options':
			openChartOptions($('#menu').contains(button) ? $('#toolbar [data-action=settings]') : button);
			break;
		case 'group':
			openGroupOptions(anchor);
			break;
		case 'toggle-group':
			toggleGroup(button.dataset.groupPath);
			break;
		case 'settings':
			showMenu(button, menuFor(type, button));
			button.setAttribute('aria-expanded', 'true');
			$('#menu').dataset.settings = 'true';
			break;
		case 'property-visibility':
			void openPropertyVisibility(button.dataset);
			break;
		case 'global-search':
			openWorkspaceSearch();
			break;
		case 'close-view-options':
			$('#view-options').close();
			break;
		case 'hub-more':
			button.disabled = true;
			void backend.loadMoreFromHub?.().finally(() => (button.disabled = false));
			break;
		case 'load-more':
			if (moreRows && currentView()?.type !== 'table')
				void openLocalTable(activeTableId, currentView()?.id ?? current, { append: true });
			break;
		case 'collapse-query-pills':
			setQueryPillsCollapsed(true);
			$('#toolbar [data-action=filter]')?.focus({ preventScroll: true });
			break;
		case 'filter':
			if (button.closest('#toolbar') && $('#filterbar').hidden) {
				closeMenu();
				setQueryPillsCollapsed(false);
				if (!$('#filterbar').hidden) break;
			}
			openViewOptions('filter', button);
			break;
		case 'sort':
			openViewOptions('sort', button);
			break;
		case 'column': {
			const menu = $('#menu');
			if (!menu.hidden && menu.dataset.column === col.id) closeMenu();
			else openColumnMenu(button);
			break;
		}
		case 'column-filter':
			openViewOptions('filter', columnButton(col.id), col.id);
			break;
		case 'column-sort':
			sortByColumn(col.id, value);
			break;
		case 'column-description':
			toggleColumnDescription(button, col);
			break;
		case 'fit-column':
			fitColumn(col);
			break;
		case 'wrap-column':
			if (wrappedColumns.has(col.id)) wrappedColumns.delete(col.id);
			else wrappedColumns.add(col.id);
			rememberWorkspaceChange();
			database();
			break;
		case 'column-left':
		case 'column-right': {
			const index = columns.indexOf(col);
			const step = type === 'column-right' ? 1 : -1;
			const target = columns[index + step];
			if (target) {
				const before = layoutPositions();
				moveGridColumn(col.id, target.id, step === 1);
				database();
				animateReorder(before);
			}
			break;
		}
		case 'hide-column':
			changeColumnVisibility(col.id);
			break;
		case 'toggle-column': {
			changeColumnVisibility(col.id);
			const menu = $('#menu');
			menu.innerHTML = visibilityList();
			followVisibilityAnchor();
			menu
				.querySelector('[data-action="toggle-column"][data-field="' + CSS.escape(col.id) + '"]')
				?.focus();
			break;
		}
		case 'delete':
			if (peekRecord()) void trashRows([peekRecord()]);
			break;
		case 'copy-link':
			navigator.clipboard
				?.writeText(location.href)
				.then(() => {
					button.textContent = 'Copied';
					announce('Link copied');
				})
				.catch(() => {
					announce('Copy unavailable');
				});
			break;
		default: {
			const html = menuFor(type, button);
			if (html) showMenu(anchor, html);
		}
	}
});
$('#database').addEventListener('contextmenu', (event) => {
	const head = event.target.closest('th[data-col] .head-cell');
	if (!head) return;
	event.preventDefault();
	if (head.dataset.action === 'column') openColumnMenu(head);
	else showVisibilityList(head);
});
$('#database').addEventListener('click', (event) => {
	const input = event.target;
	if (input.hasAttribute('data-select-all')) {
		clearSelection();
		for (const checkbox of $('#database').querySelectorAll('[data-select-row]')) {
			checkbox.checked = input.checked;
			if (input.checked) selectedRows.add(checkbox.dataset.selectRow);
		}
		updateBulk();
	} else if (input.hasAttribute('data-select-row')) {
		const id = input.dataset.selectRow;
		const order = visibleRows().map((row) => row.id);
		const anchor = order.indexOf(selectionAnchor);
		if (event.shiftKey && anchor >= 0) {
			const end = order.indexOf(id);
			const range = order.slice(Math.min(anchor, end), Math.max(anchor, end) + 1);
			for (const member of range) {
				selectedRows.add(member);
				$('#database [data-select-row="' + CSS.escape(member) + '"]').checked = true;
			}
		} else {
			if (input.checked) selectedRows.add(id);
			else selectedRows.delete(id);
			selectionAnchor = id;
		}
		updateBulk();
	}
});
document.addEventListener('input', (event) => {
	const el = event.target;
	if (el.id === 'query') {
		const cleared = query && !el.value && !event.isComposing;
		query = el.value;
		clearSelection();
		if (groupTree) searchGroups();
		else database();
		if (cleared) closeFindBar();
	}
	if (el.classList.contains('record-title')) {
		el.parentElement.dataset.title = el.value;
		if (newRecord) newRecord.name = el.value;
		else {
			const row = peekRecord();
			recordTitleDraft = row && el.value !== row.name ? el : null;
		}
	}
});
let pointerLeavingSearch = false;
document.addEventListener(
	'pointerdown',
	(event) => {
		pointerLeavingSearch = searchOpen && !event.target.closest('.table-search');
	},
	true
);
function finishSearchPointer() {
	if (!pointerLeavingSearch) return;
	pointerLeavingSearch = false;
	setTimeout(() => {
		if (searchOpen && document.activeElement !== $('#query')) toggleSearch(false);
	}, 0);
}
document.addEventListener('pointerup', finishSearchPointer);
document.addEventListener('pointercancel', finishSearchPointer);
async function saveRecordTitle(input) {
	const row = peekRecord();
	// Opening another page blurs the old title after the new page is current.
	if (input.dataset.row !== String(row?.id)) return;
	if (row === newRecord || input.value === row.name || pendingWrites) return;
	recordTitleDraft = input;
	input.readOnly = true;
	if (
		await writeValue(
			row,
			pageColumns(true).find((col) => col.id === 'name'),
			input.value,
			true
		)
	) {
		recordTitleDraft = null;
		flushDeferredRefresh();
	}
	input.readOnly = false;
}
document.addEventListener('focusout', (event) => {
	const el = event.target;
	if (el.id === 'query' && searchOpen && !pointerLeavingSearch) toggleSearch(false);
	if (el.matches('.record-title:not([readonly])')) void saveRecordTitle(el);
	if (el.matches('.record-title')) setTimeout(flushDeferredRefresh, 0);
});
document.addEventListener('keydown', (event) => {
	const el = event.target;
	if (!workspaceRoot.contains(el) && el !== document.body) return;
	const command = event.metaKey || event.ctrlKey;
	const shortcut = command && !event.altKey && !event.shiftKey ? event.key.toLowerCase() : '';
	const modal = document.querySelector('dialog[open]:not(#workspace-search)');
	if (!modal && shortcut === 'k') {
		event.preventDefault();
		openWorkspaceSearch();
		return;
	}
	if (modal || workspaceSearch.open) return;
	if (backend.savedUndoShortcut?.(event)) {
		event.preventDefault();
		void undoSavedWorkspaceChange();
		return;
	}
	if (shortcut === 'f' && peekId === null) {
		event.preventDefault();
		closeMenu();
		toggleSearch(true);
		$('#query').select();
		return;
	}
	const textEditing = el.matches(
		'textarea,select,input:not([type="checkbox"]),[contenteditable="true"],[contenteditable="plaintext-only"]'
	);
	if (
		shortcut === 'd' &&
		!textEditing &&
		!event.isComposing &&
		peekId === null &&
		canCreate() &&
		selectedVisibleRows().length
	) {
		event.preventDefault();
		if (!event.repeat) void duplicateRows(selectedVisibleRows());
		return;
	}
	if (
		['Delete', 'Backspace'].includes(event.key) &&
		!event.altKey &&
		!event.shiftKey &&
		!textEditing &&
		!event.repeat &&
		selectedVisibleRows().length
	) {
		event.preventDefault();
		void trashRows(selectedVisibleRows());
		return;
	}
	if (event.key === 'Tab' && peekId !== null && recordMode !== 'side') {
		const dialog = $('#menu').hidden ? $('#peek') : $('#menu');
		const fields = [...dialog.querySelectorAll('button:not(:disabled),input,summary')].filter(
			(field) => field.getClientRects().length
		);
		if (fields.length) {
			const edge = event.shiftKey ? fields[0] : fields.at(-1);
			if (document.activeElement === edge) {
				event.preventDefault();
				(event.shiftKey ? fields.at(-1) : fields[0]).focus();
			}
		}
	}
	if (
		command &&
		!event.altKey &&
		!event.isComposing &&
		(event.code === 'Backslash' || event.key === '\\' || (event.shiftKey && event.key === '|'))
	) {
		event.preventDefault();
		if (!event.repeat) setSidebar(!sidebarIsOpen());
		return;
	}
	if (event.key === 'Escape') {
		if (syncPanel.matches(':popover-open')) return;
		if (
			searchOpen &&
			peekId === null &&
			(el.id === 'query' || (!textEditing && $('#menu').hidden && !selectedRows.size))
		) {
			if (event.isComposing) return;
			event.preventDefault();
			if (event.repeat) return;
			if (query) {
				$('#query').value = query = '';
				if (groupTree) searchGroups();
				else database();
			}
			closeFindBar();
		} else if (!$('#menu').hidden) {
			const anchor = menuAnchor;
			closeMenu();
			if (
				['page-defaults', 'more-views', 'chart-options', 'group', 'view', 'column'].includes(
					anchor?.dataset.action
				)
			)
				anchor.focus({ preventScroll: true });
		} else if (peekId !== null) closePeek();
		else if (narrowSidebar.matches && mobileSidebarOpen) setSidebar(false);
		else if (!event.repeat && !event.isComposing && !textEditing && selectedRows.size) {
			event.preventDefault();
			deselectRows();
		} else hideCellNotice();
	}
	if (event.key === 'Enter' && el.matches('.record-title:not([readonly])') && !event.isComposing) {
		event.preventDefault();
		if (newRecord) void saveNewRecord();
		else void saveRecordTitle(el);
	}
	if (el.dataset.resize && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
		event.preventDefault();
		const col = resizableColumn(el.dataset.resize);
		if (!col) return;
		width(col, col.width + (event.key === 'ArrowRight' ? 12 : -12));
		rememberWorkspaceChange();
	}
});
function resizableColumn(id) {
	return (
		columns.find((column) => column.id === id) ??
		currentView()?.actionColumns?.find((column) => column.id === id)
	);
}
function width(col, value) {
	col.width = Math.min(620, Math.max(42, Math.round(value)));
	const column = $('#database col[data-col="' + CSS.escape(col.id) + '"]');
	if (column) {
		const total = gridWidth() + 'px';
		column.style.width = col.width + 'px';
		column.closest('table').style.width = total;
		$('#database').style.setProperty('--table-width', total);
		if (col === pinnedColumn())
			$('#database').style.setProperty('--pinned-width', col.width + 'px');
	}
}
function fitColumn(col) {
	const probe = document.createElement('span');
	probe.className = 'cell fit-probe';
	document.body.append(probe);
	probe.innerHTML = propIcon(col) + esc(col.label);
	let desired = probe.getBoundingClientRect().width + 6;
	for (const row of visibleRows()) {
		probe.innerHTML =
			col.refTable || ['document', 'attachment'].includes(col.type)
				? cell(col, row)
				: display(col, row);
		probe.style.fontWeight = col.id === 'name' ? '590' : '400';
		desired = Math.max(desired, probe.getBoundingClientRect().width + 6);
	}
	probe.remove();
	width(col, Math.ceil(desired));
	rememberWorkspaceChange();
}
document.addEventListener('dblclick', (event) => {
	const control = event.target.closest('[data-resize]');
	if (!control) return;
	const col = resizableColumn(control.dataset.resize);
	if (col) {
		event.preventDefault();
		closeMenu();
		fitColumn(col);
	}
});
document.addEventListener('pointerdown', (event) => {
	const handle = event.target.closest('[data-resize]');
	if (!handle || event.button !== 0) return;
	const col = resizableColumn(handle.dataset.resize);
	if (!col) return;
	event.preventDefault();
	resizing = { col, start: event.clientX, width: col.width };
	handle.setPointerCapture(event.pointerId);
	handle.classList.add('dragging');
	document.body.style.cursor = 'col-resize';
});
document.addEventListener('pointermove', (event) => {
	if (resizing) width(resizing.col, resizing.width + event.clientX - resizing.start);
});
function endResize(event) {
	if (!resizing) return;
	if (event.type === 'pointercancel') width(resizing.col, resizing.width);
	resizing = null;
	$('.resize.dragging')?.classList.remove('dragging');
	document.body.style.cursor = '';
	rememberWorkspaceChange();
	flushDeferredRefresh();
}
document.addEventListener('pointerup', endResize);
document.addEventListener('pointercancel', endResize);
function layoutPositions(skipType, skipId) {
	return new Map(
		[...$('#database').querySelectorAll('th[data-col], td[data-col], .card[data-card]')]
			.filter((element) =>
				skipType === 'column'
					? element.tagName === 'TH' && element.dataset.col !== skipId
					: skipType !== 'row' ||
						element.closest('[data-record]')?.dataset.record !== String(skipId)
			)
			.map((element) => {
				const key = element.dataset.card
					? 'card:' + element.dataset.card
					: (element.closest('[data-record]')?.dataset.record || 'heading') +
						':' +
						element.dataset.col;
				return [key, [element, element.getBoundingClientRect()]];
			})
	);
}
function animateReorder(before, fade = true) {
	for (const [key, [element, current]] of layoutPositions()) {
		const previous = before.get(key)?.[1];
		if (!previous) continue;
		const x = previous.left - current.left,
			y = previous.top - current.top;
		if (x || y)
			animateSurface(
				element,
				[
					{ transform: 'translate(' + x + 'px,' + y + 'px)', opacity: fade ? 0.78 : 1 },
					{ transform: 'none', opacity: 1 }
				],
				165
			);
	}
}
function clearTargets() {
	$('#database .lane.over')?.classList.remove('over');
}
function startGridDrag(type, id) {
	const isView = type === 'view';
	const horizontal = isView || type === 'column';
	const grid = isView ? $('#toolbar .tabs') : $('#database');
	const selector = isView
		? '[data-view-id]:not([hidden])'
		: horizontal
			? 'th[data-col]'
			: 'tr[data-record]';
	const gap = isView ? parseFloat(getComputedStyle(grid).columnGap) || 0 : 0;
	const scroller = isView ? grid : $('#iris-workspace-main');
	const scroll = () => (horizontal ? scroller.scrollLeft : scroller.scrollTop);
	const initialScroll = scroll();
	// A pinned header leaves its place in the row, so add up widths instead of reading its position.
	let edge =
		type === 'column' &&
		grid.querySelector('table').getBoundingClientRect().left +
			36 +
			(activeGroupColumn()?.width ?? 0);
	const layout = [...grid.querySelectorAll(selector)].map((node) => {
		const id = isView ? node.dataset.viewId : horizontal ? node.dataset.col : node.dataset.record;
		const rect = node.getBoundingClientRect();
		return {
			id,
			size: horizontal ? rect.width + gap : rect.height,
			center:
				(type === 'column'
					? (edge += rect.width) - rect.width / 2
					: horizontal
						? rect.left + rect.width / 2
						: rect.top + rect.height / 2) + initialScroll,
			element: node
		};
	});
	const from = layout.findIndex((item) => item.id === id);
	const dropSurface = type === 'column' ? grid.querySelector('th') : grid;
	const pinned = type === 'column' ? grid.querySelector('th.pinned-column') : null;
	return {
		type,
		id,
		scroller,
		dropSurface,
		pinned: pinned?.dataset.col && {
			id: pinned.dataset.col,
			start: parseFloat(getComputedStyle(pinned).left),
			width: pinned.offsetWidth
		},
		horizontal,
		scroll,
		layout,
		from,
		to: null,
		remaining: layout.filter((item) => item.id !== id)
	};
}
function gridDropSlot(event) {
	const { clientX: x, clientY: y } = event;
	const viewport = drag.scroller.getBoundingClientRect();
	const surface = drag.dropSurface.getBoundingClientRect();
	// The gap has no cell to receive the event. Hit-test the fixed strip instead.
	if (
		x < viewport.left ||
		x >= viewport.right ||
		y < Math.max(surface.top, viewport.top) ||
		y >= Math.min(surface.bottom, viewport.bottom)
	)
		return null;
	const pointer = (drag.horizontal ? x : y) + drag.scroll();
	if (!drag.horizontal) {
		const first = drag.layout[0],
			last = drag.layout.at(-1);
		if (pointer < first.center - first.size / 2 || pointer > last.center + last.size / 2)
			return null;
	}
	const { pinned } = drag;
	if (pinned && x < viewport.left + pinned.start + pinned.width) {
		const item = drag.layout.find((item) => item.id === pinned.id);
		// Columns scrolled under the pinned one are out of reach.
		if (item.center - item.size / 2 - drag.scroll() < viewport.left + pinned.start - 1)
			return item.id === drag.id ? drag.from : drag.remaining.indexOf(item);
	}
	const index = drag.remaining.findIndex((item) => pointer < item.center);
	return index < 0 ? drag.remaining.length : index;
}
function previewGridDrop(to) {
	if (to === drag.to) return;
	drag.to = to;
	const { from, layout, horizontal } = drag;
	const size = layout[from].size;
	layout.forEach((item, index) => {
		const shift =
			to === null
				? 0
				: index > from && index <= to
					? -size
					: index < from && index >= to
						? size
						: 0;
		const el = item.element;
		if (index === from) el.classList.toggle('grid-drag-source', to !== null);
		if (shift) el.style.setProperty('--grid-drag-shift', (horizontal ? '' : '0 ') + shift + 'px');
		else el.style.removeProperty('--grid-drag-shift');
		el.classList.toggle('grid-drag-shifted', Boolean(shift));
	});
}
function dropGridItem(event) {
	const index = gridDropSlot(event);
	const { id, from, remaining, type } = drag;
	if (index === null) {
		previewGridDrop(null);
		return;
	}
	event.preventDefault();
	if (index === from) {
		previewGridDrop(null);
		return;
	}
	if (type === 'view') {
		const target = drag.layout[index].id;
		moveViewTab(
			id,
			views.findIndex((view) => viewIdentity(view) === target)
		);
		return;
	}
	const before = layoutPositions(type, id);
	const target = remaining[index] ?? remaining.at(-1);
	const after = index === remaining.length;
	if (type === 'column') {
		moveGridColumn(id, target.id, after);
	} else {
		const view = currentView();
		const order = manualViewRows(rows, view).map((row) => row.id);
		move(order, id, target.id, after);
		view.rowOrder = order;
		writePreference(viewRowOrderPreference(activeTableId, view), order, activeTableId);
	}
	database();
	animateReorder(before, false);
	announce(type === 'column' ? 'Column moved' : 'Row moved in this view');
}
let stripPointer = null;
let suppressedStripClick = null;
function moveViewTab(id, index) {
	const from = views.findIndex((view) => viewIdentity(view) === id);
	if (!activeTableId || from < 0 || index < 0 || index >= views.length || index === from) return;
	const [view] = views.splice(from, 1);
	views.splice(index, 0, view);
	writePreference(viewOrderPreference(activeTableId), views.map(viewIdentity), activeTableId);
	toolbar();
	const moved = $('#toolbar [data-view-id="' + CSS.escape(id) + '"]:not([hidden])');
	(moved ?? $('#toolbar [data-action="more-views"]'))?.focus({ preventScroll: true });
	announce(view.name + ' moved to position ' + (index + 1));
}
$('#menu').addEventListener('keydown', (event) => {
	const anchor = menuAnchor;
	if (anchor?.dataset.action !== 'more-views') return;
	const items = [...event.currentTarget.querySelectorAll('[data-action="overflow-view"]')];
	const index = items.indexOf(document.activeElement);
	if (event.key === 'Tab') {
		if (index === (event.shiftKey ? 0 : items.length - 1)) {
			closeMenu();
			anchor.focus({ preventScroll: true });
		}
		return;
	}
	const next = {
		ArrowUp: (index + items.length - 1) % items.length,
		ArrowDown: (index + 1) % items.length,
		Home: 0,
		End: items.length - 1
	}[event.key];
	if (next === undefined) return;
	event.preventDefault();
	items[next]?.focus();
});
$('#toolbar').addEventListener('keydown', (event) => {
	const more = event.target.closest('[data-action="more-views"]');
	if (more && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
		event.preventDefault();
		openViewOverflow(more, event.key === 'ArrowUp');
		return;
	}
	const tab = event.target.closest('[data-view-id]');
	if (
		!tab ||
		!event.altKey ||
		!event.shiftKey ||
		event.metaKey ||
		event.ctrlKey ||
		!['ArrowLeft', 'ArrowRight'].includes(event.key)
	)
		return;
	event.preventDefault();
	const id = tab.dataset.viewId;
	const index = views.findIndex((view) => viewIdentity(view) === id);
	moveViewTab(id, index + (event.key === 'ArrowLeft' ? -1 : 1));
});
function beginStripPointer(event, type) {
	const head = event.target.closest(type === 'view' ? '[data-view-id]' : '.head-cell');
	if (!head || event.button !== 0 || !event.isPrimary || drag || stripPointer) return;
	if (type === 'view' && views.length < 2) return;
	suppressedStripClick = null;
	const rect = head.getBoundingClientRect();
	stripPointer = {
		id: event.pointerId,
		itemId: type === 'view' ? head.dataset.viewId : head.closest('th[data-col]').dataset.col,
		type,
		head,
		startX: event.clientX,
		startY: event.clientY,
		offset: event.clientX - rect.left,
		width: rect.width,
		frame: 0,
		ghost: null
	};
	head.setPointerCapture(event.pointerId);
}
$('#database').addEventListener('pointerdown', (event) => beginStripPointer(event, 'column'));
$('#toolbar').addEventListener('pointerdown', (event) => beginStripPointer(event, 'view'));
function renderStripPointer() {
	const pointer = stripPointer;
	if (!pointer?.ghost) return;
	pointer.ghost.style.left = pointer.clientX - pointer.offset + 'px';
	pointer.ghost.style.top = drag.dropSurface.getBoundingClientRect().top + 'px';
	previewGridDrop(gridDropSlot(pointer));
}
function scrollStripDrag() {
	const pointer = stripPointer;
	if (!pointer?.ghost) return;
	pointer.frame = 0;
	const viewport = drag.scroller.getBoundingClientRect();
	const header = drag.dropSurface.getBoundingClientRect();
	const x = pointer.clientX,
		y = pointer.clientY;
	if (y < header.top || y >= header.bottom || x < viewport.left || x >= viewport.right) return;
	const edge = 28;
	const delta = x < viewport.left + edge ? -8 : x > viewport.right - edge ? 8 : 0;
	const previous = drag.scroller.scrollLeft;
	drag.scroller.scrollLeft += delta;
	if (drag.scroller.scrollLeft === previous) return;
	renderStripPointer();
	pointer.frame = requestAnimationFrame(scrollStripDrag);
}
document.addEventListener('pointermove', (event) => {
	const pointer = stripPointer;
	if (!pointer || event.pointerId !== pointer.id) return;
	const { clientX, clientY } = event;
	if (!pointer.ghost) {
		if (Math.hypot(clientX - pointer.startX, clientY - pointer.startY) < 5) return;
		drag = startGridDrag(pointer.type, pointer.itemId);
		closeMenu();
		hideColumnDescription();
		const ghost = document.createElement('div');
		ghost.className = 'column-drag-ghost' + (pointer.type === 'view' ? ' view-drag-ghost' : '');
		ghost.setAttribute('aria-hidden', 'true');
		ghost.style.width = pointer.width + 'px';
		ghost.innerHTML = pointer.head.innerHTML;
		workspaceRoot.append(ghost);
		pointer.ghost = ghost;
	}
	event.preventDefault();
	pointer.clientX = clientX;
	pointer.clientY = clientY;
	renderStripPointer();
	if (!pointer.frame) pointer.frame = requestAnimationFrame(scrollStripDrag);
});
$('#iris-workspace-main').addEventListener('scroll', renderStripPointer, { passive: true });
$('#toolbar').addEventListener('scroll', renderStripPointer, { capture: true, passive: true });
function endStripPointer(event, commit) {
	const pointer = stripPointer;
	if (!pointer || (event?.pointerId !== undefined && event.pointerId !== pointer.id)) return;
	stripPointer = null;
	cancelAnimationFrame(pointer.frame);
	if (pointer.ghost) {
		suppressedStripClick = pointer.type;
		pointer.ghost.remove();
		if (commit) dropGridItem(event);
		else previewGridDrop(null);
		drag = null;
		setTimeout(() => {
			suppressedStripClick = null;
		}, 0);
	}
	if (pointer.head.hasPointerCapture(pointer.id)) pointer.head.releasePointerCapture(pointer.id);
	setTimeout(flushDeferredRefresh, 0);
}
document.addEventListener('pointerup', (event) => endStripPointer(event, true));
for (const type of ['pointercancel', 'lostpointercapture'])
	document.addEventListener(type, (event) => endStripPointer(event, false));
window.addEventListener('blur', () => endStripPointer(null, false));
document.addEventListener(
	'keydown',
	(event) => {
		if (event.key !== 'Escape' || !stripPointer?.ghost) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		endStripPointer(null, false);
	},
	true
);

installViewOptions();
installColumnEditor();
installViewCreator();
installViewTabMenu();
$('#view-options').addEventListener('close', flushDeferredRefresh);
$('#workspace-search').addEventListener('close', () => setTimeout(flushDeferredRefresh, 0));
$('#view-options form').addEventListener('submit', (event) => event.preventDefault());
workspaceRoot
	.querySelectorAll('[data-workspace-icon]')
	.forEach((el) => (el.innerHTML = icon(el.dataset.workspaceIcon)));
installPropertyOrder();
layoutSidebar();
refresh();
workspaceRoot.dataset.ready = 'true';
// Ghost loaders cover the workspace until the restored tab has painted.
window.irisWorkspaceNavigationReady = installNavigation().finally(() => {
	workspaceRoot.dataset.loaded = 'true';
});

function layoutForCurrentView() {
	const layout = currentView()?.layout;
	const allColumns = gridColumns(true);
	return {
		...(layout?.filterPillsHidden ? { filterPillsHidden: true } : {}),
		...(Array.isArray(layout?.recordHidden) ? { recordHidden: layout.recordHidden } : {}),
		widths: Object.fromEntries(allColumns.map((col) => [col.id, col.width])),
		order: allColumns.map((col) => col.id),
		hidden: [...hiddenColumns],
		wrapped: [...wrappedColumns]
	};
}
function applyViewLayout(view) {
	const layout = view?.layout;
	const fields = [...(layout?.order ?? [])];
	if (view?.type === 'table' && layout?.copyIdAfter && !fields.includes(copyIdColumn.id)) {
		const anchor = 'action:' + layout.copyIdAfter;
		const index = fields.indexOf(anchor);
		if (!fields.length) fields.push(...columns.map(({ id }) => id));
		if (index === -1) fields.unshift(anchor, copyIdColumn.id);
		else fields.splice(index + 1, 0, copyIdColumn.id);
		view.layout = { ...layout, order: fields };
	}
	if (view?.type === 'table' && fields.includes(copyIdColumn.id)) columns.push(copyIdColumn);
	const defaults = new Map([...catalogColumns, copyIdColumn].map((col, index) => [col.id, index]));
	const order = new Map(fields.map((id, index) => [id, index]));
	const widthFor = (col) =>
		Number.isFinite(layout?.widths?.[col.id])
			? Math.min(620, Math.max(42, layout.widths[col.id]))
			: col.width;
	columns = columns.map((col) => ({ ...col, width: widthFor(col) }));
	if (view?.actionColumns)
		view.actionColumns = view.actionColumns.map((col) => ({ ...col, width: widthFor(col) }));
	columns.sort(
		(a, b) =>
			(order.get(a.id) ?? order.size + (defaults.get(a.id) ?? 999)) -
			(order.get(b.id) ?? order.size + (defaults.get(b.id) ?? 999))
	);
	hiddenColumns = new Set(layout?.hidden ?? []);
	// A built-in column stays off until this view asks for it or its saved layout includes it.
	for (const { id, system } of columns)
		if (system && !layout?.order?.includes(id) && !view?.shownSystem?.includes(id))
			hiddenColumns.add(id);
	wrappedColumns = new Set(layout?.wrapped ?? []);
}
function selectMarkup(values, selected, empty = 'None') {
	return (
		(empty === null ? '' : '<option value="">' + esc(empty) + '</option>') +
		Object.entries(values)
			.map(
				([value, label]) =>
					'<option value="' +
					esc(value) +
					'" ' +
					(value === selected ? 'selected' : '') +
					'>' +
					esc(label) +
					'</option>'
			)
			.join('')
	);
}
let editedQuery;
let queryEditor;
let advancedFilters = false;
let advancedSorts = false;
let viewMenuAnchor = null;
let viewMenuSection = 'filter';
let showFilterProperties = false;
function editorFieldOptions(sortable = false) {
	return Object.fromEntries(
		columns.flatMap((col) => {
			const spec = queryField(col.id);
			return spec && (!sortable || !['list', 'files'].includes(spec.kind))
				? [[col.id, col.label]]
				: [];
		})
	);
}
function viewEditButton(action, label, attrs = '', iconName = '') {
	const iconOnly = ['remove-rule', 'remove-sort', 'sort-up', 'sort-down'].includes(action);
	return (
		'<button type="button" class="view-edit-button' +
		(iconOnly ? ' query-icon-button' : '') +
		'" data-view-edit="' +
		action +
		'" ' +
		attrs +
		' ' +
		(iconOnly ? 'aria-label="' + esc(label) + '" title="' + esc(label) + '"' : '') +
		'>' +
		(iconName ? icon(iconName) : '') +
		(iconOnly ? '' : esc(label)) +
		'</button>'
	);
}
function queryPicker(label, attrs, choices, selected, placeholder = '', fieldIcons = false) {
	const text = choices[selected] ?? placeholder;
	const leading = fieldIcons ? columns.find((col) => col.id === selected) : null;
	return (
		'<button type="button" class="query-picker-trigger" aria-haspopup="listbox" aria-expanded="false" ' +
		'aria-label="' +
		esc(label + ': ' + text) +
		'" ' +
		attrs +
		' data-query-choices="' +
		esc(JSON.stringify(choices)) +
		'" data-query-value="' +
		esc(selected ?? '') +
		'" ' +
		(fieldIcons ? 'data-query-field-icons' : '') +
		'>' +
		(leading ? '<span class="query-choice-icon">' + propIcon(leading) + '</span>' : '') +
		'<span class="query-picker-text">' +
		esc(text) +
		'</span>' +
		icon('down') +
		'</button>'
	);
}
function ruleMarkup(node, path = '') {
	if (path && hiddenFilter(node)) return '';
	const attr = 'data-path="' + path + '"';
	if (Array.isArray(node.rules)) {
		return (
			'<fieldset class="query-group' +
			(path ? ' query-group-nested' : '') +
			'"><legend class="query-accessible">' +
			(path ? 'Filter group' : 'Filter conditions') +
			'</legend><div class="query-group-toolbar">' +
			'<span class="query-muted">' +
			(path ? 'Group matches' : 'Where') +
			'</span>' +
			queryPicker(
				'Match',
				'data-rule-control="join" ' + attr,
				{ and: 'All (AND)', or: 'Any (OR)' },
				node.join
			) +
			(path ? viewEditButton('remove-rule', 'Remove group', attr, 'close') : '') +
			'</div>' +
			node.rules
				.map((rule, index) => ruleMarkup(rule, path ? path + '.' + index : String(index)))
				.join('') +
			'<div class="query-group-actions">' +
			viewEditButton('add-rule', 'Add condition', attr, 'plus') +
			viewEditButton('add-group', 'Add group', attr, 'plus') +
			'</div></fieldset>'
		);
	}
	const spec = queryField(node.field);
	const needsValue = Boolean(spec && !Object.hasOwn(emptyRules, node.op));
	const valueAttrs = 'data-rule-control="value" ' + attr;
	const absoluteControl = !needsValue
		? ''
		: spec.options
			? queryPicker('Value', valueAttrs, spec.options, node.value, 'Choose value')
			: '<input ' +
				valueAttrs +
				' aria-label="Value" type="' +
				(spec.kind === 'number' ? 'number' : 'text') +
				'" placeholder="' +
				(spec.kind === 'date' ? 'YYYY-MM-DD' : 'Enter value') +
				'" value="' +
				esc(node.value ?? '') +
				'" ' +
				(node.value && !node.saved && !validCondition(node, spec) ? 'aria-invalid="true"' : '') +
				'>';
	const valueControl =
		needsValue && spec.kind === 'date'
			? '<div class="query-date-value">' +
				queryPicker(
					'Date',
					'data-rule-control="relative" ' + attr,
					{
						specific: 'Specific date',
						today: 'Today',
						tomorrow: 'Tomorrow',
						...(Object.hasOwn(dateComparisons, node.op) ? { now: 'Now' } : {})
					},
					node.relative ?? 'specific'
				) +
				(node.relative ? '' : absoluteControl) +
				'</div>'
			: absoluteControl;
	return (
		'<div class="query-condition"><div class="query-criteria">' +
		queryPicker(
			'Column',
			'data-rule-control="field" ' + attr,
			editorFieldOptions(),
			node.field,
			node.saved?.label ?? 'Choose column',
			true
		) +
		(spec
			? queryPicker('Condition', 'data-rule-control="operator" ' + attr, spec.ops, node.op)
			: node.saved
				? '<span>' +
					esc(node.saved.op + ' ' + (node.saved.relative ?? node.saved.value ?? '')) +
					'</span>'
				: '') +
		valueControl +
		'</div>' +
		viewEditButton('remove-rule', 'Remove condition', attr, 'close') +
		'</div>'
	);
}
function renderViewProperties(section) {
	const search = $('[data-view-property-search="' + section + '"]');
	const words = search.value.trim().toLocaleLowerCase().split(/\s+/);
	const choices = Object.entries(editorFieldOptions(section === 'sort')).filter(
		([field, label]) =>
			words.every((word) => label.toLocaleLowerCase().includes(word)) &&
			(section === 'filter' || !editedQuery.sorts.some((sort) => sort.field === field))
	);
	$('#view-' + section + '-properties').innerHTML =
		choices
			.map(([field, label]) => {
				const col = columns.find((item) => item.id === field);
				return (
					'<button type="button" class="query-choice" data-add-view-property="' +
					esc(field) +
					'" data-view-section="' +
					section +
					'">' +
					'<span class="query-choice-icon">' +
					propIcon(col) +
					'</span><span>' +
					esc(label) +
					'</span></button>'
				);
			})
			.join('') ||
		'<p class="query-no-properties">' +
			(search.value.trim() ? 'No matching columns.' : 'No more columns.') +
			'</p>';
}
function savedFilterLabels(view) {
	const describe = ({ column, label, op, relative, value }) => {
		if (op === 'empty') return label + ' is empty';
		if (op === 'not_empty') return label + ' is not empty';
		const target = relative ?? value ?? 'empty';
		if (op === 'eq') return label + ': ' + target;
		const operators = queryField(column)?.kind === 'date' ? dateComparisons : comparisons;
		const operator = operators[op] ?? matchOperators[op] ?? (op === 'contains' ? 'Contains' : op);
		return label + ' ' + operator.toLowerCase() + ' ' + target;
	};
	const describeGroup = ({ filters, groups = [], match }) =>
		[
			...filters.filter((filter) => !filter.deprecated).map(describe),
			...groups
				.map((inner) => describeGroup(inner))
				.filter(Boolean)
				.map((text) => '(' + text + ')')
		].join(match === 'any' ? ' or ' : ' and ');
	return [
		...(view?.savedFilters ?? []).filter((filter) => !filter.deprecated).map(describe),
		...(view?.savedFilterGroups ?? []).map((group) => describeGroup(group))
	].filter(Boolean);
}
function renderViewEditor() {
	const query = editedQuery;
	const hasFilters = query.filter.rules.some((rule) => !hiddenFilter(rule));
	$('#view-filter-rules').innerHTML = advancedFilters
		? ruleMarkup(query.filter)
		: query.filter.rules.map((rule, index) => ruleMarkup(rule, String(index))).join('');
	$('#view-filter-mode').innerHTML = advancedFilters
		? ''
		: viewEditButton('advanced-filter', 'Advanced filter', '', 'filter');
	const filterOpen = !advancedFilters && (showFilterProperties || !hasFilters);
	$('#view-filter-panel .query-property-picker').hidden = !filterOpen;
	const sortPicker = $('#sort-property-picker');
	if (!query.sorts.length) {
		closeSortProperties();
		sortPicker.removeAttribute('popover');
	} else sortPicker.setAttribute('popover', 'manual');
	$('#view-filter-add').innerHTML =
		!advancedFilters && hasFilters
			? viewEditButton('choose-filter', 'Add filter', 'aria-expanded="' + filterOpen + '"', 'plus')
			: '';
	$('#view-sort-add').innerHTML = query.sorts.length
		? viewEditButton(
				'choose-sort',
				'Add sort',
				'aria-expanded="' +
					sortPicker.matches(':popover-open') +
					'" aria-controls="sort-property-picker"',
				'plus'
			)
		: '';
	sizeViewMenu();
	$('#view-sort-mode').innerHTML = query.sorts.length
		? viewEditButton(
				'advanced-sort',
				'Sort options',
				'aria-expanded="' + advancedSorts + '"',
				'sliders'
			)
		: '';
	$('#view-sort-rules').innerHTML = query.sorts
		.map((sort, index) => {
			const attr = 'data-index="' + index + '"';
			return (
				'<div class="query-sort" data-sort-row="' +
				index +
				'">' +
				'<button type="button" class="query-sort-grip" aria-keyshortcuts="ArrowUp ArrowDown" aria-label="Reorder ' +
				esc(queryField(sort.field)?.col.label ?? sort.saved?.label ?? sort.field) +
				' sort">' +
				icon('grip') +
				'</button><div class="query-criteria">' +
				queryPicker(
					'Column',
					'data-sort-control="field" ' + attr,
					{
						...editorFieldOptions(true),
						...(sort.saved ? { [sort.field]: sort.saved.label } : {})
					},
					sort.field,
					'Choose column',
					true
				) +
				queryPicker(
					'Direction',
					'data-sort-control="direction" ' + attr,
					{ asc: 'Ascending', desc: 'Descending' },
					sort.direction
				) +
				(advancedSorts
					? queryPicker(
							'Empty values',
							'data-sort-control="nulls" ' + attr,
							{ last: 'Empty last', first: 'Empty first' },
							sort.nulls ?? 'last'
						)
					: '') +
				'</div><div class="sort-actions">' +
				viewEditButton('remove-sort', 'Remove sort', attr, 'close') +
				'</div></div>'
			);
		})
		.join('');
	renderViewProperties('filter');
	renderViewProperties('sort');
	renderViewSQL();
}
function renderViewSQL() {
	const code = $('#view-sql code');
	const bindings = $('#view-query-bindings');
	try {
		const plan =
			viewMenuSection === 'filter'
				? backend.previewViewFilters(
						activeTableId,
						savedFilterDraft(editedQuery.filter, false),
						currentView()?.filterCalendar
					)
				: viewSortPreview(editedQuery.sorts);
		code.textContent = plan.sql;
		bindings.textContent = plan.params.length
			? 'Parameters: ' + plan.params.map((value) => JSON.stringify(value)).join(', ')
			: 'No parameters';
	} catch (error) {
		code.textContent = error.message;
		bindings.textContent = '';
	}
}
function viewMenuButton(anchor) {
	if (anchor.button.isConnected) return anchor.button;
	if (anchor.chip)
		return (
			$('#filterbar [data-action="' + anchor.button.dataset.action + '"]') ??
			$('#toolbar [data-action="' + anchor.button.dataset.action + '"]')
		);
	return anchor.button.dataset.field
		? columnButton(anchor.button.dataset.field)
		: $('#toolbar [data-action="' + anchor.button.dataset.action + '"]');
}
function positionViewMenu() {
	if (!viewMenuAnchor) return;
	const { chip, rect: fallback } = viewMenuAnchor;
	const button = viewMenuButton(viewMenuAnchor);
	const rect =
		!chip || button?.classList.contains('view-chip')
			? (button?.getBoundingClientRect() ?? fallback)
			: fallback;
	const dialog = $('#view-options');
	const width = dialog.offsetWidth;
	const left = chip ? rect.left : rect.right - width;
	const top = Math.max(8, Math.min(rect.bottom + (chip ? 4 : 6), innerHeight - 252));
	dialog.style.setProperty(
		'--query-left',
		Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px'
	);
	dialog.style.setProperty('--query-top', top + 'px');
}
function sizeViewMenu() {
	const dialog = $('#view-options');
	dialog.classList.toggle('sort-chooser', viewMenuSection === 'sort' && !editedQuery.sorts.length);
	dialog.classList.toggle('advanced-query', viewMenuSection === 'filter' && advancedFilters);
	dialog.classList.toggle(
		'compact-query',
		viewMenuSection === 'filter' &&
			!advancedFilters &&
			!editedQuery.filter.rules.some((rule) => !hiddenFilter(rule))
	);
	positionViewMenu();
}
function startQueryEditor(view, section) {
	const applied =
		section === 'filter' ? savedFilterDraft(editedQuery.filter) : savedSortDraft(editedQuery.sorts);
	return {
		section,
		table: activeTableId,
		id: view?.id,
		revision: view?.revision,
		preferenceKey: viewQueryPreference(activeTableId, view),
		preferences: view.queryDefinition ?? {},
		applied: JSON.stringify(applied),
		pending: null,
		timer: null,
		saving: false
	};
}
function sortByColumn(field, direction) {
	if (queryEditor?.saving || viewCreationError) return;
	const view = currentView();
	editedQuery = structuredClone(getViewQuery(view));
	queryEditor = startQueryEditor(view, 'sort');
	const existing = editedQuery.sorts.find((sort) => sort.field === field);
	if (existing) existing.direction = direction;
	else editedQuery.sorts.push({ field, direction, nulls: 'last' });
	applyViewQuery(false, 'sort');
	columnButton(field)?.focus({ preventScroll: true });
}
function openViewOptions(section, button, field) {
	if (queryEditor?.saving) return;
	closeMenu();
	const view = currentView();
	editedQuery = structuredClone(getViewQuery(view));
	const { filter } = editedQuery;
	const earlier = view?.queryDefinition?.filter;
	queryEditor = viewCreationError ? null : startQueryEditor(view, section);
	const hasEarlier = section === 'filter' && Boolean(earlier?.rules?.length);
	if (hasEarlier) {
		const legacy = structuredClone(earlier);
		filter.rules.push(...(legacy.join === 'or' ? [legacy] : legacy.rules));
	}
	$('#view-filter-import-note').hidden = !hasEarlier;
	const alert = $('#view-' + section + '-error');
	alert.textContent = viewCreationError;
	alert.hidden = !viewCreationError;
	let fieldIndex = -1;
	if (field) {
		fieldIndex = filter.rules.findIndex((rule) => !hiddenFilter(rule) && rule.field === field);
		if (fieldIndex === -1) {
			fieldIndex = filter.rules.length;
			filter.rules.push(condition(field, Object.keys(queryField(field).ops)[0]));
		}
	}
	advancedFilters =
		filter.join === 'or' ||
		filter.rules.some((rule) => !hiddenFilter(rule) && Array.isArray(rule.rules));
	advancedSorts = editedQuery.sorts.some((sort) => sort.nulls === 'first');
	showFilterProperties = false;
	closeSortProperties();
	const anchor =
		(field ? columnButton(field) : button) ?? $('#toolbar [data-action="' + section + '"]');
	viewMenuAnchor = {
		rect: anchor.getBoundingClientRect(),
		button: anchor,
		chip: anchor.classList.contains('view-chip')
	};
	document.querySelectorAll('[data-view-property-search]').forEach((input) => (input.value = ''));
	viewMenuSection = section;
	$('#view-menu-title').textContent = section === 'filter' ? 'Filters' : 'Sorts';
	$('#view-filter-panel').hidden = section !== 'filter';
	$('#view-sort-panel').hidden = section !== 'sort';
	renderViewEditor();
	const dialog = $('#view-options');
	dialog.classList.toggle('view-chip-anchor', viewMenuAnchor.chip);
	dialog.showModal();
	if (viewMenuAnchor.chip) anchor.setAttribute('aria-expanded', 'true');
	positionViewMenu();
	const first = dialog.querySelector(
		'#view-' + section + '-panel input[type=search]:not([hidden])'
	);
	const fieldControl =
		fieldIndex < 0
			? null
			: dialog.querySelector('[data-path="' + fieldIndex + '"][data-rule-control="value"]');
	if (fieldControl) fieldControl.focus({ preventScroll: true });
	else if (first?.getClientRects().length) first.focus({ preventScroll: true });
	else $('#view-menu-title').focus({ preventScroll: true });
	if (hasEarlier) queueQueryEdits();
}
function addressRule(path) {
	const indexes = path ? path.split('.').map(Number) : [];
	let node = editedQuery.filter,
		parent = null,
		index;
	for (index of indexes) {
		parent = node;
		node = parent.rules[index];
	}
	return { node, parent, index };
}
function applyViewQuery(rebuild, section = viewMenuSection) {
	queueQueryEdits(section === 'filter' && !rebuild);
	if (rebuild) renderViewEditor();
	else if ($('#view-options').open) renderViewSQL();
}
function queryEditError(editor, error) {
	const message = error?.violations?.[0]?.message || error?.message || String(error);
	if ($('#view-options').open && viewMenuSection === editor.section) {
		const alert = $('#view-' + editor.section + '-error');
		alert.textContent = message;
		alert.hidden = false;
	} else showWriteError(message);
}
function queueQueryEdits(typing = false) {
	const editor = queryEditor;
	if (!editor) return;
	clearTimeout(editor.timer);
	editor.pending = null;
	try {
		const draft =
			editor.section === 'filter'
				? savedFilterDraft(editedQuery.filter)
				: savedSortDraft(editedQuery.sorts);
		editor.pending = { draft, key: JSON.stringify(draft) };
	} catch (error) {
		queryEditError(editor, error);
		return;
	}
	if (typing) editor.timer = setTimeout(() => void applyQueryEdits(editor), 180);
	else void applyQueryEdits(editor);
}
async function applyQueryEdits(editor) {
	if (!editor) return;
	clearTimeout(editor.timer);
	if (editor.saving || !editor.pending) return;
	editor.saving = true;
	pendingWrites++;
	const previousId = editor.id;
	const filters = editor.section === 'filter';
	let changed = false;
	try {
		while (editor.pending) {
			const { draft, key } = editor.pending;
			editor.pending = null;
			if (key === editor.applied) continue;
			const result = filters
				? await backend.saveViewFilters(editor.table, editor.id, editor.revision, draft)
				: await backend.saveViewSorts(editor.table, editor.id, editor.revision, draft.sort);
			editor.id = result.id;
			editor.revision = result.revision;
			editor.applied = key;
			changed = true;
			$('#view-' + editor.section + '-error').hidden = true;
			const preference = { ...editor.preferences };
			if (filters) {
				delete preference.filter;
				$('#view-filter-import-note').hidden = true;
			} else {
				delete preference.sorts;
				if (Object.keys(draft.sortNulls).length) preference.sortNulls = draft.sortNulls;
				else delete preference.sortNulls;
			}
			const keyForSavedView = viewQueryPreference(editor.table, { id: editor.id });
			if (
				JSON.stringify(preference) !== JSON.stringify(editor.preferences) ||
				(keyForSavedView !== editor.preferenceKey && Object.keys(preference).length)
			)
				await writePreference(keyForSavedView, preference, editor.table);
			editor.preferenceKey = keyForSavedView;
			editor.preferences = preference;
		}
	} catch (failure) {
		editor.pending = null;
		queryEditError(editor, failure);
	} finally {
		pendingWrites--;
	}
	if (changed && activeTableId === editor.table && currentView()?.id === previousId) {
		clearSelection();
		deferredRefresh = false;
		await openLocalTable(editor.table, editor.id, { refresh: true, allowQueryDialog: true });
	}
	editor.saving = false;
	if (editor.pending) void applyQueryEdits(editor);
	else flushDeferredRefresh();
}
function closeSortProperties(returnFocus = false) {
	const picker = $('#sort-property-picker');
	if (!picker.matches(':popover-open')) return;
	picker.hidePopover();
	const add = $('[data-view-edit=choose-sort]');
	add?.setAttribute('aria-expanded', 'false');
	if (returnFocus) add?.focus({ preventScroll: true });
}
function toggleSortProperties(button) {
	const picker = $('#sort-property-picker');
	if (picker.matches(':popover-open')) {
		closeSortProperties(true);
		return;
	}
	const search = picker.querySelector('input');
	search.value = '';
	renderViewProperties('sort');
	const anchor = button.getBoundingClientRect();
	const menu = $('#view-options').getBoundingClientRect();
	const width = Math.min(280, innerWidth - 16);
	const height = Math.min(287, innerHeight - 16);
	let left = menu.right + 6;
	if (left + width > innerWidth - 8) left = menu.left - width - 6;
	if (left < 8) left = anchor.left;
	picker.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px';
	picker.style.top = Math.max(8, Math.min(anchor.top, innerHeight - height - 8)) + 'px';
	picker.showPopover();
	button.setAttribute('aria-expanded', 'true');
	search.focus({ preventScroll: true });
}
function installViewOptions() {
	const dialog = $('#view-options');
	const picker = $('#query-picker');
	let trigger = null;
	let draggedSort = null;
	function closePicker(restoreFocus = false) {
		if (!trigger) return;
		picker.hidePopover();
		trigger.setAttribute('aria-expanded', 'false');
		if (restoreFocus) trigger.focus({ preventScroll: true });
		trigger = null;
	}
	function openPicker(button) {
		const same = trigger === button;
		closePicker();
		if (same) return;
		trigger = button;
		trigger.setAttribute('aria-expanded', 'true');
		picker.setAttribute('aria-label', trigger.getAttribute('aria-label').split(':')[0]);
		const entries = Object.entries(JSON.parse(trigger.dataset.queryChoices));
		picker.innerHTML = entries
			.map(([value, label]) => {
				const selected = value === trigger.dataset.queryValue;
				const leading = trigger.hasAttribute('data-query-field-icons')
					? columns.find((col) => col.id === value)
					: null;
				return (
					'<button type="button" role="option" class="query-choice" aria-selected="' +
					selected +
					'" data-query-option="' +
					esc(value) +
					'" tabindex="-1">' +
					(leading ? '<span class="query-choice-icon">' + propIcon(leading) + '</span>' : '') +
					'<span>' +
					esc(label) +
					'</span>' +
					(selected ? icon('check') : '') +
					'</button>'
				);
			})
			.join('');
		const rect = trigger.getBoundingClientRect();
		const width = Math.min(innerWidth - 16, Math.max(174, rect.width));
		const below = innerHeight - rect.bottom - 8;
		const above = rect.top - 8;
		const upward = below < 160 && above > below;
		Object.assign(picker.style, {
			width: width + 'px',
			left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + 'px',
			top: upward ? 'auto' : rect.bottom + 4 + 'px',
			bottom: upward ? innerHeight - rect.top + 4 + 'px' : 'auto',
			maxHeight: Math.min(284, Math.max(30, (upward ? above : below) - 4)) + 'px'
		});
		picker.showPopover();
		(picker.querySelector('[aria-selected="true"]') ?? picker.firstElementChild)?.focus({
			preventScroll: true
		});
	}
	function changeField(field, value, rebuild) {
		const { ruleControl, sortControl, path, index } = field.dataset;
		if (ruleControl) {
			const { node } = addressRule(path);
			delete node.saved;
			if (ruleControl === 'field') {
				node.field = value;
				node.op = Object.keys(queryField(value)?.ops ?? {})[0] ?? '';
				node.value = '';
				delete node.relative;
			} else if (ruleControl === 'operator') {
				node.op = value;
				node.value = '';
				if (
					Object.hasOwn(emptyRules, value) ||
					(node.relative === 'now' && !Object.hasOwn(dateComparisons, value))
				)
					delete node.relative;
			} else if (ruleControl === 'relative') {
				node.relative = value === 'specific' ? undefined : value;
			} else if (ruleControl === 'join') node.join = value;
			else {
				node.value = value;
				field.setAttribute(
					'aria-invalid',
					String(Boolean(value) && !validCondition(node, queryField(node.field)))
				);
			}
		} else if (sortControl) {
			const rule = editedQuery.sorts[Number(index)];
			if (sortControl === 'field' && rule.field !== value) delete rule.saved;
			rule[sortControl] = value;
		} else return;
		applyViewQuery(rebuild);
		if (rebuild) {
			const selector = ruleControl
				? '[data-rule-control="' + ruleControl + '"][data-path="' + path + '"]'
				: '[data-sort-control="' + sortControl + '"][data-index="' + index + '"]';
			dialog.querySelector(selector)?.focus({ preventScroll: true });
		}
	}
	picker.addEventListener('click', (event) => {
		const option = event.target.closest('[data-query-option]');
		if (!option || !trigger) return;
		const field = trigger;
		closePicker();
		changeField(field, option.dataset.queryOption, true);
	});
	picker.addEventListener('keydown', (event) => {
		const options = [...picker.children];
		const index = options.indexOf(document.activeElement);
		let next;
		switch (event.key) {
			case 'Escape':
				event.preventDefault();
				event.stopPropagation();
				closePicker(true);
				return;
			case 'Tab':
				closePicker(true);
				return;
			case 'ArrowDown':
				next = (index + 1) % options.length;
				break;
			case 'ArrowUp':
				next = (index + options.length - 1) % options.length;
				break;
			case 'Home':
				next = 0;
				break;
			case 'End':
				next = options.length - 1;
				break;
			default:
				if (
					event.key.length !== 1 ||
					event.key === ' ' ||
					event.metaKey ||
					event.ctrlKey ||
					event.altKey
				)
					return;
				next = options.findIndex((option) =>
					option.textContent.toLowerCase().startsWith(event.key.toLowerCase())
				);
		}
		if (next >= 0) {
			event.preventDefault();
			options[next].focus();
		}
	});
	document.addEventListener('pointerdown', (event) => {
		if (trigger && !trigger.contains(event.target) && !picker.contains(event.target)) closePicker();
		if (!event.target.closest('#sort-property-picker,[data-view-edit=choose-sort]'))
			closeSortProperties();
	});
	dialog.addEventListener('close', () => {
		void applyQueryEdits(queryEditor);
		closePicker();
		closeSortProperties();
		cancelSortDrag();
		if (viewMenuAnchor) {
			const returnTo = viewMenuButton(viewMenuAnchor);
			if (viewMenuAnchor.chip) returnTo?.setAttribute('aria-expanded', 'false');
			returnTo?.focus({ preventScroll: true });
		}
		viewMenuAnchor = null;
	});
	dialog.addEventListener('scroll', () => {
		closePicker(true);
		closeSortProperties(true);
	});
	window.addEventListener('resize', () => {
		closePicker(true);
		closeSortProperties(true);
		positionViewMenu();
	});
	dialog.addEventListener('click', (event) => {
		if (event.target === dialog) {
			if (clickedOutside(dialog, event)) dialog.close();
			return;
		}
		const property = event.target.closest('[data-add-view-property]');
		if (property) {
			const { addViewProperty: field, viewSection: section } = property.dataset;
			$('[data-view-property-search="' + section + '"]').value = '';
			if (section === 'sort') {
				closeSortProperties();
				const index = editedQuery.sorts.push({ field, direction: 'asc', nulls: 'last' }) - 1;
				applyViewQuery(true);
				dialog
					.querySelector('[data-sort-control="direction"][data-index="' + index + '"]')
					?.focus({ preventScroll: true });
			} else {
				showFilterProperties = false;
				const op = Object.keys(queryField(field).ops)[0];
				const index = editedQuery.filter.rules.push(condition(field, op)) - 1;
				applyViewQuery(true);
				const rule = '[data-path="' + index + '"]';
				const target =
					dialog.querySelector(rule + '[data-rule-control="value"]') ??
					dialog.querySelector(rule + '[data-rule-control="operator"]');
				target?.focus({ preventScroll: true });
			}
			return;
		}
		const dropdown = event.target.closest('[data-query-choices]');
		if (dropdown) {
			openPicker(dropdown);
			return;
		}
		const button = event.target.closest('[data-view-edit]');
		if (!button) return;
		const action = button.dataset.viewEdit;
		if (action === 'choose-sort') {
			toggleSortProperties(button);
			return;
		}
		if (action === 'choose-filter') {
			showFilterProperties = !showFilterProperties;
			const search = $('[data-view-property-search="filter"]');
			search.value = '';
			renderViewEditor();
			if (search.getClientRects().length) search.focus({ preventScroll: true });
			else dialog.querySelector('[data-view-edit=choose-filter]').focus({ preventScroll: true });
			return;
		}
		if (action === 'advanced-sort') {
			advancedSorts = !advancedSorts;
			renderViewEditor();
			dialog.querySelector('[data-view-edit=advanced-sort]').focus({ preventScroll: true });
			return;
		}
		if (action === 'advanced-filter') {
			advancedFilters = true;
			renderViewEditor();
			positionViewMenu();
			$('#view-menu-title').focus({ preventScroll: true });
			return;
		}
		if (action.endsWith('rule') || action === 'add-group') {
			const { node, parent, index } = addressRule(button.dataset.path);
			if (action === 'remove-rule') parent.rules.splice(index, 1);
			else node.rules.push(action === 'add-group' ? group() : condition('', ''));
		} else if (action === 'remove-sort') {
			editedQuery.sorts.splice(Number(button.dataset.index), 1);
		} else return;
		applyViewQuery(true);
		if (action === 'add-rule' || action === 'add-group') {
			const { node } = addressRule(button.dataset.path);
			const path = (button.dataset.path ? button.dataset.path + '.' : '') + (node.rules.length - 1);
			dialog
				.querySelector('[data-rule-control][data-path="' + path + '"]')
				?.focus({ preventScroll: true });
		}
	});
	const sortList = $('#view-sort-rules');
	function moveSort(index, target) {
		const sorts = editedQuery.sorts;
		if (target === index || target < 0 || target >= sorts.length) return;
		sorts.splice(target, 0, ...sorts.splice(index, 1));
		applyViewQuery(true);
		sortList
			.querySelector('[data-sort-row="' + target + '"] .query-sort-grip')
			?.focus({ preventScroll: true });
	}
	sortList.addEventListener('keydown', (event) => {
		const grip = event.target.closest('.query-sort-grip');
		if (!grip || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
		event.preventDefault();
		const index = Number(grip.closest('[data-sort-row]').dataset.sortRow);
		moveSort(index, index + (event.key === 'ArrowUp' ? -1 : 1));
	});
	function cancelSortDrag() {
		if (!draggedSort) return;
		const { grip, pointer, row, items } = draggedSort;
		draggedSort = null;
		row.classList.remove('sort-row-dragging');
		items.forEach((item) => item.style.removeProperty('transform'));
		if (grip.hasPointerCapture(pointer)) grip.releasePointerCapture(pointer);
	}
	sortList.addEventListener('pointerdown', (event) => {
		const grip = event.target.closest('.query-sort-grip');
		if (!grip || event.button !== 0 || draggedSort || sortList.children.length < 2) return;
		const row = grip.closest('[data-sort-row]');
		const items = [...sortList.children];
		const index = items.indexOf(row);
		const bounds = items.map((item) => ({
			top: item.offsetTop,
			bottom: item.offsetTop + item.offsetHeight,
			height: item.offsetHeight
		}));
		draggedSort = {
			grip,
			pointer: event.pointerId,
			row,
			items,
			bounds,
			index,
			target: index,
			start: event.clientY,
			top: sortList.getBoundingClientRect().top
		};
		grip.setPointerCapture(event.pointerId);
		event.preventDefault();
	});
	sortList.addEventListener('pointermove', (event) => {
		if (!draggedSort || event.pointerId !== draggedSort.pointer) return;
		const { row, items, bounds, index, start, top } = draggedSort;
		const initial = bounds[index];
		const dy = event.clientY - start + top - sortList.getBoundingClientRect().top;
		if (!row.classList.contains('sort-row-dragging') && Math.abs(dy) < 3) return;
		const delta = Math.max(
			bounds[0].top - initial.top,
			Math.min(dy, bounds.at(-1).bottom - initial.bottom)
		);
		const center = initial.top + initial.height / 2 + delta;
		const target = bounds.reduce((nearest, rect, i) => {
			const distance = Math.abs(rect.top + rect.height / 2 - center);
			const previous = bounds[nearest];
			return distance < Math.abs(previous.top + previous.height / 2 - center) ? i : nearest;
		}, index);
		draggedSort.target = target;
		row.classList.add('sort-row-dragging');
		row.style.transform = 'translateY(' + delta + 'px)';
		const spacing = initial.height + bounds[1].top - bounds[0].bottom;
		items.forEach((item, i) => {
			if (i === index) return;
			const move = i > index && i <= target ? -spacing : i < index && i >= target ? spacing : 0;
			item.style.transform = move ? 'translateY(' + move + 'px)' : '';
		});
	});
	sortList.addEventListener('pointerup', (event) => {
		if (!draggedSort || event.pointerId !== draggedSort.pointer) return;
		const { index, target } = draggedSort;
		cancelSortDrag();
		moveSort(index, target);
	});
	for (const type of ['pointercancel', 'lostpointercapture']) {
		sortList.addEventListener(type, (event) => {
			if (event.pointerId === draggedSort?.pointer) cancelSortDrag();
		});
	}
	dialog.addEventListener('input', (event) => {
		const field = event.target;
		if (field.dataset.viewPropertySearch) renderViewProperties(field.dataset.viewPropertySearch);
		else if (field.matches('input[data-rule-control="value"]'))
			changeField(field, field.value, false);
	});
	dialog.addEventListener('keydown', (event) => {
		if (event.key === 'Escape' && draggedSort) {
			event.preventDefault();
			event.stopPropagation();
			cancelSortDrag();
			return;
		}
		if (event.key === 'Escape' && $('#sort-property-picker').matches(':popover-open')) {
			event.preventDefault();
			event.stopPropagation();
			closeSortProperties(true);
			return;
		}
		const section = event.target.dataset.viewPropertySearch;
		if (section && ['ArrowDown', 'Enter'].includes(event.key)) {
			const first = $('#view-' + section + '-properties [data-add-view-property]');
			if (!first) return;
			event.preventDefault();
			if (event.key === 'Enter') first.click();
			else first.focus();
		}
	});
}

const calendarTypes = ['date', 'datetime', 'date_or_datetime'];
const chartLabelTypes = ['select', 'text', 'bool'];
const chartNumberTypes = ['number', 'int'];
function viewCreationFields(layout) {
	const types =
		layout === 'board'
			? ['select']
			: layout === 'chart'
				? [...calendarTypes, ...chartLabelTypes, ...chartNumberTypes]
				: calendarTypes;
	return columns.filter((column) => types.includes(column.type));
}

/** Greys a choice the table has no column for, and says which column it needs. */
function needsColumn(option, needs) {
	option.dataset.label ??= option.textContent;
	option.disabled = Boolean(needs);
	option.textContent = option.dataset.label + (needs ? ' (needs ' + needs + ')' : '');
}
let viewBeingRenamed = null;
function openViewCreator(anchor, rename = null) {
	const panel = $('#add-view-dialog');
	if (!activeTableId || viewCreationError || panel.open || writingOrEditing()) return;
	const form = $('#add-view-form');
	form.reset();
	viewBeingRenamed = rename;
	$('#add-view-title').textContent = rename ? 'Rename view' : 'New view';
	form.querySelector('[type=submit]').textContent = rename ? 'Save name' : 'Create view';
	form.elements.layout.closest('label').hidden = Boolean(rename);
	form.elements.name.value = rename?.name ?? '';
	for (const [layout, needs] of [
		['board', 'a select column'],
		['calendar', 'a date column'],
		['chart', 'a date, label or number column']
	])
		needsColumn(
			form.elements.layout.querySelector('[value=' + layout + ']'),
			viewCreationFields(layout).length ? '' : needs
		);
	$('#new-view-field-label').hidden = true;
	$('#new-view-end-label').hidden = true;
	$('#new-view-chart').hidden = true;
	$('#add-view-error').hidden = true;
	showCreationPopover(panel, anchor);
	form.elements.name.focus({ preventScroll: true });
	if (rename) form.elements.name.select();
}

function installViewCreator() {
	const panel = $('#add-view-dialog');
	const form = $('#add-view-form');
	const fields = form.querySelector('fieldset');
	const { layout, field, endField, name, bucket, measure, valueField, seriesField, chartKind } =
		form.elements;
	function updateChartFields() {
		const start = columns.find((column) => column.id === field.value);
		bucket.closest('label').hidden = !calendarTypes.includes(start?.type);
		$('#new-view-value-label').hidden = measure.value === 'count';
	}
	measure.addEventListener('change', updateChartFields);
	function updateEndFields() {
		updateChartFields();
		$('#new-view-end-label').hidden = layout.value !== 'calendar';
		const start = columns.find((column) => column.id === field.value);
		endField.replaceChildren(
			new Option('None', ''),
			...viewCreationFields('calendar')
				.filter((column) => column.id !== start?.id && column.type === start?.type)
				.map((column) => new Option(column.label, column.id))
		);
	}
	field.addEventListener('change', updateEndFields);
	layout.addEventListener('change', () => {
		const label = $('#new-view-field-label');
		label.hidden = !['board', 'calendar', 'chart'].includes(layout.value);
		$('#new-view-chart').hidden = layout.value !== 'chart';
		if (layout.value === 'chart') {
			const numbers = columns.filter((column) => chartNumberTypes.includes(column.type));
			valueField.replaceChildren(...numbers.map((column) => new Option(column.label, column.id)));
			for (const option of measure.options)
				needsColumn(option, option.value !== 'count' && !numbers.length ? 'a number column' : '');
			seriesField.replaceChildren(
				new Option('None', ''),
				...columns
					.filter((column) => chartLabelTypes.includes(column.type))
					.map((column) => new Option(column.label, column.id))
			);
		}
		if (!label.hidden) {
			const fieldLabel =
				{ board: 'Group by', chart: 'Horizontal axis' }[layout.value] ?? 'Date column';
			label.firstElementChild.textContent = fieldLabel;
			field.setAttribute('aria-label', fieldLabel);
			field.replaceChildren(
				...viewCreationFields(layout.value).map((column) => new Option(column.label, column.id))
			);
		}
		updateEndFields();
	});
	$('#cancel-add-view').addEventListener('click', () => panel.close());
	panel.addEventListener('cancel', (event) => {
		if (fields.disabled) event.preventDefault();
	});
	panel.addEventListener('close', () => setTimeout(flushDeferredRefresh, 0));
	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		if (fields.disabled || viewCreationError || !activeTableId) return;
		const table = activeTableId;
		const error = $('#add-view-error');
		fields.disabled = true;
		error.hidden = true;
		const rename = viewBeingRenamed;
		const selected = currentView()?.id ?? current;
		let id;
		try {
			id = rename
				? await backend.renameView(table, rename.id, rename.revision, name.value)
				: await backend.createView(table, {
						name: name.value,
						kind: layout.value,
						field: field.value,
						endField: endField.value,
						chart: {
							bucket: bucket.value,
							measure: measure.value,
							valueField: valueField.value,
							seriesField: seriesField.value,
							chartKind: chartKind.value
						}
					});
		} catch (failure) {
			error.textContent =
				failure?.violations?.map((violation) => violation.message).join(' ') ||
				failure?.message ||
				String(failure);
			error.hidden = false;
		} finally {
			fields.disabled = false;
		}
		if (!id) return;
		panel.close();
		deferredRefresh = false;
		if (await openLocalTable(table, rename ? selected : id, { refresh: Boolean(rename) })) {
			const tab = $('#toolbar [data-view-id="' + CSS.escape(id) + '"]');
			tab?.focus({ preventScroll: true });
			tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			announce(rename ? 'View renamed' : 'View created');
		}
	});
}

function openViewTabMenu(tab) {
	if (!tab) return false;
	const view = views.find((entry) => viewIdentity(entry) === tab.dataset.viewId);
	if (!view) return false;
	const visibility =
		view.type === 'chart' ? '' : visibilityItem('data-view="' + esc(view.name) + '"');
	const saved = Boolean(view.revision);
	const editIcon =
		saved && hasViewIcons
			? item(
					'view-icon-settings',
					'Open icon in Soma',
					'open',
					'data-icon-record="' + esc(view.iconRecord) + '"'
				)
			: '';
	const editable = saved && !viewCreationError;
	const isDefault = view.id === defaultViewId;
	const makeDefault = editable
		? action(
				'default-view',
				'',
				icon('home') +
					(isDefault
						? 'Default view<span class="tick">' + icon('check') + '</span>'
						: 'Make default view'),
				'option',
				'data-saved-view="' + esc(view.id) + '"' + (isDefault ? ' disabled' : ''),
				isDefault ? 'This table opens on this view' : 'Open this table on this view'
			)
		: '';
	const rename = !editable
		? ''
		: item('rename-view', 'Rename view', 'pencil', 'data-saved-view="' + esc(view.id) + '"');
	const trash = !editable
		? ''
		: item(
				'delete-view',
				'Delete view',
				'trash',
				'data-saved-view="' + esc(view.id) + '"',
				'danger'
			);
	const markup = visibility + makeDefault + rename + editIcon + trash;
	if (!markup) return false;
	showMenu(tab, markup, 'button');
	return true;
}

async function makeDefaultView(id) {
	const view = views.find((entry) => entry.id === id);
	if (!view || pendingWrites) return;
	const table = activeTableId;
	pendingWrites++;
	clearWriteError();
	try {
		await backend.setDefaultView(table, id);
		if (activeTableId === table) defaultViewId = id;
		announce(view.name + ' is now the default view.');
	} catch (error) {
		showWriteError(
			error?.violations?.map((violation) => violation.message).join(' ') ||
				error?.message ||
				'Could not change the default view.'
		);
	} finally {
		pendingWrites--;
		flushDeferredRefresh();
	}
}

async function removeView(id) {
	const view = views.find((entry) => entry.id === id);
	if (
		!view?.revision ||
		viewCreationError ||
		pendingWrites ||
		inlineEdit ||
		finishInlineRecord ||
		recordTitleDraft ||
		newRecord
	)
		return;
	const table = activeTableId;
	const selected = currentView()?.id ?? current;
	pendingWrites++;
	clearWriteError();
	let saved = false;
	try {
		await backend.deleteView(view.id, view.revision);
		saved = true;
	} catch (error) {
		showWriteError(
			error?.violations?.map((violation) => violation.message).join(' ') ||
				error?.message ||
				'Could not delete the view.'
		);
		return;
	} finally {
		pendingWrites--;
		if (!saved) flushDeferredRefresh();
	}
	deferredRefresh = false;
	if (await openLocalTable(table, selected, { refresh: true, track: false })) {
		recordNavigation(true);
		$('#toolbar [aria-selected=true]')?.focus({ preventScroll: true });
		announce(view.name + ' deleted.');
	}
}

function installViewTabMenu() {
	const toolbar = $('#toolbar');
	toolbar.addEventListener('contextmenu', (event) => {
		if (openViewTabMenu(event.target.closest('[role=tab][data-view-id]'))) event.preventDefault();
	});
	toolbar.addEventListener('keydown', (event) => {
		if (
			(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) &&
			openViewTabMenu(event.target.closest('[role=tab][data-view-id]'))
		)
			event.preventDefault();
	});
}

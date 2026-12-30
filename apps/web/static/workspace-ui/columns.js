const columnButton = (id) => $('#database .head-cell[data-field="' + CSS.escape(id) + '"]');
let describedColumn = null;

function hintMark(label, text, symbol) {
	return (
		'<span class="hint-mark" role="img" aria-label="' +
		esc(label + '. ' + text) +
		'" data-hint-label="' +
		esc(label) +
		'" data-hint="' +
		esc(text) +
		'">' +
		icon(symbol) +
		'</span>'
	);
}
const readOnlyMark = (reason) => hintMark('Read only', reason, 'pencil-off');
const tableTitle = (id) => tableEntries.find((table) => table.id === id)?.title ?? id;
/** The tables a SQL view reads, and the views that read this table. */
function linkedTables(table) {
	return {
		sources: table?.sources ?? [],
		users: tableEntries.filter(({ sources }) => sources?.includes(table?.id)).map(({ id }) => id)
	};
}
function viewMark(table) {
	if (!table?.sqlView) return '';
	const names = (table.sources ?? []).map(tableTitle).join(', ');
	return hintMark(
		'SQL view',
		'It holds no data of its own.' + (names ? ' It reads ' + names + '.' : ''),
		'table-shortcut'
	);
}
function linkedTablesButton(table) {
	const { sources, users } = linkedTables(table);
	const text = [
		sources.length ? 'Reads from ' + sources.map(tableTitle).join(', ') + '.' : '',
		users.length ? 'Used by ' + users.map(tableTitle).join(', ') + '.' : ''
	]
		.filter(Boolean)
		.join(' ');
	return text
		? action(
				'linked-tables',
				'Linked tables',
				icon('link'),
				'tool',
				'aria-haspopup="dialog" aria-controls="menu" aria-expanded="false" data-hint-label="Linked tables" data-hint="' +
					esc(text) +
					'"',
				''
			)
		: '';
}
function linkedTablesMenu(table) {
	const { sources, users } = linkedTables(table);
	const list = (label, ids) =>
		ids.length
			? menuLabel(label) +
				ids
					.map((id) => {
						const entry = tableEntries.find((other) => other.id === id);
						return item(
							'open-table',
							'<span>' + esc(tableTitle(id)) + '</span>',
							entry?.sqlView ? 'table-shortcut' : 'table',
							entry ? 'data-table="' + esc(id) + '"' : 'disabled'
						);
					})
					.join('')
			: '';
	return list('Reads from', sources) + list('Used by', users);
}
function tableMark(table) {
	return table?.readOnly
		? readOnlyMark(
				table.sqlView
					? 'This SQL view shows calculated results. Edit the source records to update them.'
					: 'This table is read only.'
			)
		: '';
}
function columnMark(col) {
	if (!writable || !col.readOnly) return '';
	return readOnlyMark(
		col.system
			? 'Soma keeps this value itself.'
			: col.derived
				? 'This value is calculated from other data. Edit the source values to change it.'
				: 'This column cannot be edited directly.'
	);
}
function columnInfoMarkup(col) {
	return columnDescription(col)
		? '<span class="column-info" data-column-info aria-hidden="true">' + icon('info') + '</span>'
		: '';
}
function hideColumnDescription() {
	const tip = $('#column-tooltip');
	if (!tip || tip.hidden) return;
	tip.hidden = true;
	describedColumn?.removeAttribute('aria-describedby');
	describedColumn = null;
}
function showColumnDescription(button) {
	if (drag || !$('#menu').hidden) return;
	const col = columns.find((item) => item.id === button.dataset.field);
	const description = col && columnDescription(col);
	if (!description) return;
	showPropertyHint(button, col.label, description);
}
function showPropertyHint(button, label, description) {
	hideColumnDescription();
	const tip = $('#column-tooltip');
	tip.firstElementChild.textContent = label;
	tip.lastElementChild.textContent = description;
	tip.hidden = false;
	const rect = (button.closest('th') ?? button).getBoundingClientRect();
	const gap = 6,
		gutter = 8;
	const above = rect.top - tip.offsetHeight - gap;
	const top = above >= gutter ? above : rect.bottom + gap;
	tip.style.left =
		Math.max(gutter, Math.min(rect.left, innerWidth - tip.offsetWidth - gutter)) + 'px';
	tip.style.top = Math.max(gutter, Math.min(top, innerHeight - tip.offsetHeight - gutter)) + 'px';
	button.setAttribute('aria-describedby', tip.id);
	describedColumn = button;
}
const columnDescription = (col) => col.description ?? '';
const describable = (col) =>
	writable && !col.system && Boolean(col.source) && Boolean(backend.saveColumnDescription);
// Notion-style: the info button reveals the description, editable where the table is.
function toggleColumnDescription(button, col) {
	const open = $('#column-description');
	button.setAttribute('aria-expanded', String(!open));
	if (open) return open.remove();
	const description = columnDescription(col) ?? '';
	button
		.closest('.column-menu-head')
		.insertAdjacentHTML(
			'afterend',
			describable(col)
				? '<textarea id="column-description" rows="1" placeholder="Add a description…" aria-label="' +
						esc(col.label) +
						' description">' +
						esc(description) +
						'</textarea>'
				: '<p id="column-description" class="column-catalog-description">' +
						esc(description) +
						'</p>'
		);
	const input = $('#column-description');
	if (input.tagName !== 'TEXTAREA') return;
	const fit = () => {
		input.style.height = 'auto';
		input.style.height = input.scrollHeight + 'px';
	};
	fit();
	input.focus();
	input.setSelectionRange(input.value.length, input.value.length);
	let saving = false;
	const save = async () => {
		const value = input.value.trim();
		if (saving) return false;
		if (value === description.trim()) return true;
		saving = input.readOnly = true;
		input.removeAttribute('aria-invalid');
		input.nextElementSibling?.remove();
		try {
			await backend.saveColumnDescription(activeTableId, col.source, value);
			col.description = value || undefined;
			database();
			announce('Column description saved.');
			return true;
		} catch (error) {
			input.setAttribute('aria-invalid', 'true');
			input.insertAdjacentHTML(
				'afterend',
				'<p class="catalog-error" role="alert">' + esc(error?.message || String(error)) + '</p>'
			);
		} finally {
			saving = input.readOnly = false;
		}
	};
	input.addEventListener('input', fit);
	input.addEventListener('blur', save);
	input.addEventListener('keydown', (event) => {
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault();
			void save().then((saved) => saved && closeMenu());
		} else if (event.key === 'Escape') {
			event.stopPropagation();
			input.value = description;
			closeMenu();
		}
	});
}
function columnEditorMarkup(col) {
	const description = columnDescription(col);
	const choices = options[col.id] ?? [];
	const details = choices.length
		? '<div class="catalog-options">' +
			choices.map(([value]) => badge(col.id, value)).join(' ') +
			'</div>'
		: '';
	return (
		'<div class="column-menu-head"><span class="column-menu-icon">' +
		propIcon(col) +
		'</span><span class="column-menu-name"><span>' +
		esc(col.label) +
		'</span>' +
		(description || describable(col)
			? action(
					'column-description',
					description ? 'Show description' : 'Add a description',
					icon('info'),
					'column-description-toggle',
					'data-field="' + esc(col.id) + '" aria-expanded="false"'
				)
			: '') +
		'</span></div>' +
		(details ? '<div class="column-menu-details">' + details + '</div>' : '')
	);
}
function installColumnEditor() {
	installPropertyCreator();
	for (const eventName of ['pointerover', 'focusin'])
		document.addEventListener(eventName, (event) => {
			const mark =
				event.target.closest('[data-hint]') ??
				(eventName === 'focusin' &&
					event.target.matches('button:focus-visible') &&
					event.target.querySelector('[data-hint]'));
			if (mark && !drag && $('#menu').hidden)
				showPropertyHint(
					eventName === 'focusin' ? event.target : mark,
					mark.dataset.hintLabel,
					mark.dataset.hint
				);
		});
	for (const eventName of ['pointerout', 'focusout'])
		document.addEventListener(eventName, (event) => {
			if (
				describedColumn &&
				(eventName === 'focusout'
					? event.target === describedColumn
					: describedColumn.matches('[data-hint]') && event.target.contains(describedColumn))
			)
				hideColumnDescription();
		});
	const database = $('#database');
	database.addEventListener('pointerover', (event) => {
		const info = event.target.closest('[data-column-info]');
		if (info && !info.contains(event.relatedTarget))
			showColumnDescription(info.closest('.head-cell'));
	});
	database.addEventListener('pointerout', (event) => {
		const info = event.target.closest('[data-column-info]');
		if (info && !info.contains(event.relatedTarget)) hideColumnDescription();
	});
	window.addEventListener('blur', hideColumnDescription);
}

function showCreationPopover(panel, anchor) {
	const rect = anchor.getBoundingClientRect();
	panel.style.maxHeight = '';
	panel.showModal();
	const gutter = 8;
	const below = rect.bottom + 6;
	const top =
		below + panel.offsetHeight <= innerHeight - gutter ? below : rect.top - panel.offsetHeight - 6;
	panel.style.left =
		Math.max(gutter, Math.min(rect.left, innerWidth - panel.offsetWidth - gutter)) + 'px';
	const panelTop = Math.max(gutter, top);
	panel.style.top = panelTop + 'px';
	panel.style.maxHeight = 'calc(100dvh - ' + (panelTop + gutter) + 'px)';
}

function openPropertyCreator(anchor) {
	if (!activeTableId || !writable || !backend?.addProperty) return;
	const panel = $('#add-property-dialog');
	if (panel.open) return;
	const form = $('#add-property-form');
	form.reset();
	form.elements.type.dispatchEvent(new Event('change'));
	$('#add-property-error').hidden = true;
	closeMenu();
	hideColumnDescription();
	showCreationPopover(panel, anchor);
	form.elements.name.focus({ preventScroll: true });
}

function installPropertyCreator() {
	const panel = $('#add-property-dialog');
	const form = $('#add-property-form');
	const type = form.elements.type;
	const fields = form.querySelector('fieldset');
	const error = $('#add-property-error');
	const trigger = $('#property-type-trigger');
	const picker = $('#property-type-picker');
	const search = picker.querySelector('input');
	const results = $('#property-type-results');
	$('#property-type-search-icon').innerHTML = icon('search');

	function closeTypes() {
		picker.hidden = true;
		trigger.setAttribute('aria-expanded', 'false');
	}
	function renderTypes() {
		const term = search.value.trim().toLowerCase();
		const matches = Array.from(type.options).filter((option) =>
			option.textContent.toLowerCase().includes(term)
		);
		results.innerHTML = matches.length
			? matches
					.map(
						(option) =>
							'<button type="button" class="property-type-option" data-type="' +
							esc(option.value) +
							'" aria-pressed="' +
							option.selected +
							'">' +
							propIcon({ type: option.value }) +
							'<span>' +
							esc(option.textContent) +
							'</span>' +
							(option.selected ? icon('check') : '') +
							'</button>'
					)
					.join('')
			: '<p class="muted">No matching types</p>';
	}
	type.addEventListener('change', () => {
		closeTypes();
		const label = type.selectedOptions[0].textContent;
		trigger.setAttribute('aria-label', 'Column type: ' + label);
		trigger.innerHTML =
			propIcon({ type: type.value }) + '<span>' + esc(label) + '</span>' + icon('right');
		$('#new-property-options').hidden = !['select', 'multi_select'].includes(type.value);
	});
	trigger.addEventListener('click', () => {
		if (!picker.hidden) {
			closeTypes();
			return;
		}
		search.value = '';
		renderTypes();
		picker.hidden = false;
		trigger.setAttribute('aria-expanded', 'true');
		search.focus({ preventScroll: true });
	});
	search.addEventListener('input', renderTypes);
	search.addEventListener('keydown', (event) => {
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			results.querySelector('button')?.focus();
		} else if (event.key === 'Enter') {
			event.preventDefault();
			results.querySelector('button')?.click();
		}
	});
	results.addEventListener('click', (event) => {
		const choice = event.target.closest('[data-type]');
		if (!choice) return;
		type.value = choice.dataset.type;
		type.dispatchEvent(new Event('change'));
		trigger.focus({ preventScroll: true });
	});
	$('#cancel-add-property').addEventListener('click', () => panel.close());
	panel.addEventListener('cancel', (event) => {
		if (!picker.hidden) {
			event.preventDefault();
			closeTypes();
			trigger.focus({ preventScroll: true });
		} else if (fields.disabled) event.preventDefault();
	});
	panel.addEventListener('close', () => setTimeout(flushDeferredRefresh, 0));
	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		if (fields.disabled || !writable || !activeTableId) return;
		const table = activeTableId;
		const view = currentView()?.id ?? current;
		fields.disabled = true;
		error.hidden = true;
		let id;
		try {
			id = await backend.addProperty(table, {
				name: form.elements.name.value,
				description: form.elements.description.value,
				type: type.value,
				options: form.elements.options.value
			});
		} catch (failure) {
			error.textContent = failure?.message ?? String(failure);
			error.hidden = false;
		} finally {
			fields.disabled = false;
		}
		if (!id) return;
		panel.close();
		if (activeTableId !== table) return;
		deferredRefresh = false;
		if (await openLocalTable(table, view, { refresh: true, track: false })) {
			const button = columnButton(id);
			button?.focus({ preventScroll: true });
			button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			announce('Column added');
		}
	});
}

const visibilityItem = (target) =>
	action(
		'property-visibility',
		'Column visibility',
		icon('eye') + 'Column visibility<span class="tick">' + icon('right') + '</span>',
		'option',
		target
	);
function showVisibilityList(anchor) {
	showMenu(anchor, visibilityList(), '[data-action=toggle-column]');
}
/** Visibility belongs to a view, so asking for it on another view's tab opens that view first. */
async function openPropertyVisibility({ field, view }) {
	if (field) {
		const button = columnButton(field);
		showVisibilityList(button);
		$('#menu').dataset.column = field;
		button.setAttribute('aria-expanded', 'true');
		return;
	}
	await changeView(view);
	if (current === view) showVisibilityList($('#toolbar [aria-selected=true]'));
}
/** A redraw replaces the header the list hangs from, or hides it. */
function followVisibilityAnchor() {
	if (!menuAnchor.isConnected)
		menuAnchor =
			columnButton($('#menu').dataset.column ?? '') ?? $('#toolbar [aria-selected=true]');
}
function visibilityList() {
	return (
		menuLabel('Column visibility') +
		'<div class="property-order">' +
		gridColumns(true)
			.filter((c) => !c.secondary || currentView()?.showSecondary)
			.map((c) => {
				const hidden = hiddenColumns.has(c.id),
					fixed = c.id === 'name' || c.actionId;
				const label = esc(c.label);
				const content =
					propIcon(c) +
					'<span class="visibility-label">' +
					label +
					'</span><span class="tick">' +
					icon(hidden ? 'eye-off' : 'eye') +
					'</span>';
				return (
					'<div class="order-item' +
					(hidden ? ' is-hidden' : '') +
					'"><button type="button" aria-label="Move ' +
					label +
					'" title="Drag to reorder or use the arrow keys" data-grip="' +
					esc(c.id) +
					'">' +
					icon('grip') +
					'</button>' +
					(fixed
						? '<span class="option" title="Always visible">' + content + '</span>'
						: action(
								'toggle-column',
								(hidden ? 'Show ' : 'Hide ') + c.label,
								content,
								'option',
								'data-field="' + esc(c.id) + '"'
							)) +
					'</div>'
				);
			})
			.join('') +
		'</div>'
	);
}
function installPropertyOrder() {
	const menu = $('#menu');
	let state;
	function commit(items, from, to) {
		const id = items[from].querySelector('[data-grip]').dataset.grip;
		moveGridColumn(id, items[to].querySelector('[data-grip]').dataset.grip, to > from);
		database();
		menu.innerHTML = visibilityList();
		followVisibilityAnchor();
		menu.querySelectorAll('[data-grip]')[to].focus();
	}
	menu.addEventListener('pointerdown', (e) => {
		const handle = e.target.closest('[data-grip]');
		if (!handle || state || e.button !== 0 || !e.isPrimary) return;
		e.preventDefault();
		const item = handle.parentElement,
			items = [...item.parentElement.children],
			from = items.indexOf(item);
		state = {
			handle,
			items,
			from,
			to: from,
			item,
			y: e.clientY,
			height: item.offsetHeight,
			scroll: menu.scrollTop,
			pointer: e.pointerId
		};
		handle.setPointerCapture(e.pointerId);
	});
	menu.addEventListener('pointermove', (e) => {
		const s = state;
		if (!s || s.pointer !== e.pointerId) return;
		const delta = e.clientY - s.y + menu.scrollTop - s.scroll;
		if (!s.active && Math.abs(delta) < 3) return;
		s.active = true;
		s.item.classList.add('lifting');
		const n = s.items.length - 1;
		const offset = Math.max(-s.from * s.height, Math.min((n - s.from) * s.height, delta));
		s.to = s.from + Math.round(offset / s.height);
		s.items.forEach((item, i) => {
			const y =
				i === s.from
					? offset
					: i >= s.to && i < s.from
						? s.height
						: i <= s.to && i > s.from
							? -s.height
							: 0;
			item.style.transform = 'translateY(' + y + 'px)';
		});
	});
	function finish(cancel) {
		const s = state;
		if (!s) return;
		state = null;
		if (s.handle.hasPointerCapture(s.pointer)) s.handle.releasePointerCapture(s.pointer);
		s.items.forEach((item) => item.style.removeProperty('transform'));
		s.item.classList.remove('lifting');
		if (!cancel && s.handle.isConnected && s.active && s.from !== s.to)
			commit(s.items, s.from, s.to);
	}
	menu.addEventListener('pointerup', (e) => {
		if (e.pointerId === state?.pointer) finish(false);
	});
	menu.addEventListener('lostpointercapture', () => finish(true));
	menu.addEventListener('pointercancel', () => finish(true));
	window.addEventListener('blur', () => finish(true));
	window.addEventListener(
		'keydown',
		(e) => {
			if (state && e.key === 'Escape') {
				e.preventDefault();
				e.stopImmediatePropagation();
				finish(true);
				return;
			}
			const h = e.target.closest?.('#menu [data-grip]');
			if (!h || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
			e.preventDefault();
			e.stopImmediatePropagation();
			const items = [...h.parentElement.parentElement.children],
				i = items.indexOf(h.parentElement),
				j = i + (e.key === 'ArrowUp' ? -1 : 1);
			if (items[j]) commit(items, i, j);
		},
		true
	);
}

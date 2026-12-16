const columnButton = (id) => $('#database .head-cell[data-field="' + CSS.escape(id) + '"]');
let describedColumn = null;

function readOnlyMark(reason) {
	return (
		'<span class="read-only-mark" role="img" aria-label="Read only. ' +
		esc(reason) +
		'" data-read-only="' +
		esc(reason) +
		'">' +
		icon('pencil-off') +
		'</span>'
	);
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
		col.derived
			? 'This value is calculated from other data. Edit the source values to change it.'
			: 'This property cannot be edited directly.'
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
function columnEditorMarkup(col) {
	const description = columnDescription(col);
	const choices = options[col.id] ?? [];
	const details =
		(description ? '<p class="column-catalog-description">' + esc(description) + '</p>' : '') +
		(choices.length
			? '<div class="catalog-options">' +
				choices.map(([value]) => badge(col.id, value)).join(' ') +
				'</div>'
			: '');
	return (
		menuLabel(esc(col.label)) +
		(details ? '<div class="column-menu-details">' + details + '</div>' : '')
	);
}
function installColumnEditor() {
	installPropertyCreator();
	for (const eventName of ['pointerover', 'focusin'])
		document.addEventListener(eventName, (event) => {
			const mark =
				event.target.closest('[data-read-only]') ??
				(eventName === 'focusin' &&
					event.target.matches('button:focus-visible') &&
					event.target.querySelector('[data-read-only]'));
			if (mark && !drag && $('#menu').hidden)
				showPropertyHint(
					eventName === 'focusin' ? event.target : mark,
					'Read only',
					mark.dataset.readOnly
				);
		});
	for (const eventName of ['pointerout', 'focusout'])
		document.addEventListener(eventName, (event) => {
			if (
				describedColumn &&
				(eventName === 'focusout'
					? event.target === describedColumn
					: describedColumn.matches('[data-read-only]') && event.target.contains(describedColumn))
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
		trigger.setAttribute('aria-label', 'Property type: ' + label);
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

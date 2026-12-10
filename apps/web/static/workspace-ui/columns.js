const columnButton = (id) => $('#database .head-cell[data-field="' + CSS.escape(id) + '"]');
let describedColumn = null;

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
	hideColumnDescription();
	const tip = $('#column-tooltip');
	tip.firstElementChild.textContent = col.label;
	tip.lastElementChild.textContent = description;
	tip.hidden = false;
	const rect = button.closest('th').getBoundingClientRect();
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

function openPropertyCreator(anchor) {
	if (!activeTableId || !writable || !backend?.addProperty) return;
	const panel = $('#add-property-dialog');
	if (panel.open) return;
	const form = $('#add-property-form');
	form.reset();
	$('#new-property-options').hidden = true;
	$('#add-property-error').hidden = true;
	closeMenu();
	hideColumnDescription();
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
	form.elements.name.focus({ preventScroll: true });
}

function installPropertyCreator() {
	const panel = $('#add-property-dialog');
	const form = $('#add-property-form');
	const type = form.elements.type;
	const fields = form.querySelector('fieldset');
	const error = $('#add-property-error');
	type.addEventListener('change', () => {
		$('#new-property-options').hidden = !['select', 'multi_select'].includes(type.value);
	});
	$('#cancel-add-property').addEventListener('click', () => panel.close());
	panel.addEventListener('cancel', (event) => {
		if (fields.disabled) event.preventDefault();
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

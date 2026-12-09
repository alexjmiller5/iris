function titleCell(edit, { name, action, idAttribute, id }) {
	const label = 'Open ' + esc(name || 'Untitled');
	return `<div class="title-cell">${edit}<button type="button" class="title-cell-open" data-action="${action}" ${idAttribute}="${esc(id)}" aria-label="${label}" title="${label}">${icon('open')}<span>Open</span></button></div>`;
}

function updateTitleOpen(button, name) {
	if (!button) return;
	button.title = 'Open ' + (name || 'Untitled');
	button.setAttribute('aria-label', button.title);
}

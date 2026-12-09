let finishInlineRecord = null;
function openInlineRecord(button) {
	if (!canCreate()) return;
	const grid = $('#database');
	const existing = grid.querySelector('[data-inline-title]');
	if (existing) {
		existing.focus();
		return;
	}
	const title =
		'<input class="inline-record-title" data-inline-title aria-label="New page title" autocomplete="off" placeholder="Type a name…">';
	const footer = button.closest('tr');
	const lane = button.closest('[data-lane]');
	const host = document.createElement(footer ? 'tr' : 'div');
	host.className = footer ? 'inline-record-row' : 'inline-record-card card';
	if (footer) {
		host.innerHTML =
			'<td class="selection-cell"></td>' +
			gridColumns()
				.map(
					(col) =>
						'<td data-col="' + esc(col.id) + '">' + (col.id === 'name' ? title : '') + '</td>'
				)
				.join('') +
			'<td></td>';
		footer.before(host);
	} else {
		host.innerHTML = title;
		lane.insertBefore(host, button);
	}
	const input = host.querySelector('[data-inline-title]');
	const id = crypto.randomUUID();
	let pending = false;
	let failed = false;
	finishInlineRecord = async (cancel = false, focus = false) => {
		if (pending) return;
		const name = input.value.trim();
		if (!cancel && name) {
			pending = true;
			input.readOnly = true;
			const row = { id, name };
			if (button.dataset.groupField && button.dataset.groupValue)
				row[button.dataset.groupField] = button.dataset.groupValue;
			if (!(await persistRow(row))) {
				input.readOnly = false;
				pending = false;
				failed = true;
				input.setAttribute('aria-invalid', 'true');
				return;
			}
			const displayed = footer ? displayRows() : [];
			const last = displayed.at(-1);
			rows.splice(last ? rows.indexOf(last) + 1 : rows.length, 0, row);
			if (footer && displayed.length === loadedRowLimit) loadedRowLimit++;
			finishInlineRecord = null;
			host.remove();
			database();
			announceNewRecord(row, grid.querySelector('.footer-new'));
			if (focus)
				grid
					.querySelector(
						'[data-action=cell][data-row="' +
							CSS.escape(id) +
							'"][data-field=name],.card[data-row="' +
							CSS.escape(id) +
							'"]'
					)
					?.focus({ preventScroll: true });
		} else {
			finishInlineRecord = null;
			host.remove();
			clearWriteError();
			if (focus) button.focus({ preventScroll: true });
		}
		flushDeferredRefresh();
	};
	host.addEventListener('keydown', (event) => {
		if (event.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return;
		event.preventDefault();
		event.stopPropagation();
		void finishInlineRecord?.(event.key === 'Escape', true);
	});
	input.addEventListener('input', () => {
		failed = false;
		input.removeAttribute('aria-invalid');
	});
	host.addEventListener('focusout', () => {
		if (!failed) void finishInlineRecord?.();
	});
	input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	input.focus({ preventScroll: true });
}

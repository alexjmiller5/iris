function resourceCell(col, row) {
	const values = propertyList(row[col.id]).filter((value) => value && typeof value.id === 'string');
	const attrs = 'data-field="' + esc(col.id) + '" data-row="' + esc(row.id) + '"';
	const items = values.map(({ id, title }) =>
		action(
			'resource',
			title,
			icon('file') + '<span class="cell-text">' + esc(title) + '</span>',
			'file-property',
			attrs + ' data-value="' + esc(id) + '"'
		)
	);
	const add =
		writable && !col.readOnly && row !== newRecord
			? action('add-resource', 'Add to ' + col.label, icon('plus'), 'file-add', attrs)
			: '';
	return (
		'<div class="file-cell"><div class="file-list">' + items.join('') + '</div>' + add + '</div>'
	);
}

async function openResource(anchor, row, column, id) {
	const dialog = $('#resource-dialog');
	if (dialog.open || !backend?.getResource) return;
	const form = $('#resource-form');
	const fields = form.querySelector('fieldset');
	const error = $('#resource-error');
	const save = $('#resource-save');
	const remove = $('#resource-remove');
	const documentMode = column.type === 'document';
	const editable = writable && !column.readOnly;
	const args = [activeTableId, row.id, column.id];
	let draft = crypto.randomUUID().replaceAll('-', '');
	form.elements.upload.onchange = () => {
		draft = crypto.randomUUID().replaceAll('-', '');
	};
	dialog.oncancel = (event) => {
		if (fields.disabled) event.preventDefault();
	};
	const showError = (cause) => {
		error.hidden = false;
		error.textContent = cause instanceof Error ? cause.message : String(cause);
	};
	form.reset();
	error.hidden = true;
	$('#resource-document').hidden = !documentMode;
	$('#resource-upload').hidden = documentMode || Boolean(id);
	$('#resource-picker').hidden = Boolean(id) || !editable;
	$('#resource-results').replaceChildren();
	$('#resource-heading').textContent = documentMode
		? id
			? 'Markdown document'
			: 'New document'
		: id
			? 'File'
			: 'Add a file';
	form.elements.title.readOnly = !editable;
	form.elements.body.readOnly = !editable;
	remove.hidden = !id || !editable;
	save.hidden = documentMode && !editable;
	save.textContent = documentMode ? 'Save document' : id ? 'Download' : 'Upload file';
	fields.disabled = Boolean(id);
	dialog.showModal();
	$('#resource-close').onclick = () => dialog.close();
	dialog.onclose = () => {
		form.onsubmit = null;
		form.elements.search.oninput = null;
		form.elements.upload.onchange = null;
		remove.onclick = null;
		if (anchor.isConnected) anchor.focus({ preventScroll: true });
		setTimeout(flushDeferredRefresh, 0);
	};
	let record;
	let requestVersion = 0;
	try {
		if (id) {
			record = await backend.getResource(...args, id);
			if (!dialog.open) return;
			$('#resource-heading').textContent = String(record.title);
			if (documentMode) {
				form.elements.title.value = record.title ?? '';
				form.elements.body.value = record.body ?? '';
			}
		}
	} catch (cause) {
		if (dialog.open) {
			showError(cause);
			save.hidden = true;
			remove.hidden = true;
		}
		return;
	} finally {
		fields.disabled = false;
	}
	const execute = async (work, changed = true) => {
		if (!dialog.open || fields.disabled) return;
		fields.disabled = true;
		error.hidden = true;
		try {
			await work();
			dialog.close();
			if (changed) window.irisWorkspaceRefresh?.();
		} catch (cause) {
			if (dialog.open) showError(cause);
		} finally {
			fields.disabled = false;
		}
	};
	remove.onclick = () => void execute(() => backend.resourceMembership(...args, id, false));
	form.onsubmit = (event) => {
		event.preventDefault();
		if (save.hidden) return;
		void execute(async () => {
			if (documentMode) {
				await backend.saveDocument(
					...args,
					form.elements.title.value,
					form.elements.body.value,
					record ? { id, revision: record.updated_at } : undefined,
					draft
				);
			} else if (id) {
				const file = await backend.downloadResource(...args, id);
				const url = URL.createObjectURL(file.blob);
				const download = document.createElement('a');
				download.href = url;
				download.download = file.name;
				download.click();
				setTimeout(() => URL.revokeObjectURL(url), 1000);
			} else {
				const file = form.elements.upload.files[0];
				if (!file) throw new Error('Choose a file to upload.');
				await backend.uploadResource(...args, file, draft);
			}
		}, documentMode || !id);
	};
	if (!id && editable) {
		const search = async () => {
			const version = ++requestVersion;
			try {
				const results = await backend.availableResources(...args, form.elements.search.value);
				if (version !== requestVersion || !dialog.open) return;
				$('#resource-results').replaceChildren(
					...results.map((result) => {
						const button = document.createElement('button');
						button.type = 'button';
						button.textContent = String(result.title);
						button.onclick = () =>
							void execute(() => backend.resourceMembership(...args, result.id, true));
						return button;
					})
				);
			} catch (cause) {
				if (version === requestVersion && dialog.open) showError(cause);
			}
		};
		form.elements.search.oninput = () => void search();
		void search();
	}
}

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
	const downloadButton = $('#resource-download');
	const documentMode = column.type === 'document';
	const editable = writable && !column.readOnly;
	const args = [activeTableId, row.id, column.id];
	let draft = crypto.randomUUID().replaceAll('-', '');
	form.elements.upload.onchange = form.elements.body.oninput = () => {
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
	form.elements.title.closest('label').hidden = !documentMode;
	downloadButton.hidden = true;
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
	const placeholder = $('#resource-loading');
	placeholder.hidden = !id;
	if (id) placeholder.innerHTML = workspaceSkeleton('Opening file', 3, 1);
	if (id) $('#resource-document').hidden = true;
	fields.disabled = Boolean(id);
	dialog.showModal();
	$('#resource-close').onclick = () => dialog.close();
	dialog.onclose = () => {
		form.onsubmit = null;
		form.elements.search.oninput = null;
		form.elements.upload.onchange = null;
		form.elements.body.oninput = null;
		downloadButton.onclick = null;
		remove.onclick = null;
		if (anchor.isConnected) anchor.focus({ preventScroll: true });
		setTimeout(flushDeferredRefresh, 0);
	};
	let record;
	let markdownBody;
	let requestVersion = 0;
	try {
		if (id) {
			record = await backend.getResource(...args, id);
			if (!dialog.open) return;
			$('#resource-heading').textContent = String(record.title);
			if (documentMode) {
				$('#resource-document').hidden = false;
				form.elements.title.value = record.title ?? '';
				form.elements.body.value = record.body ?? '';
			} else if (/\.(md|markdown)$/i.test(String(record.title))) {
				try {
					const { blob } = await backend.downloadResource(...args, id);
					if (!dialog.open) return;
					markdownBody = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
						await blob.arrayBuffer()
					);
					form.elements.body.value = markdownBody;
					markdownBody = form.elements.body.value;
					$('#resource-document').hidden = false;
					downloadButton.hidden = false;
					save.textContent = 'Save file';
					save.hidden = !editable;
				} catch (cause) {
					// Keep the ordinary download control available when text can't be opened.
					showError(cause);
				}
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
		placeholder.hidden = true;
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
	const downloadFile = async () => {
		const file = await backend.downloadResource(...args, id);
		const url = URL.createObjectURL(file.blob);
		const download = document.createElement('a');
		download.href = url;
		download.download = file.name;
		download.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	};
	downloadButton.onclick = () => void execute(downloadFile, false);
	remove.onclick = () => void execute(() => backend.resourceMembership(...args, id, false));
	form.onsubmit = (event) => {
		event.preventDefault();
		if (save.hidden) return;
		void execute(
			async () => {
				if (documentMode) {
					await backend.saveDocument(
						...args,
						form.elements.title.value,
						form.elements.body.value,
						record ? { id, revision: record.updated_at } : undefined,
						draft
					);
				} else if (markdownBody !== undefined) {
					if (form.elements.body.value !== markdownBody)
						await backend.saveMarkdownResource(
							...args,
							id,
							record.updated_at,
							form.elements.body.value,
							draft
						);
				} else if (id) {
					await downloadFile();
				} else {
					const file = form.elements.upload.files[0];
					if (!file) throw new Error('Choose a file to upload.');
					await backend.uploadResource(...args, file, draft);
				}
			},
			documentMode || markdownBody !== undefined || !id
		);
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

let closeResourceDialog;
/** The open note or file as a stop in the navigation history; null while none is open. */
let openedResource = null;
function resourceCell(col, row, inPeek) {
	const values = propertyList(row[col.id]).filter((value) => value && typeof value.id === 'string');
	const attrs = 'data-field="' + esc(col.id) + '" data-row="' + esc(row.id) + '"';
	const reorder =
		col.ordered &&
		values.length > 1 &&
		pageWritable(inPeek) &&
		!col.readOnly &&
		row !== newRecord &&
		backend?.reorderResources;
	const items = values.map(({ id, title }, index) =>
		action(
			'resource',
			title,
			icon('file') + '<span class="cell-text">' + esc(title) + '</span>',
			'file-property',
			attrs +
				' data-value="' +
				esc(id) +
				'"' +
				(reorder
					? ' draggable="true" data-index="' +
						index +
						'" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"'
					: '')
		)
	);
	const add =
		pageWritable(inPeek) && !col.readOnly && row !== newRecord
			? action('add-resource', 'Add to ' + col.label, icon('plus'), 'file-add', attrs)
			: '';
	return (
		'<div class="file-cell"><div class="file-list"' +
		(reorder
			? ' data-reorder="" ' + attrs + ' title="Drag to reorder, or press Alt with an arrow key"'
			: '') +
		'>' +
		items.join('') +
		'</div>' +
		add +
		'</div>'
	);
}

/** `anchor` gets focus back; a restored note has none when its chip is not on screen. */
async function openResource(anchor, row, column, id, inPeek = Boolean(anchor.closest('#peek'))) {
	const dialog = $('#resource-dialog');
	if (dialog.open || !backend?.getResource) return;
	const form = $('#resource-form');
	const fields = form.querySelector('fieldset');
	const error = $('#resource-error');
	const save = $('#resource-save');
	const discard = $('#resource-discard');
	const remove = $('#resource-remove');
	const downloadButton = $('#resource-download');
	const editorHost = $('#resource-editor');
	const heading = $('#resource-heading');
	const documentMode = column.type === 'document';
	const editable = pageWritable(inPeek) && !column.readOnly;
	const args = [pageTable(inPeek), row.id, column.id];
	const lifetime = new AbortController();
	const current = () => dialog.open && !lifetime.signal.aborted;
	let destroyEditor;
	let saveTimer;
	let saving;
	let body = '';
	let savedBody = '';
	let savedTitle = '';
	let record;
	let markdownFile = false;
	let loading = true;
	let draft = crypto.randomUUID().replaceAll('-', '');
	form.elements.upload.onchange = () => {
		draft = crypto.randomUUID().replaceAll('-', '');
	};
	const showError = (cause) => {
		error.hidden = false;
		error.textContent = cause instanceof Error ? cause.message : String(cause);
	};
	const changed = () =>
		Boolean(record && editable && (documentMode || markdownFile)) &&
		(body !== savedBody || (documentMode && form.elements.title.value !== savedTitle));
	function edit() {
		if (!current() || !changed()) return;
		clearTimeout(saveTimer);
		if (documentMode) saveTimer = setTimeout(() => void persist(), 500);
	}
	function persist() {
		clearTimeout(saveTimer);
		if (saving) return saving;
		if (!changed()) return Promise.resolve(true);
		saving = (async () => {
			try {
				error.hidden = true;
				discard.hidden = true;
				while (current() && changed()) {
					const nextBody = body;
					const title = form.elements.title.value;
					if (documentMode) {
						const saved = await backend.saveDocument(
							...args,
							title,
							nextBody,
							{ id, revision: record.updated_at },
							draft
						);
						record.updated_at = saved.revision;
						savedTitle = title;
						heading.textContent = title.trim();
					} else {
						await backend.saveMarkdownResource(...args, id, record.updated_at, nextBody, draft);
					}
					savedBody = nextBody;
					window.irisWorkspaceRefresh?.();
				}
				return true;
			} catch (cause) {
				discard.hidden = false;
				showError(cause);
				return false;
			}
		})().finally(() => {
			saving = undefined;
		});
		return saving;
	}
	function dismiss(track) {
		dialog.close();
		finish(track);
		return true;
	}
	/** `track` is false when a navigation closes the note and records its own destination. */
	async function close(track = true) {
		if (fields.disabled && loading) return dismiss(track);
		if (fields.disabled) return false;
		if (!changed() && !saving) return dismiss(track);
		fields.disabled = true;
		editorHost.inert = true;
		try {
			return (await persist()) && current() && dismiss(track);
		} finally {
			if (current()) {
				fields.disabled = false;
				editorHost.inert = false;
			}
		}
	}
	async function showEditor(value) {
		body = savedBody = value;
		destroyEditor = await backend.mountResourceMarkdown(
			editorHost,
			{
				id: 'linked-note-markdown',
				label: 'Markdown',
				value,
				disabled: !editable,
				onchange(value) {
					if (!current()) return;
					if (!documentMode && body !== value) draft = crypto.randomUUID().replaceAll('-', '');
					body = value;
					edit();
				}
			},
			lifetime.signal
		);
		if (!current()) destroyEditor?.();
		else $('#resource-document').hidden = false;
	}
	form.reset();
	editorHost.inert = false;
	dialog.classList.toggle('resource-note', documentMode);
	heading.classList.toggle('sr-only', documentMode);
	error.hidden = true;
	discard.hidden = true;
	$('#resource-document').hidden = true;
	form.elements.title.closest('label').hidden = !documentMode;
	downloadButton.hidden = true;
	$('#resource-upload').hidden = documentMode || Boolean(id);
	const canLinkExisting = !documentMode && !id && editable;
	$('#resource-picker').hidden = !canLinkExisting;
	$('#resource-results').replaceChildren();
	heading.textContent = documentMode
		? id
			? 'Markdown document'
			: 'New document'
		: id
			? 'File'
			: 'Add a file';
	form.elements.title.readOnly = !editable;
	// The title wraps, so Enter submits as it did in a one-line field and pasted line breaks become spaces.
	form.elements.title.oninput = (event) => {
		const field = event.target;
		if (field.value.includes('\n')) field.value = field.value.replace(/\s*\n\s*/g, ' ');
		edit();
	};
	form.elements.title.onkeydown = (event) => {
		if (event.key !== 'Enter' || event.isComposing) return;
		event.preventDefault();
		form.requestSubmit();
	};
	remove.hidden = documentMode || !id || !editable;
	save.hidden = documentMode && (Boolean(id) || !editable);
	save.textContent = documentMode ? 'Create document' : id ? 'Download' : 'Upload file';
	const placeholder = $('#resource-loading');
	placeholder.hidden = !id && !documentMode;
	if (!placeholder.hidden)
		placeholder.innerHTML = workspaceSkeleton(documentMode ? 'Opening note' : 'Opening file', 3, 1);
	fields.disabled = Boolean(id) || documentMode;
	dialog.showModal();
	closeResourceDialog = () => close(false);
	openedResource = id ? { row: row.id, column: column.id, id, inPeek } : null;
	recordNavigation();
	const closeButton = $('#resource-close');
	// An open note or Markdown file saves as you type; Escape, Back or a click outside closes it.
	closeButton.hidden = documentMode && Boolean(id);
	closeButton.onclick = () => void close();
	dialog.onclick = (event) => {
		if (clickedOutside(dialog, event)) void close();
	};
	discard.onclick = () => dialog.close();
	// The rich editor consumes Escape, which would otherwise leave no keyboard way out of the note.
	dialog.onkeydown = (event) => {
		if (event.key === 'Escape' && event.defaultPrevented && !event.isComposing) void close();
	};
	dialog.oncancel = (event) => {
		event.preventDefault();
		void close();
	};
	// The close event comes later, when a navigation may already have opened another note.
	dialog.onclose = () => {
		if (!dialog.open) finish();
	};
	function finish(track = true) {
		if (lifetime.signal.aborted) return;
		lifetime.abort();
		closeResourceDialog = undefined;
		openedResource = null;
		if (track) recordNavigation();
		clearTimeout(saveTimer);
		destroyEditor?.();
		form.onsubmit = null;
		dialog.onclick = null;
		dialog.onkeydown = null;
		form.elements.search.oninput = null;
		form.elements.upload.onchange = null;
		form.elements.title.oninput = null;
		form.elements.title.onkeydown = null;
		downloadButton.onclick = null;
		remove.onclick = null;
		if (anchor?.isConnected) anchor.focus({ preventScroll: true });
		setTimeout(flushDeferredRefresh, 0);
	}
	let requestVersion = 0;
	try {
		if (id) {
			record = await backend.getResource(...args, id);
			if (!current()) return;
			heading.textContent = String(record.title);
			if (documentMode) {
				form.elements.title.value = savedTitle = record.title ?? '';
				await showEditor(record.body ?? '');
			} else if (/\.(md|markdown)$/i.test(String(record.title))) {
				try {
					const { blob } = await backend.downloadResource(...args, id);
					const markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
						await blob.arrayBuffer()
					);
					if (!current()) return;
					dialog.classList.add('resource-note');
					await showEditor(markdown);
					if (!current()) return;
					markdownFile = true;
					closeButton.hidden = true;
					downloadButton.hidden = false;
					save.hidden = true;
				} catch (cause) {
					// Keep the ordinary download control available when text can't be opened.
					if (current()) showError(cause);
				}
			}
		} else if (documentMode) await showEditor('');
	} catch (cause) {
		if (current()) {
			showError(cause);
			save.hidden = true;
			remove.hidden = true;
		}
		return;
	} finally {
		loading = false;
		if (current()) {
			placeholder.hidden = true;
			fields.disabled = false;
		}
	}
	if (!current()) return;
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
	remove.onclick = async () => {
		if (await persist()) await execute(() => backend.resourceMembership(...args, id, false));
	};
	form.onsubmit = (event) => {
		event.preventDefault();
		if (save.hidden) return;
		void execute(async () => {
			if (documentMode) {
				await backend.saveDocument(...args, form.elements.title.value, body, undefined, draft);
			} else if (id) {
				await downloadFile();
			} else {
				const file = form.elements.upload.files[0];
				if (!file) throw new Error('Choose a file to upload.');
				await backend.uploadResource(...args, file, draft);
			}
		}, documentMode || !id);
	};
	if (canLinkExisting) {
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

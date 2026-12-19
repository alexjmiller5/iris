function propertyList(value) {
	if (Array.isArray(value)) return value;
	if (typeof value === 'string') {
		try {
			const parsed = JSON.parse(value);
			if (Array.isArray(parsed)) return parsed;
		} catch {}
	}
	return value == null || value === '' ? [] : [value];
}
function propertyAnchor(row, field, inPeek) {
	return $(
		inPeek
			? '#peek [data-field="' + CSS.escape(field) + '"]'
			: '#database [data-row="' + CSS.escape(row.id) + '"][data-field="' + CSS.escape(field) + '"]'
	);
}
function isCalendarProperty(col) {
	return ['date', 'datetime', 'date_or_datetime'].includes(col.type);
}
function datePickerValue(value) {
	if (typeof value !== 'string' || !value.includes('T')) return { due: value ?? '' };
	const local = new Date(value);
	if (!Number.isFinite(+local)) return { due: '' };
	const hour = String(local.getHours()).padStart(2, '0');
	const minute = String(local.getMinutes()).padStart(2, '0');
	return { due: dateKey(local), dueTime: hour + ':' + minute };
}
function shiftCalendarValue(value, days) {
	if (typeof value !== 'string' || !datePickerValue(value).due) return value;
	if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(value)) {
		const local = new Date(value);
		local.setDate(local.getDate() + days);
		return local.toISOString();
	}
	const shifted = localDate(value.slice(0, 10));
	if (!Number.isFinite(+shifted)) return value;
	shifted.setDate(shifted.getDate() + days);
	return dateKey(shifted) + value.slice(10);
}
function serializeDatePickerValue(column, initial, day, time) {
	if (!day || !time) return day || null;
	const local = day + 'T' + time;
	const initialParts = datePickerValue(initial);
	if (initialParts.due === day && initialParts.dueTime === time) return initial;
	if (column.type === 'datetime' || (typeof initial === 'string' && initial.endsWith('Z')))
		return new Date(local).toISOString();
	return local;
}
function workspaceDatePicker(anchor, row, col) {
	const inPeek = anchor.hasAttribute('data-peek');
	const initial = row[col.id];
	const date = datePickerValue(initial);
	const view = currentView();
	const endColumn =
		view?.dateField === col.id && !(inPeek && linkedPage)
			? columns.find(
					(column) =>
						column.id === view.endDateField &&
						column.id !== col.id &&
						column.type === col.type &&
						!column.readOnly
				)
			: undefined;
	const initialEnd = endColumn ? row[endColumn.id] : null;
	if (endColumn) {
		const end = datePickerValue(initialEnd);
		date.dueEnd = end.due;
		date.dueEndTime = end.dueTime;
	}
	let queued = Promise.resolve();
	datePicker(anchor, date, {
		allowEnd: Boolean(endColumn),
		allowTime: col.type === 'date_or_datetime',
		alwaysTime: col.type === 'datetime',
		currentAnchor: () => propertyAnchor(row, col.id, inPeek),
		onChange: () => {
			const value = serializeDatePickerValue(col, initial, date.due, date.dueTime);
			const values = { [col.id]: value };
			if (endColumn)
				values[endColumn.id] = serializeDatePickerValue(
					endColumn,
					initialEnd,
					date.dueEnd,
					date.dueEndTime
				);
			queued = queued.then(() => writeValues(row, values, inPeek));
		}
	});
}
function optionPicker(anchor, row, col) {
	const inPeek = anchor.hasAttribute('data-peek');
	const multiple = col.type === 'multi_select' || Array.isArray(row[col.id]);
	const values = (columnOptions(col) ?? []).map(([label]) => label);
	choicePicker(anchor, {
		multiple,
		value: multiple ? propertyList(row[col.id]) : (row[col.id] ?? ''),
		choices: values,
		heading: multiple ? 'Select options' : 'Select an option',
		label: (value) => badge(col.id, value, columnOptions(col)),
		currentAnchor: () => propertyAnchor(row, col.id, inPeek),
		onChoice: (value) => void writeValue(row, col, value === '' ? null : value, inPeek)
	});
}
function referenceCell(col, row, inPeek) {
	const ids = propertyList(row[col.id]);
	const reorder = col.ordered && ids.length > 1 && pageWritable(inPeek) && !col.readOnly;
	const items = ids.map((id, index) => {
		const title = backend.referenceTitle(col.refTable, id);
		const content =
			icon('file') + '<span class="cell-text">' + esc(title ?? 'Unavailable') + '</span>';
		return title == null
			? '<span class="file-property unavailable" title="In the trash or not on this device">' +
					content +
					'</span>'
			: action(
					'open-reference',
					'Open ' + title,
					content,
					'file-property',
					'data-table="' +
						esc(col.refTable) +
						'" data-value="' +
						esc(id) +
						'"' +
						(reorder
							? ' draggable="true" data-index="' +
								index +
								'" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"'
							: '')
				);
	});
	const single = col.type === 'ref' && ids.length;
	const edit =
		pageWritable(inPeek) && !col.readOnly
			? action(
					'cell',
					(single ? 'Change ' : 'Add to ') + col.label,
					icon(single ? 'pencil' : 'plus'),
					'file-add',
					'data-field="' +
						esc(col.id) +
						'" data-row="' +
						esc(row.id) +
						'"' +
						(inPeek ? ' data-peek=""' : '')
				)
			: '';
	return (
		'<div class="file-cell reference-cell"><div class="file-list"' +
		(reorder
			? ' data-reorder="" data-field="' +
				esc(col.id) +
				'" data-row="' +
				esc(row.id) +
				'" title="Drag to reorder, or press Alt with an arrow key"'
			: '') +
		'>' +
		items.join('') +
		'</div>' +
		edit +
		'</div>'
	);
}
async function openReference(table, id) {
	if (newRecord) {
		showWriteError('Create or close this page before opening another page.', true);
		return;
	}
	const location = {
		...workspaceLocation(),
		row: id,
		rowTable: table,
		recordMode: peekId === null ? recordOpeningMode : recordMode
	};
	if (await restoreNavigation(location)) recordNavigation();
}
function referencePicker(anchor, row, col) {
	const inPeek = anchor.hasAttribute('data-peek');
	const table = pageTable(inPeek);
	const multiple = col.type === 'multi_ref';
	choicePicker(anchor, {
		multiple,
		max: col.maxItems,
		value: multiple ? propertyList(row[col.id]) : (row[col.id] ?? ''),
		choices: [],
		heading: 'Search ' + esc(col.label),
		lookup: async (query) => {
			const rows = await backend.referenceOptions(table, col.id, query);
			return rows.map((item) => item.id);
		},
		label: (id) => esc(backend.referenceTitle(col.refTable, id) ?? id),
		currentAnchor: () => propertyAnchor(row, col.id, inPeek),
		onChoice: (value) => void writeValue(row, col, value === '' ? null : value, inPeek)
	});
}
function parsePropertyInput(input, col) {
	const text = input.value;
	if (input.validity.badInput) return { error: 'Enter a valid number.' };
	if (col.id === 'name' && !text.trim()) return { error: 'Enter a page title.' };
	if (text === '') return { value: null };
	if (col.type === 'number' || col.type === 'int') {
		const value = Number(text);
		if (!Number.isFinite(value)) return { error: 'Enter a valid number.' };
		if (col.type === 'int' && !Number.isInteger(value)) return { error: 'Enter a whole number.' };
		return { value };
	}
	if (col.type === 'json') {
		try {
			JSON.parse(text);
		} catch {
			return { error: 'Enter valid JSON.' };
		}
	}
	if (col.type === 'url') {
		try {
			if (!['http:', 'https:'].includes(new URL(text).protocol)) throw Error();
		} catch {
			return { error: 'Enter an HTTP or HTTPS URL.' };
		}
	}
	if (col.type === 'datetime' || col.type === 'date_or_datetime') {
		const date = new Date(text);
		if (!Number.isFinite(+date)) return { error: 'Enter a valid date or date and time.' };
		if (col.type === 'datetime' || /Z$|[+-]\d{2}:\d{2}$/.test(text))
			return { value: date.toISOString() };
		if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(text))
			return { error: 'Use YYYY-MM-DD or YYYY-MM-DDTHH:MM.' };
	}
	return { value: text };
}

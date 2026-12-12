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
		view?.dateField === col.id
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
	const values = (options[col.id] ?? []).map(([label]) => label);
	choicePicker(anchor, {
		multiple,
		value: multiple ? propertyList(row[col.id]) : (row[col.id] ?? ''),
		choices: values,
		heading: multiple ? 'Select options' : 'Select an option',
		label: (value) => badge(col.id, value),
		currentAnchor: () => propertyAnchor(row, col.id, inPeek),
		onChoice: (value) => void writeValue(row, col, value === '' ? null : value, inPeek)
	});
}
function referencePicker(anchor, row, col) {
	const table = activeTableId;
	const inPeek = anchor.hasAttribute('data-peek');
	const multiple = col.type === 'multi_ref';
	const labels = new Map();
	choicePicker(anchor, {
		multiple,
		value: multiple ? propertyList(row[col.id]) : (row[col.id] ?? ''),
		choices: [],
		heading: 'Search ' + esc(col.label),
		lookup: async (query) => {
			const rows = await backend.referenceOptions(table, col.id, query);
			for (const item of rows) labels.set(item.id, item.label);
			return rows.map((item) => item.id);
		},
		label: (id) => esc(labels.get(id) ?? id),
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

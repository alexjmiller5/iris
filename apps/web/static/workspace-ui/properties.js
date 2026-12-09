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
function workspaceDatePicker(anchor, row, col) {
	const inPeek = anchor.hasAttribute('data-peek');
	const date = { due: row[col.id] ?? '' };
	datePicker(anchor, date, {
		dateOnly: true,
		currentAnchor: () => propertyAnchor(row, col.id, inPeek),
		onChange: () => void writeValue(row, col, date.due || null, inPeek)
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

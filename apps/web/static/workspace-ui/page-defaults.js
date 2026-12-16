// One synced override set per table. Omission keeps the core's creation rules intact.
const pageDefaultsKey = (table) => 'iris.workspace.page-defaults.' + table;
function defaultFields() {
	return catalogColumns.filter((c) => !c.readOnly && Object.hasOwn(c, 'initial'));
}
function newPageButton() {
	const create = action('new-page', '', 'New', 'new-button', canCreate() ? '' : 'disabled');
	if (!canCreate() || !preferencesReady || !defaultFields().length) return create;
	return (
		'<div class="page-create">' +
		create +
		action(
			'page-defaults',
			'New page defaults',
			icon('pencil'),
			'defaults-pencil',
			'aria-haspopup="dialog" aria-controls="menu" aria-expanded="false"'
		) +
		'</div>'
	);
}
function pageSetting(c) {
	const key = pageDefaultsKey(activeTableId);
	const entry = preferencesReady && readPreference(key)?.[c.source];
	if (entry && entry.type === c.type) return entry;
	let value = c.initial;
	if (value?.startsWith('sql:')) return { automatic: true };
	if (value == null && c.dateRule) return { relative: 'Today' };
	if (value != null) {
		if (c.type === 'bool') value = Number(value);
		if (['multi_ref', 'multi_select'].includes(c.type)) value = propertyList(value);
	}
	return { value };
}
function newPageValues(includeInherited) {
	const values = {};
	for (const c of defaultFields()) {
		const setting = pageSetting(c);
		if (setting.automatic || (!setting.type && (!includeInherited || setting.value === null)))
			continue;
		if (setting.relative) {
			const rule = c.dateRule;
			if (!setting.type && rule?.exclude_col) {
				const excluded = propertyList(rule.exclude_values);
				const tagField = catalogColumns.find((field) => field.source === rule.exclude_col);
				if (
					tagField &&
					propertyList(pageSetting(tagField).value).some((tag) => excluded.includes(tag))
				)
					continue;
			}
			const today = backend.logicalDay(rule?.time_zone, rule?.day_start_minutes);
			values[c.id] = setting.relative === 'Tomorrow' ? shiftCalendarValue(today, 1) : today;
		} else values[c.id] = setting.value;
	}
	return values;
}
function pageCreationPatch(fields) {
	const preview = newPageValues(true);
	for (const c of defaultFields()) {
		if (c.id !== 'name' && !pageSetting(c).type && sameValue(preview[c.id], fields[c.id]))
			delete fields[c.id];
	}
	return fields;
}
function defaultSummary(c) {
	const setting = pageSetting(c);
	if (setting.automatic) return 'Automatic';
	if (setting.relative) return setting.relative;
	if (setting.value == null) return '<span class="muted">Empty</span>';
	if (c.type === 'bool') return setting.value ? 'Checked' : 'Unchecked';
	if (setting.labels) return esc(setting.labels.join(', '));
	return display(c, { [c.id]: setting.value });
}
function openPageDefaults(anchor) {
	const table = activeTableId,
		key = pageDefaultsKey(table);
	const fields = defaultFields();
	function description() {
		const rule = fields.find((c) => c.dateRule && pageSetting(c).relative === 'Today')?.dateRule;
		let note = 'New pages in every view of this table.';
		if (rule) {
			const start = Number(rule.day_start_minutes);
			note +=
				' Today starts at ' +
				String(Math.floor(start / 60)).padStart(2, '0') +
				':' +
				String(start % 60).padStart(2, '0') +
				' (' +
				rule.time_zone +
				').';
			if (rule.exclude_col)
				note += ' Excludes ' + propertyList(rule.exclude_values).join(', ') + '.';
		}
		return note;
	}
	showMenu(
		anchor,
		'<div class="page-defaults"><div class="defaults-heading"><strong>New page defaults</strong><button type="button" aria-label="Close defaults">' +
			icon('close') +
			'</button></div><input class="menu-input" aria-label="Find a property" placeholder="Find a property"><div class="defaults-list"></div><div class="defaults-note">' +
			esc(description()) +
			'</div></div>',
		'.menu-input'
	);
	anchor.setAttribute('aria-expanded', 'true');
	const panel = $('#menu .page-defaults'),
		list = panel.querySelector('.defaults-list'),
		search = panel.querySelector('input');
	const labels = new Map();
	function draw() {
		panel.querySelector('.defaults-note').textContent = description();
		const filtered = fields.filter((c) =>
			c.label.toLowerCase().includes(search.value.toLowerCase())
		);
		list.innerHTML =
			filtered
				.map(
					(c) =>
						'<button type="button" class="option" data-default-field="' +
						esc(c.id) +
						'">' +
						propIcon(c) +
						'<span>' +
						esc(c.label) +
						'</span><span class="default-value">' +
						defaultSummary(c) +
						'</span>' +
						icon('down') +
						'</button>'
				)
				.join('') || '<div class="empty">No matching properties</div>';
	}
	panel.querySelector('button').onclick = closeMenu;
	search.oninput = draw;
	draw();
	positionMenu(anchor);
	list.onclick = (e) => {
		const button = e.target.closest('[data-default-field]');
		if (!button) return;
		const c = fields.find((f) => f.id === button.dataset.defaultField);
		const selected = pageSetting(c);
		const previousScroll = list.scrollTop;
		function back() {
			if (!panel.isConnected || table !== activeTableId) return;
			panel.querySelector('.default-editor')?.remove();
			search.hidden = list.hidden = false;
			draw();
			list.scrollTop = previousScroll;
			list
				.querySelector('[data-default-field="' + CSS.escape(c.id) + '"]')
				?.focus({ preventScroll: true });
		}
		function save(setting) {
			if (table !== activeTableId) return;
			const before = readPreference(key);
			const next = { ...before };
			if (setting) next[c.source] = { type: c.type, ...setting };
			else delete next[c.source];
			const saved = writePreference(key, next, table);
			const current = readPreference(key);
			saved?.then((ok) => {
				if (!ok && readPreference(key) === current) {
					preferences.set(key, before);
					if (panel.isConnected) draw();
				}
			});
			back();
		}
		search.hidden = list.hidden = true;
		const editor = document.createElement('div');
		editor.className = 'default-editor';
		list.after(editor);
		editor.innerHTML =
			'<button type="button" class="option default-back">' +
			icon('up') +
			esc(c.label) +
			'</button><div class="default-options"></div><div class="defaults-actions"></div>';
		editor.firstChild.onclick = back;
		editor.onkeydown = (event) => {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				back();
			}
		};
		const choices = editor.querySelector('.default-options');
		function option(container, html, click, checked = false) {
			const b = document.createElement('button');
			b.type = 'button';
			b.className = 'option';
			b.innerHTML = html + (checked ? icon('check') : '');
			b.onclick = click;
			container.append(b);
		}
		if (selected.type) option(editor.lastChild, 'Use Soma default', () => save(null));
		if (!c.required) option(editor.lastChild, 'Empty', () => save({ value: null }));
		const ref = ['ref', 'multi_ref'].includes(c.type),
			multiple = ['multi_select', 'multi_ref'].includes(c.type);
		if (c.type === 'bool') {
			for (const value of [1, 0])
				option(
					choices,
					value ? 'Checked' : 'Unchecked',
					() => save({ value }),
					selected.value === value
				);
		} else if (ref || ['select', 'multi_select'].includes(c.type)) {
			const filter = document.createElement('input');
			filter.className = 'menu-input';
			filter.placeholder = 'Search options';
			filter.setAttribute('aria-label', 'Search ' + c.label);
			choices.before(filter);
			const picked = propertyList(selected.value);
			picked.forEach((v, i) => labels.set(v, selected.labels?.[i] ?? v));
			let request = 0;
			async function render() {
				const token = ++request,
					q = filter.value.toLowerCase();
				try {
					const entries = ref
						? await backend.referenceOptions(table, c.id, filter.value)
						: (options[c.id] ?? [])
								.filter(([v]) => v.toLowerCase().includes(q))
								.map(([id]) => ({ id, label: id }));
					if (token !== request || !editor.isConnected) return;
					choices.replaceChildren();
					for (const { id, label } of entries) labels.set(id, label);
					for (const id of new Set([...(!q ? picked : []), ...entries.map((e) => e.id)])) {
						option(
							choices,
							ref ? esc(labels.get(id)) : badge(c.id, id),
							() => {
								const ids = multiple
									? picked.includes(id)
										? picked.filter((v) => v !== id)
										: [...picked, id]
									: [id];
								if (!ids.length && c.required) return;
								save({
									value: multiple ? ids : id,
									...(ref ? { labels: ids.map((v) => labels.get(v)) } : {})
								});
							},
							picked.includes(id)
						);
					}
					if (!choices.children.length) choices.textContent = 'No matches';
				} catch (error) {
					choices.textContent = error.message;
				}
			}
			filter.oninput = render;
			void render();
		} else {
			if (['date', 'date_or_datetime'].includes(c.type)) {
				for (const relative of ['Today', 'Tomorrow'])
					option(
						choices,
						relative,
						() =>
							save(relative === 'Today' && c.dateRule && c.initial == null ? null : { relative }),
						selected.relative === relative
					);
			}
			const input = document.createElement('input');
			input.className = 'menu-input';
			input.setAttribute('aria-label', 'Default for ' + c.label);
			input.placeholder = isCalendarProperty(c)
				? c.type === 'datetime'
					? 'YYYY-MM-DDTHH:MM'
					: 'YYYY-MM-DD'
				: 'Enter a value';
			if (['number', 'int'].includes(c.type)) input.type = 'number';
			input.value = selected.value ?? '';
			choices.append(input);
			const error = document.createElement('small');
			error.setAttribute('role', 'alert');
			choices.append(error);
			let dirty = false;
			input.oninput = () => {
				dirty = true;
				error.textContent = '';
			};
			function commit() {
				if (!dirty) return back();
				const result = parsePropertyInput(input, c);
				if (
					c.type === 'date' &&
					input.value &&
					(!/^\d{4}-\d{2}-\d{2}$/.test(input.value) ||
						dateKey(localDate(input.value)) !== input.value)
				)
					result.error = 'Use YYYY-MM-DD.';
				if (result.error || (result.value == null && c.required)) {
					error.textContent = result.error || 'A value is required.';
					return;
				}
				dirty = false;
				save({ value: result.value });
			}
			input.onkeydown = (e) => {
				if (e.key === 'Enter' && !e.isComposing) {
					e.preventDefault();
					commit();
				}
				if (e.key === 'Escape') dirty = false;
			};
			editor.firstChild.onclick = commit;
			input.onblur = (e) => {
				if (dirty && !editor.contains(e.relatedTarget)) commit();
			};
		}
		(editor.querySelector('input') ?? editor.firstChild).focus({ preventScroll: true });
	};
}

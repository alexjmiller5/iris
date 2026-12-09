function positionMenu(anchor) {
	menuAnchor = anchor;
	const menu = $('#menu');
	const rect = anchor.getBoundingClientRect();
	menu.style.left = Math.max(5, Math.min(rect.left, innerWidth - menu.offsetWidth - 7)) + 'px';
	const below = rect.bottom + 4;
	const lastTop = innerHeight - menu.offsetHeight - 5;
	const preferred = below <= lastTop ? below : rect.top - menu.offsetHeight - 4;
	menu.style.top = Math.max(5, Math.min(preferred, lastTop)) + 'px';
}
const menuLabel = (label) => '<div class="menu-label">' + label + '</div>';
const dateKey = (date) =>
	[
		date.getFullYear(),
		String(date.getMonth() + 1).padStart(2, '0'),
		String(date.getDate()).padStart(2, '0')
	].join('-');
const localDate = (value) => new Date((value || dateKey(new Date())) + 'T12:00:00');
const monthTitle = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
const calendarDay = new Intl.DateTimeFormat('en-US', { dateStyle: 'full' });
const calendarDateText = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	year: 'numeric'
});
const calendarMonths = [
	'jan',
	'feb',
	'mar',
	'apr',
	'may',
	'jun',
	'jul',
	'aug',
	'sep',
	'oct',
	'nov',
	'dec'
];
function parseCalendarDate(input) {
	const value = input.trim();
	const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
	const named = /^([A-Za-z]{3,9}) (\d{1,2}),? (\d{4})$/.exec(value);
	const parts = iso
		? [iso[1], iso[2], iso[3]]
		: numeric
			? [numeric[3], numeric[1], numeric[2]]
			: named
				? [named[3], calendarMonths.indexOf(named[1].slice(0, 3).toLowerCase()) + 1, named[2]]
				: null;
	if (!parts) return '';
	const key = parts.map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-');
	const date = localDate(key);
	return Number.isFinite(+date) && dateKey(date) === key ? key : '';
}
function calendarTimeText(time) {
	const [hours, minutes] = (time || '09:00').split(':');
	return (+hours % 12 || 12) + ':' + minutes + (+hours < 12 ? ' AM' : ' PM');
}
function parseCalendarTime(input) {
	const match = /^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?$/i.exec(input.trim());
	if (!match) return '';
	const hour = Number(match[1]);
	if (match[3] ? hour < 1 || hour > 12 : hour > 23) return '';
	const resolved = match[3] ? (hour % 12) + (match[3].toLowerCase() === 'pm' ? 12 : 0) : hour;
	return String(resolved).padStart(2, '0') + ':' + (match[2] || '00');
}
function dateDisplay(row) {
	if (!row.due) return '';
	const formatTime = (time) => {
		if (!time) return '';
		const [hours, minutes] = time.split(':');
		return ' ' + (+hours % 12 || 12) + ':' + minutes + (+hours < 12 ? ' AM' : ' PM');
	};
	const start = formatDate(row.due) + formatTime(row.dueTime);
	return start + (row.dueEnd ? ' → ' + formatDate(row.dueEnd) + formatTime(row.dueEndTime) : '');
}
function datePicker(
	anchor,
	row,
	{
		onChange,
		currentAnchor = () => anchor,
		focusStart = false,
		alwaysTime = false,
		dateOnly = false
	}
) {
	const starting = localDate(row.due);
	let shown = new Date(starting.getFullYear(), starting.getMonth(), 1);
	let range = Boolean(row.dueEnd),
		timed = alwaysTime || Boolean(row.dueTime),
		active = 'start',
		remindersOpen = false;
	const reminders = {
		none: 'None',
		same: 'On day of event',
		one: '1 day before',
		two: '2 days before',
		week: '1 week before'
	};
	showMenu(anchor, '<div class="date-picker" aria-label="Date editor"></div>');
	const box = $('#menu .date-picker');
	function toggle(label, id, on) {
		return (
			'<button type="button" class="date-option" data-date-action="' +
			id +
			'" role="switch" aria-checked="' +
			on +
			'">' +
			label +
			'<span class="switch"></span></button>'
		);
	}
	function dateInput(field, value, label) {
		const text =
			value && Number.isFinite(+localDate(value)) ? calendarDateText.format(localDate(value)) : '';
		return (
			'<input type="text" data-date-field="' +
			field +
			'" aria-label="' +
			label +
			'" placeholder="Enter date" value="' +
			esc(text) +
			'" class="' +
			(active === field ? 'selected-date-input' : '') +
			'">'
		);
	}
	function timeInput(field, value, label) {
		return (
			'<input type="text" data-date-time="' +
			field +
			'" aria-label="' +
			label +
			'" placeholder="Enter time" value="' +
			esc(calendarTimeText(value)) +
			'">'
		);
	}
	function render() {
		const monthStart = new Date(shown.getFullYear(), shown.getMonth(), 1);
		const first = new Date(shown.getFullYear(), shown.getMonth(), 1 - monthStart.getDay());
		const days = Array.from({ length: 42 }, (_, index) => {
			const date = new Date(first.getFullYear(), first.getMonth(), first.getDate() + index);
			const value = dateKey(date);
			const selected = row.due === value || row.dueEnd === value;
			const between = row.due && row.dueEnd && value > row.due && value < row.dueEnd;
			return (
				'<button type="button" aria-label="' +
				calendarDay.format(date) +
				'" aria-pressed="' +
				selected +
				'" data-day="' +
				value +
				'" class="' +
				(date.getMonth() !== shown.getMonth() ? 'outside ' : '') +
				(selected ? 'chosen ' : '') +
				(between ? 'between ' : '') +
				(value === dateKey(new Date()) ? 'today' : '') +
				'">' +
				date.getDate() +
				'</button>'
			);
		}).join('');
		box.innerHTML =
			'<div class="date-inputs"><div>' +
			dateInput('start', row.due, 'Start date') +
			(timed ? timeInput('dueTime', row.dueTime, 'Start time') : '') +
			'</div>' +
			(range
				? '<div>' +
					dateInput('end', row.dueEnd, 'End date') +
					(timed ? timeInput('dueEndTime', row.dueEndTime, 'End time') : '') +
					'</div>'
				: '') +
			'</div><div class="calendar-heading"><b aria-live="polite">' +
			monthTitle.format(shown) +
			'</b>' +
			'<button type="button" class="calendar-today" data-date-action="today">' +
			(timed ? 'Now' : 'Today') +
			'</button>' +
			'<button type="button" data-date-action="previous" aria-label="Previous month">' +
			icon('left') +
			'</button>' +
			'<button type="button" data-date-action="next" aria-label="Next month">' +
			icon('right') +
			'</button></div>' +
			'<div class="calendar-grid">' +
			['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((day) => '<span>' + day + '</span>').join('') +
			days +
			'</div>' +
			'<div class="date-controls">' +
			(dateOnly
				? ''
				: toggle('End date', 'end', range) +
					(alwaysTime ? '' : toggle('Include time', 'time', timed)) +
					'<button type="button" class="date-option" data-date-action="reminder" aria-expanded="' +
					remindersOpen +
					'">Remind<span class="date-reminder-value">' +
					(reminders[row.dueReminder] ?? reminders.none) +
					icon('right') +
					'</span></button>') +
			'<div class="date-clear"><button type="button" class="date-option" data-date-action="clear">Clear</button></div></div>' +
			(remindersOpen
				? '<div class="date-reminders" role="group" aria-label="Reminder options">' +
					Object.entries(reminders)
						.map(
							([value, label]) =>
								'<button type="button" class="date-option" data-date-reminder="' +
								value +
								'" aria-pressed="' +
								((row.dueReminder || 'none') === value) +
								'">' +
								label +
								((row.dueReminder || 'none') === value ? icon('check') : '') +
								'</button>'
						)
						.join('') +
					'</div>'
				: '');
		const current = currentAnchor();
		if (current) positionMenu(current);
	}
	function assign(value) {
		if (range && active === 'end' && row.due) {
			if (value < row.due) [row.due, row.dueEnd] = [value, row.due];
			else row.dueEnd = value;
			active = 'start';
		} else {
			row.due = value;
			if (row.dueEnd < value) row.dueEnd = row.dueEndTime = '';
			if (range) active = 'end';
		}
		if (timed && !row.dueTime) row.dueTime = '09:00';
		if (timed && row.dueEnd && !row.dueEndTime) row.dueEndTime = row.dueTime;
		onChange();
	}
	box.addEventListener('click', (event) => {
		const day = event.target.closest('[data-day]');
		const control = event.target.closest('[data-date-action]');
		const field = event.target.closest('[data-date-field]');
		const reminder = event.target.closest('[data-date-reminder]');
		if (reminder) {
			row.dueReminder = reminder.dataset.dateReminder;
			remindersOpen = false;
			onChange();
			render();
			box.querySelector('[data-date-action=reminder]').focus({ preventScroll: true });
			return;
		}
		if (field) {
			active = field.dataset.dateField;
			box
				.querySelectorAll('[data-date-field]')
				.forEach((input) => input.classList.toggle('selected-date-input', input === field));
			return;
		}
		if (day) assign(day.dataset.day);
		else if (control) {
			switch (control.dataset.dateAction) {
				case 'previous':
					shown = new Date(shown.getFullYear(), shown.getMonth() - 1, 1);
					break;
				case 'next':
					shown = new Date(shown.getFullYear(), shown.getMonth() + 1, 1);
					break;
				case 'today': {
					shown = new Date();
					if (timed)
						row.dueTime =
							String(shown.getHours()).padStart(2, '0') +
							':' +
							String(shown.getMinutes()).padStart(2, '0');
					assign(dateKey(shown));
					break;
				}
				case 'reminder':
					remindersOpen = !remindersOpen;
					break;
				case 'end':
					range = !range;
					active = range ? 'end' : 'start';
					if (!range) {
						row.dueEnd = '';
						row.dueEndTime = '';
						onChange();
					}
					break;
				case 'time':
					timed = !timed;
					row.dueTime = timed && row.due ? '09:00' : '';
					row.dueEndTime = timed && row.dueEnd ? '09:00' : '';
					onChange();
					break;
				case 'clear':
					row.due = row.dueEnd = row.dueTime = row.dueEndTime = row.dueReminder = '';
					onChange();
					closeMenu();
					currentAnchor()?.focus({ preventScroll: true });
					return;
			}
		} else return;
		render();
		if (control)
			box
				.querySelector('[data-date-action="' + control.dataset.dateAction + '"]')
				?.focus({ preventScroll: true });
		if (day)
			box.querySelector('[data-day="' + day.dataset.day + '"]')?.focus({ preventScroll: true });
	});
	box.addEventListener('change', (event) => {
		const field = event.target;
		if (field.dataset.dateTime) {
			const time = parseCalendarTime(field.value);
			if (time) {
				row[field.dataset.dateTime] = time;
				onChange();
			}
			field.value = calendarTimeText(row[field.dataset.dateTime]);
			return;
		}
		if (!field.dataset.dateField) return;
		const value = parseCalendarDate(field.value);
		if (value) {
			active = field.dataset.dateField;
			assign(value);
			shown = localDate(value);
		}
		render();
	});
	box.addEventListener('keydown', (event) => {
		if (event.key === 'Escape' && remindersOpen) {
			event.preventDefault();
			event.stopPropagation();
			remindersOpen = false;
			render();
			box.querySelector('[data-date-action=reminder]').focus({ preventScroll: true });
		}
		if (
			event.key === 'Enter' &&
			(event.target.dataset.dateField || event.target.dataset.dateTime)
		) {
			event.preventDefault();
			event.target.blur();
		}
	});
	render();
	if (focusStart) box.querySelector('[data-date-field=start]').focus({ preventScroll: true });
}

function choicePicker(
	anchor,
	{
		value,
		choices,
		groups,
		heading,
		label,
		onChoice,
		searchText = (name) => name,
		multiple = false,
		currentAnchor = () => anchor
	}
) {
	const search = groups
		? ''
		: '<input class="choice-search" aria-label="' +
			heading +
			'" placeholder="Search for an option…">';
	showMenu(
		anchor,
		'<div class="choice-picker">' + search + '<div class="choice-results"></div></div>',
		groups ? undefined : '.choice-search'
	);
	const box = $('#menu .choice-picker');
	const results = box.querySelector('.choice-results');
	let selected = 0;
	const isSelected = (name) => (multiple ? value.includes(name) : value === name);
	function render(query = '') {
		const canClear = multiple ? value.length : Boolean(value);
		results.innerHTML =
			(groups ? '' : menuLabel(heading)) +
			choices
				.map((name, index) => {
					if (!searchText(name).toLowerCase().includes(query.toLowerCase())) return '';
					return (
						(groups?.[index] ? menuLabel(groups[index]) : '') +
						'<button type="button" class="option" data-choice="' +
						esc(name) +
						'" aria-pressed="' +
						isSelected(name) +
						'">' +
						label(name) +
						(isSelected(name) ? '<span class="tick">' + icon('check') + '</span>' : '') +
						'</button>'
					);
				})
				.join('') +
			(canClear
				? '<div class="divider"></div><button type="button" class="option muted" data-choice="">Clear</button>'
				: '');
		if (!results.querySelector('button'))
			results.innerHTML += '<div class="empty">No matches</div>';
	}
	box.addEventListener('click', (event) => {
		const button = event.target.closest('[data-choice]');
		if (!button) return;
		const choice = button.dataset.choice;
		if (multiple) {
			value = choice
				? isSelected(choice)
					? value.filter((id) => id !== choice)
					: [...value, choice]
				: [];
			onChoice(value);
			const searchbox = box.querySelector('.choice-search');
			render(searchbox?.value ?? '');
			searchbox?.focus({ preventScroll: true });
			const current = currentAnchor();
			if (current) positionMenu(current);
		} else {
			onChoice(choice);
			closeMenu();
			currentAnchor()?.focus({ preventScroll: true });
		}
	});
	box.addEventListener('input', (event) => {
		selected = 0;
		render(event.target.value);
	});
	box.addEventListener('keydown', (event) => {
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') return;
		const buttons = [...results.querySelectorAll('button')];
		if (!buttons.length) return;
		if (event.key === 'Enter' && event.target.matches('input')) {
			event.preventDefault();
			buttons[selected]?.click();
			return;
		}
		if (event.key === 'Enter') return;
		event.preventDefault();
		const focused = buttons.indexOf(document.activeElement);
		selected =
			focused < 0
				? 0
				: (focused + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
		buttons[selected].focus();
	});
	render();
	if (groups)
		(results.querySelector('[aria-pressed=true]') ?? results.querySelector('button'))?.focus({
			preventScroll: true
		});
	positionMenu(anchor);
}

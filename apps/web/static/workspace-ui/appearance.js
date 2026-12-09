(() => {
	const preference = 'iris.appearance';
	const root = document.documentElement;
	const modes = { system: 'System', light: 'Light', dark: 'Dark' };

	function apply(value) {
		root.dataset.appearance = Object.hasOwn(modes, value) ? value : 'system';
		document.querySelectorAll('[data-appearance-control]').forEach((control) => {
			control.value = root.dataset.appearance;
		});
	}

	try {
		apply(localStorage.getItem(preference));
	} catch {
		apply('system');
	}

	window.irisAppearanceControl = () =>
		'<label class="appearance-control"><span>Appearance</span>' +
		'<select data-appearance-control>' +
		Object.entries(modes)
			.map(
				([value, label]) =>
					'<option value="' +
					value +
					'"' +
					(root.dataset.appearance === value ? ' selected' : '') +
					'>' +
					label +
					'</option>'
			)
			.join('') +
		'</select><span class="appearance-chevron" aria-hidden="true">' +
		icon('down') +
		'</span></label>';

	document.addEventListener('DOMContentLoaded', () => {
		document.querySelectorAll('[data-appearance-slot]').forEach((slot) => {
			slot.innerHTML = window.irisAppearanceControl();
		});
	});

	document.addEventListener('change', (event) => {
		if (!event.target.matches('[data-appearance-control]')) return;
		apply(event.target.value);
		try {
			localStorage.setItem(preference, root.dataset.appearance);
		} catch {}
	});

	window.addEventListener('storage', (event) => {
		if (event.key === preference || event.key === null) apply(event.newValue);
	});
})();

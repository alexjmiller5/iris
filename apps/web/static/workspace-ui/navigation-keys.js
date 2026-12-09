window.addEventListener(
	'keydown',
	(event) => {
		if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing)
			return;
		if (event.key !== '[' && event.key !== ']') return;
		event.preventDefault();
		if (!event.repeat) history.go(event.key === '[' ? -1 : 1);
	},
	{ capture: true }
);

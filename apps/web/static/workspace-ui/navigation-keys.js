window.addEventListener(
	'keydown',
	(event) => {
		if (event.defaultPrevented || event.isComposing || !activeWorkspaceTab) return;
		const next = event.code === 'BracketRight' || event.key === ']' || event.key === '}';
		const previous = event.code === 'BracketLeft' || event.key === '[' || event.key === '{';
		const direction = next ? 1 : -1;
		let run;
		if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'Tab') {
			run = () => cycleWorkspaceTab(event.shiftKey ? -1 : 1);
		} else if (event.metaKey && !event.ctrlKey && !event.altKey) {
			const key = event.key.toLowerCase();
			if (next || previous)
				run = () =>
					event.shiftKey ? cycleWorkspaceTab(direction) : moveWorkspaceHistory(direction);
			else if (key === 't') run = event.shiftKey ? reopenWorkspaceTab : newWorkspaceTab;
			else if (key === 'w' && !event.shiftKey) run = () => closeWorkspaceTab(activeWorkspaceTab);
		} else if (event.target.closest?.('#workspace-tabs [role="tab"]')) {
			if (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
				run = () => cycleWorkspaceTab(event.key === 'ArrowRight' ? 1 : -1, true);
		}
		if (!run) return;
		event.preventDefault();
		event.stopPropagation();
		if (!event.repeat) void run();
	},
	{ capture: true }
);

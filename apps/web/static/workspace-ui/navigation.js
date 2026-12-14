let restoringNavigation = false;
function workspaceLocation() {
	return {
		table: activeTableId,
		view: currentView()?.id ?? null,
		row: peekId === newRecord?.id ? null : peekId,
		recordMode: recordMode,
		month: currentView()?.type === 'calendar' ? dateKey(showMonth).slice(0, 7) : null,
		sidebar: sidebarIsOpen()
	};
}
const workspaceTabs = [];
const closedWorkspaceTabs = [];
let activeWorkspaceTab;
let switchingWorkspaceTab = false;

function makeWorkspaceTab(location) {
	return { id: crypto.randomUUID(), entries: [location], index: 0, scroll: null };
}

function tabTitle(tab) {
	const table = tab.entries[tab.index].table;
	return (
		tableEntries.find((entry) => entry.id === table)?.title ||
		(table === activeTableId ? title : table) ||
		'New tab'
	);
}

function renderWorkspaceTabs(focus = false) {
	const list = $('#workspace-tabs');
	list.innerHTML = workspaceTabs
		.map((tab) => {
			const label = tabTitle(tab);
			const selected = tab === activeWorkspaceTab;
			const attrs = 'data-workspace-tab="' + tab.id + '"';
			return (
				'<div class="workspace-tab" data-selected="' +
				selected +
				'">' +
				action(
					'switch-workspace-tab',
					label,
					esc(label),
					'workspace-tab-label',
					attrs +
						' role="tab" aria-controls="workspace" aria-selected="' +
						selected +
						'" tabindex="' +
						(selected ? '0' : '-1') +
						'"'
				) +
				action(
					'close-workspace-tab',
					'Close tab: ' + label,
					icon('close'),
					'workspace-tab-close',
					attrs
				) +
				'</div>'
			);
		})
		.join('');
	const selected = list.querySelector('[aria-selected="true"]');
	selected?.parentElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	if (focus) selected?.focus({ preventScroll: true });
}

function writeWorkspaceHistory(location, replace) {
	const url = new URL(window.location.href);
	for (const field of ['table', 'view', 'row']) {
		if (location[field]) url.searchParams.set(field, location[field]);
		else url.searchParams.delete(field);
	}
	const irisTab = { id: activeWorkspaceTab.id, index: activeWorkspaceTab.index };
	const state = { ...history.state, irisWorkspace: location, irisTab };
	if (
		JSON.stringify(history.state?.irisWorkspace) === JSON.stringify(location) &&
		JSON.stringify(history.state?.irisTab) === JSON.stringify(irisTab) &&
		url.href === window.location.href
	)
		return;
	if (replace) history.replaceState(state, '', url);
	else history.pushState(state, '', url);
}

function recordNavigation(replace = false) {
	if (restoringNavigation || !activeWorkspaceTab) return;
	const location = workspaceLocation();
	if (!location.table) return;
	const tab = activeWorkspaceTab;
	if (JSON.stringify(tab.entries[tab.index]) !== JSON.stringify(location)) {
		if (replace) tab.entries[tab.index] = location;
		else {
			tab.entries.splice(++tab.index, Infinity, location);
			tab.scroll = null;
		}
	}
	writeWorkspaceHistory(location, replace);
	renderWorkspaceTabs();
}

function tabNavigationAvailable() {
	if (!activeWorkspaceTab || switchingWorkspaceTab || restoringNavigation || loadingTable)
		return false;
	if (
		inlineEdit ||
		finishInlineRecord ||
		recordTitleDraft ||
		pendingWrites ||
		newRecord ||
		workspaceRoot.querySelector('dialog[open]:not(#workspace-search, #resource-dialog)')
	) {
		announce('Finish or cancel the open edit before switching tabs.');
		return false;
	}
	return true;
}

async function activateWorkspaceTab(tab, index = tab.index, focus = false) {
	if (!tabNavigationAvailable()) return false;
	if (tab === activeWorkspaceTab && index === tab.index) return true;
	switchingWorkspaceTab = true;
	const main = $('#iris-workspace-main');
	const sameTab = tab === activeWorkspaceTab;
	activeWorkspaceTab.scroll = { top: main.scrollTop, left: $('#database').scrollLeft };
	try {
		const target = tab.entries[index];
		if (!(await restoreNavigation(sameTab ? target : { ...target, sidebar: undefined })))
			return false;
		activeWorkspaceTab = tab;
		tab.index = index;
		if (!sameTab && tab.scroll) {
			main.scrollTop = tab.scroll.top;
			$('#database').scrollLeft = tab.scroll.left;
		}
		const location = workspaceLocation();
		tab.entries[index] = location;
		if (location.table) writeWorkspaceHistory(location, true);
		renderWorkspaceTabs(focus);
		return true;
	} finally {
		switchingWorkspaceTab = false;
	}
}

async function newWorkspaceTab() {
	if (!tabNavigationAvailable()) return;
	const tab = makeWorkspaceTab({ ...workspaceLocation(), row: null });
	const position = workspaceTabs.indexOf(activeWorkspaceTab) + 1;
	workspaceTabs.splice(position, 0, tab);
	if (await activateWorkspaceTab(tab)) openWorkspaceSearch();
	else workspaceTabs.splice(position, 1);
}

async function closeWorkspaceTab(tab) {
	if (!tab || !tabNavigationAvailable()) return;
	const position = workspaceTabs.indexOf(tab);
	if (tab === activeWorkspaceTab) {
		const next = workspaceTabs[position + 1] ?? workspaceTabs[position - 1];
		if (!next) {
			if (!(await activateWorkspaceTab(makeWorkspaceTab({ ...workspaceLocation(), row: null }))))
				return;
			workspaceTabs.push(activeWorkspaceTab);
		} else if (!(await activateWorkspaceTab(next))) return;
	}
	workspaceTabs.splice(position, 1);
	closedWorkspaceTabs.push({ tab, position });
	renderWorkspaceTabs(tab !== activeWorkspaceTab);
}

async function reopenWorkspaceTab() {
	if (!tabNavigationAvailable()) return;
	const closed = closedWorkspaceTabs.pop();
	if (!closed) return;
	const position = Math.min(closed.position, workspaceTabs.length);
	workspaceTabs.splice(position, 0, closed.tab);
	if (!(await activateWorkspaceTab(closed.tab, closed.tab.index, true))) {
		workspaceTabs.splice(position, 1);
		closedWorkspaceTabs.push(closed);
	}
}

function cycleWorkspaceTab(step, focus = false) {
	if (workspaceTabs.length < 2) return;
	const next =
		(workspaceTabs.indexOf(activeWorkspaceTab) + step + workspaceTabs.length) %
		workspaceTabs.length;
	void activateWorkspaceTab(workspaceTabs[next], workspaceTabs[next].index, focus);
}

function moveWorkspaceHistory(step) {
	if (!activeWorkspaceTab) return;
	const next = activeWorkspaceTab.index + step;
	if (next >= 0 && next < activeWorkspaceTab.entries.length)
		void activateWorkspaceTab(activeWorkspaceTab, next);
}

let recordLoadSequence = 0;
async function loadWorkspaceRecord(table, id) {
	const request = ++recordLoadSequence;
	const placeholder = $('#record-loading');
	placeholder.innerHTML = workspaceSkeleton('Opening record', 4, 2);
	placeholder.hidden = false;
	try {
		const row = await backend.loadRecord(table, id);
		return request === recordLoadSequence && table === activeTableId ? row : null;
	} finally {
		if (request === recordLoadSequence) placeholder.hidden = true;
	}
}
async function restoreNavigation(location) {
	restoringNavigation = true;
	try {
		closeMenu();
		if ($('#resource-dialog').open && !(await closeResourceDialog?.())) {
			return false;
		}
		for (const dialog of workspaceRoot.querySelectorAll('dialog[open]')) dialog.close('cancel');
		if (location.table && location.row && backend?.resolveRecordLink) {
			try {
				const { destination } = await backend.resolveRecordLink(location.table, location.row);
				if (
					destination &&
					(destination.table !== location.table || destination.row !== location.row)
				)
					location = { ...location, table: destination.table, row: destination.row, view: null };
			} catch (error) {
				showWriteError('Could not resolve the record link. ' + (error?.message ?? error));
				return false;
			}
		}
		const needsTable =
			!activeTableId ||
			location.table !== activeTableId ||
			(location.view ?? null) !== (currentView()?.id ?? null);
		if (
			needsTable &&
			!(await openLocalTable(location.table ?? undefined, location.view ?? undefined, {
				track: false
			}))
		) {
			return false;
		}
		if (typeof location.sidebar === 'boolean' && location.sidebar !== sidebarIsOpen())
			setSidebar(location.sidebar, false);
		if (currentView()?.type === 'calendar' && /^\d{4}-\d{2}$/.test(location.month ?? '')) {
			showMonth = localDate(location.month + '-01');
			database();
		}
		let row = location.row && findRecord(location.row);
		if (!row && location.row && backend?.loadRecord) {
			try {
				remoteRecord = await loadWorkspaceRecord(activeTableId, location.row);
				row = remoteRecord;
			} catch (error) {
				showWriteError('Could not open record. ' + (error?.message ?? error));
			}
		}
		if (row) {
			openRow(row.id);
			if (recordLayouts.some(([mode]) => mode === location.recordMode)) {
				recordMode = location.recordMode;
				applyRecordMode();
			}
		} else if (peekId !== null) closePeek(false);
		return true;
	} finally {
		restoringNavigation = false;
	}
}
window.irisWorkspaceReviewEdit = async (table, row, message) => {
	await restoreNavigation({ table, row });
	if (activeTableId === table && peekId === row) {
		recordNavigation();
		showWriteError(message, true);
	}
};
async function installNavigation() {
	const params = new URLSearchParams(window.location.search);
	const initial = { table: params.get('table'), view: params.get('view'), row: params.get('row') };
	await restoreNavigation(initial);
	activeWorkspaceTab = makeWorkspaceTab(workspaceLocation());
	workspaceTabs.push(activeWorkspaceTab);
	if (activeTableId) writeWorkspaceHistory(workspaceLocation(), true);
	renderWorkspaceTabs();

	window.addEventListener('popstate', async (event) => {
		if (!tabNavigationAvailable()) {
			if (activeTableId) writeWorkspaceHistory(workspaceLocation(), true);
			return;
		}
		const route = event.state?.irisTab;
		const tab = workspaceTabs.find((item) => item.id === route?.id);
		if (tab?.entries[route.index]) {
			await activateWorkspaceTab(tab, route.index);
		} else if (await restoreNavigation(event.state?.irisWorkspace ?? {})) {
			recordNavigation(true);
		}
	});
}

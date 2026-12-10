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
function recordNavigation(replace = false) {
	if (restoringNavigation) return;
	const location = workspaceLocation();
	if (!location.table) return;
	const url = new URL(window.location.href);
	for (const field of ['table', 'view', 'row']) {
		if (location[field]) url.searchParams.set(field, location[field]);
		else url.searchParams.delete(field);
	}
	if (
		JSON.stringify(history.state?.irisWorkspace) === JSON.stringify(location) &&
		url.href === window.location.href
	)
		return;
	const state = { ...history.state, irisWorkspace: location };
	if (replace) history.replaceState(state, '', url);
	else history.pushState(state, '', url);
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
	const before = workspaceLocation();
	restoringNavigation = true;
	try {
		closeMenu();
		if ($('#resource-dialog').open && !(await closeResourceDialog?.())) {
			restoringNavigation = false;
			recordNavigation(true);
			return;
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
				return;
			}
		}
		const needsTable =
			!activeTableId || location.table !== activeTableId || location.view !== currentView()?.id;
		if (
			needsTable &&
			!(await openLocalTable(location.table ?? undefined, location.view ?? undefined, {
				track: false
			}))
		) {
			if (before.table) {
				restoringNavigation = false;
				recordNavigation(true);
			}
			return;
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
	window.addEventListener(
		'popstate',
		(event) => void restoreNavigation(event.state?.irisWorkspace ?? {})
	);
	await restoreNavigation(initial);
	recordNavigation(true);
}

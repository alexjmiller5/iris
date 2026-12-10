let activeTableId = null;
let tableEntries = [];
let remoteRecord = null;
let loadSequence = 0;
let loadingTable = false;
let moreRows = false;
let loadedOffset = 0;

let deferredTableContinuation = false;
const tableContinuationObserver = new IntersectionObserver(
	([entry]) => {
		if (!entry?.isIntersecting || !entry.target.isConnected) return;
		if (writingOrEditing() || loadingTable) {
			deferredTableContinuation = true;
			return;
		}
		void openLocalTable(activeTableId, currentView()?.id ?? current, { append: true });
	},
	{ root: document.querySelector('#iris-workspace-main'), rootMargin: '0px 0px 800px 0px' }
);

function readPreference(key) {
	try {
		return JSON.parse(localStorage.getItem(key));
	} catch {
		return null;
	}
}
function writePreference(key, value) {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {}
}
function viewIdentity(view) {
	return view.id ?? view.name;
}
function viewOrderPreference(table) {
	return 'iris.workspace.view-order.' + table;
}
function orderViewTabs(table, items) {
	const order = readPreference(viewOrderPreference(table));
	if (!Array.isArray(order)) return items;
	const rank = new Map(order.map((id, index) => [id, index]));
	return items.sort(
		(a, b) =>
			(rank.get(viewIdentity(a)) ?? Number.MAX_SAFE_INTEGER) -
			(rank.get(viewIdentity(b)) ?? Number.MAX_SAFE_INTEGER)
	);
}
function viewPreference(table, view) {
	return 'iris.workspace.layout.' + table + '.' + (view.id ?? view.name);
}
function setFavorite(id, favorite) {
	if (!id) return;
	const favorites = new Set(readPreference('iris.workspace.favorites') ?? []);
	if (favorite) favorites.add(id);
	else favorites.delete(id);
	writePreference('iris.workspace.favorites', [...favorites]);
	const entry = tableEntries.find((table) => table.id === id);
	if (entry) entry.favorite = favorite;
}
function tableLinks(favorites) {
	return tableEntries
		.filter((table) => !favorites || table.favorite)
		.map((table) =>
			action(
				'open-table',
				'',
				icon('table') + '<span>' + esc(table.title) + '</span>',
				table.id === activeTableId ? 'active' : '',
				'data-table="' +
					esc(table.id) +
					'"' +
					(table.id === activeTableId ? ' aria-current="page"' : '')
			)
		)
		.join('');
}
function writingOrEditing() {
	return (
		pendingWrites > 0 ||
		Boolean(inlineEdit || finishInlineRecord || recordTitleDraft || newRecord || stripPointer) ||
		document.activeElement?.matches('.record-title:not([readonly])') ||
		!$('#menu').hidden ||
		$('#view-options').open ||
		$('#add-property-dialog').open ||
		$('#add-view-dialog').open ||
		Boolean($('#column-description-repair')) ||
		$('#resource-dialog').open ||
		workspaceSearch.open
	);
}
function flushDeferredRefresh() {
	if (writingOrEditing() || loadingTable) return;
	if (deferredRefresh) {
		deferredRefresh = false;
		void openLocalTable(activeTableId ?? undefined, currentView()?.id ?? current ?? undefined, {
			refresh: true
		});
	} else if (deferredTableContinuation) {
		deferredTableContinuation = false;
		const continuation = $('#database .table-continuation');
		if (continuation) {
			tableContinuationObserver.unobserve(continuation);
			tableContinuationObserver.observe(continuation);
		}
	}
}
window.irisWorkspaceRefresh = () => {
	deferredRefresh = true;
	flushDeferredRefresh();
};

function showWorkspaceStatus(message) {
	const status = $('#workspace-status');
	status.textContent = message;
	status.hidden = !message;
}
function canCreate() {
	return (
		writable && Boolean(activeTableId) && columns.some((col) => col.id === 'name' && !col.readOnly)
	);
}
function installTable(payload, refreshing) {
	const favorites = new Set(readPreference('iris.workspace.favorites') ?? []);
	tableEntries = payload.tables.map((table) => ({ ...table, favorite: favorites.has(table.id) }));
	const sameTable = (payload.table ?? null) === activeTableId;
	if (!sameTable) remoteRecord = null;
	activeTableId = payload.table || null;
	favorite = favorites.has(activeTableId);
	title = payload.title || 'Iris workspace';
	writable = Boolean(activeTableId) && !payload.readOnly;
	viewCreationError = payload.viewCreationError ?? 'Choose a table.';
	options = payload.options ?? {};
	rows = payload.rows ?? [];
	moreRows = Boolean(payload.more);
	loadedOffset = rows.length;
	catalogColumns = (payload.columns ?? []).map((col) => ({
		...col,
		width: Number.isFinite(col.width) ? Math.min(620, Math.max(42, col.width)) : 145
	}));
	columns = [...catalogColumns];
	views = orderViewTabs(
		activeTableId,
		(payload.views ?? []).map((view) => ({
			...view,
			...readPreference(viewPreference(activeTableId, view))
		}))
	);
	if (activeTableId && !views.length)
		views = [
			{
				name: 'Table',
				type: 'table',
				...readPreference(viewPreference(activeTableId, { name: 'Table' }))
			}
		];
	current =
		(
			views.find((view) => view.id === payload.activeView || view.name === payload.activeView) ??
			views[0]
		)?.name ?? null;
	applyViewLayout(currentView());
	if (columns.some((col) => col.id === 'name')) hiddenColumns.delete('name');
	if (!refreshing || !sameTable) {
		query = '';
		searchOpen = false;
		clearSelection();
	}
	if (peekId !== null) {
		if (findRecord(peekId)) peek();
		else closePeek(false);
	}
	refresh();
	showWorkspaceStatus(
		activeTableId
			? ''
			: tableEntries.length
				? 'Choose a table.'
				: 'Connect to a hub to browse a workspace.'
	);
}

async function openLocalTable(id, view, { refresh = false, track = true, append = false } = {}) {
	if (!backend) {
		showWorkspaceStatus('Workspace connection is unavailable.');
		return false;
	}
	if (
		!refresh &&
		(inlineEdit || finishInlineRecord || recordTitleDraft || pendingWrites || newRecord)
	) {
		showWriteError('Finish or cancel your edit before switching tables.', Boolean(newRecord));
		return false;
	}
	if (append && loadingTable) return false;
	const request = ++loadSequence;
	loadingTable = true;
	const db = $('#database');
	const placeholder = $('#workspace-loading');
	const continuation = append ? db.querySelector('.table-continuation') : null;
	db.setAttribute('aria-busy', 'true');
	if (!refresh && !append) {
		showWorkspaceStatus('');
		placeholder.setAttribute('aria-label', 'Opening table');
		placeholder.innerHTML = skeletonRows(6, 5);
		placeholder.hidden = false;
		db.hidden = true;
	} else if (continuation) {
		continuation.classList.add('fetching');
		continuation.innerHTML = workspaceSkeleton('Loading more rows', 2, 5);
	}
	try {
		const payload = await backend.load(
			id,
			view,
			append ? loadedOffset : undefined,
			refresh && id === activeTableId && currentView()?.type === 'table' ? loadedOffset : undefined
		);
		if (request !== loadSequence) return false;
		if ((refresh || append) && writingOrEditing()) {
			if (append) deferredTableContinuation = true;
			else deferredRefresh = true;
			return false;
		}
		db.hidden = false;
		const scroller = $('#iris-workspace-main');
		const scrollTop = scroller.scrollTop;
		if (append) {
			const ids = new Set(rows.map((row) => row.id));
			const next = payload.rows ?? [];
			rows.push(...next.filter((row) => !ids.has(row.id)));
			moreRows = Boolean(payload.more);
			loadedOffset += next.length;
			database();
		} else {
			if (!refresh) {
				closeMenu();
				if (peekId !== null) closePeek(false);
			}
			installTable(payload, refresh);
			if (!refresh) scroller.scrollTop = 0;
			if (track) recordNavigation(refresh || !history.state?.irisWorkspace);
		}
		if (append || refresh) scroller.scrollTop = scrollTop;
		return true;
	} catch (error) {
		if (request === loadSequence) {
			showWorkspaceStatus('Could not load workspace. ' + (error?.message ?? error));
		}
		return false;
	} finally {
		if (request === loadSequence) {
			loadingTable = false;
			db.setAttribute('aria-busy', 'false');
			placeholder.hidden = true;
			db.hidden = false;
			continuation?.classList.remove('fetching');
			continuation?.replaceChildren();
			flushDeferredRefresh();
		}
	}
}

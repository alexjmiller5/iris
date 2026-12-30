let activeTableId = null;
let tableEntries = [];
const legacyFavoritesKey = 'iris.workspace.favorites';
let favoriteState = { pins: [], unavailable: 'Connecting to Soma.' };
let remoteRecord = null;
let loadSequence = 0;
let loadingTable = false;
let hasViewIcons = false;
let moreRows = false;
/** A recent-row window's label, hub cursor and reachability, or null for a fully synced table. */
let hubWindow = null;
let downloading = false;
/** The open table shows only what was already known about it; its rows are still loading. */
let outlined = false;
const hubOfflineMessage =
	'Showing recent rows only (hub unreachable). Hub search is off until it reconnects.';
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
	{ root: document.querySelector('#iris-workspace-main'), rootMargin: '0px 0px 3600px 0px' }
);

const preferences = new Map();
let preferencesReady = false;
let preferenceWrites = 0;
window.irisReplicaPreference = () => readPreference('iris:replica');
function readPreference(key) {
	return preferences.get(key);
}
function readLegacyPreference(key) {
	try {
		return JSON.parse(localStorage.getItem(key));
	} catch {
		return null;
	}
}
function writePreference(key, value, table, legacy = false) {
	const previous = preferences.get(key);
	if (!legacy && JSON.stringify(previous) === JSON.stringify(value)) return;
	preferences.set(key, structuredClone(value));
	if (!preferencesReady) {
		showWriteError('Connect to a Soma workspace with Iris preferences to save this setting.');
		return;
	}
	preferenceWrites++;
	return backend
		.savePreference(key, value, table, legacy)
		.then(() => true)
		.catch((error) => {
			showWriteError(
				error?.violations?.[0]?.message || error?.message || 'Could not save this preference.'
			);
			if (!legacy) deferredRefresh = true;
			return false;
		})
		.finally(() => {
			preferenceWrites--;
			flushDeferredRefresh();
		});
}
function installPreferences(values, table, items) {
	preferencesReady = values != null;
	if (!preferencesReady) return;
	function installLegacy(storageKey, entries, scope) {
		const pending = entries.flatMap(([key, legacy]) => {
			preferences.delete(key);
			if (Object.hasOwn(values, key)) {
				preferences.set(key, values[key]);
				return [];
			}
			return legacy == null ? [] : [writePreference(key, legacy, scope, true)];
		});
		if (!entries.some(([, legacy]) => legacy != null)) return;
		void Promise.all(pending).then((results) => {
			if (!results.every(Boolean)) return;
			try {
				localStorage.removeItem(storageKey);
			} catch {}
		});
	}
	for (const key of ['iris.appearance', 'iris.workspace.record-layout', 'iris:replica']) {
		const legacy = key === 'iris.appearance' ? readLegacyAppearance() : readLegacyPreference(key);
		installLegacy(key, [[key, legacy]]);
	}
	if (table) {
		const key = pageDefaultsKey(table);
		preferences.delete(key);
		if (Object.hasOwn(values, key)) preferences.set(key, values[key]);
		const tabs = viewOrderPreference(table);
		installLegacy(tabs, [[tabs, readLegacyPreference(tabs)]], table);
		for (const view of items) {
			const key = viewPreference(table, view);
			const legacy = readLegacyPreference(key);
			installLegacy(
				key,
				[
					[key, legacy?.layout],
					[viewQueryPreference(table, view), legacy?.queryDefinition],
					[viewRowOrderPreference(table, view), undefined]
				],
				table
			);
		}
	}
	const recordLayout = readPreference('iris.workspace.record-layout');
	recordOpeningMode = ['center', 'side', 'full'].includes(recordLayout) ? recordLayout : 'center';
	applyIrisAppearance(readPreference('iris.appearance'));
	layoutSidebar();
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
function viewQueryPreference(table, view) {
	return 'iris.workspace.query.' + table + '.' + viewIdentity(view);
}
function viewRowOrderPreference(table, view) {
	return 'iris.workspace.row-order.' + table + '.' + viewIdentity(view);
}
function activeFavoritePins() {
	return favoriteState.pins.filter((pin) => !pin.deleted_at && !pin.unavailable);
}

async function loadTableFavorites(tables) {
	if (!tables.length || !backend.loadFavorites) return favoriteState;
	const cached = readLegacyPreference(legacyFavoritesKey);
	const knownTables = new Set(tables.map(({ id }) => id));
	const legacy = Array.isArray(cached)
		? [...new Set(cached.filter((id) => knownTables.has(id)))]
		: [];
	try {
		const state = await backend.loadFavorites(legacy);
		if (!state.unavailable && cached !== null) {
			try {
				localStorage.removeItem(legacyFavoritesKey);
			} catch {}
		}
		return state;
	} catch (error) {
		return {
			pins: favoriteState.pins,
			unavailable: error?.message || 'Could not load Soma favorites.'
		};
	}
}

function applyTableFavorites() {
	const selected = new Set(activeFavoritePins().map((pin) => pin.tbl));
	const legacy = favoriteState.unavailable ? readLegacyPreference(legacyFavoritesKey) : null;
	if (Array.isArray(legacy)) for (const id of legacy) selected.add(id);
	for (const table of tableEntries) table.favorite = selected.has(table.id);
	favorite = selected.has(activeTableId);
}

async function toggleFavorite(button) {
	if (!activeTableId || favoriteState.unavailable || pendingWrites || !backend.saveFavorite) return;
	const table = activeTableId;
	const next = !favorite;
	const previous = favoriteState.pins.find((pin) => pin.tbl === table);
	pendingWrites++;
	button.disabled = true;
	clearWriteError();
	try {
		favoriteState = await backend.saveFavorite(table, next, previous);
		applyTableFavorites();
		sidebar();
		renderTop();
		$('#top [data-action=favorite]')?.focus({ preventScroll: true });
	} catch (error) {
		showWriteError(
			error?.violations?.map((violation) => violation.message).join(' ') ||
				error?.message ||
				'Could not update Soma favorites.'
		);
	} finally {
		pendingWrites--;
		button.disabled = false;
		flushDeferredRefresh();
	}
}
function tableLinks(section) {
	const favorites = section === 'favorite';
	const ordered =
		favorites && !favoriteState.unavailable
			? activeFavoritePins().flatMap((pin) => tableEntries.filter((table) => table.id === pin.tbl))
			: tableEntries.filter((table) =>
					favorites ? table.favorite : Boolean(table.sqlView) === (section === 'calculated')
				);
	return ordered
		.map((table) =>
			action(
				'open-table',
				'',
				(viewMark(table) || icon('table')) +
					'<span>' +
					esc(table.title) +
					'</span>' +
					tableMark(table),
				table.id === activeTableId ? 'active' : '',
				'data-table="' +
					esc(table.id) +
					'"' +
					(table.id === activeTableId ? ' aria-current="page"' : '')
			)
		)
		.join('');
}
/** `opening`: rows are arriving for an outline, which an open search or page can sit above. */
function writingOrEditing(allowQueryDialog = false, opening = false) {
	return (
		pendingWrites > 0 ||
		preferenceWrites > 0 ||
		Boolean(
			inlineEdit ||
			finishInlineRecord ||
			recordTitleDraft ||
			newRecord ||
			stripPointer ||
			resizing ||
			calendarDrag
		) ||
		(!opening &&
			(document.activeElement?.matches('.record-title:not([readonly])') || workspaceSearch.open)) ||
		(!$('#menu').hidden && !(allowQueryDialog && $('#menu .group-options'))) ||
		($('#view-options').open && !allowQueryDialog) ||
		$('#add-property-dialog').open ||
		$('#add-view-dialog').open ||
		Boolean($('#column-description-repair')) ||
		$('#resource-dialog').open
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
		writable &&
		!outlined &&
		Boolean(activeTableId) &&
		columns.some((col) => col.id === 'name' && !col.readOnly)
	);
}
function installTable(payload, refreshing) {
	tableEntries = payload.tables;
	if (payload.favorites) favoriteState = payload.favorites;
	const sameTable = (payload.table ?? null) === activeTableId;
	const sameView = current === payload.activeView;
	if (!sameTable) remoteRecord = null;
	activeTableId = payload.table || null;
	applyTableFavorites();
	hasViewIcons = Boolean(payload.hasViewIcons);
	defaultViewId = payload.defaultView ?? null;
	chartMarkers = payload.chartMarkers ?? null;
	chartValues = payload.chartValues ?? [];
	title = payload.title || 'Iris workspace';
	writable = Boolean(activeTableId) && !payload.readOnly;
	viewCreationError = payload.viewCreationError ?? 'Choose a table.';
	options = payload.options ?? {};
	rows = payload.rows ?? [];
	groupTree = payload.groups ?? null;
	moreRows = Boolean(payload.more);
	hubWindow = payload.window ?? null;
	downloading = Boolean(payload.downloading);
	outlined = Boolean(payload.outline);
	if (hubWindow?.unreachable) showWorkspaceStatus(hubOfflineMessage);
	else if ($('#workspace-status')?.textContent === hubOfflineMessage) showWorkspaceStatus('');
	loadedOffset = rows.length;
	newlyCreatedRowIds.clear();
	if (refreshing && sameTable && sameView) {
		const retained = payload.retainedRows ?? [];
		for (const row of retained) newlyCreatedRowIds.add(row.id);
		if (retained.length) rows = rows.concat(retained);
	}
	catalogColumns = (payload.columns ?? []).map((col) => ({
		...col,
		width: Number.isFinite(col.width) ? Math.min(620, Math.max(42, col.width)) : 145
	}));
	columns = [...catalogColumns];
	if (!outlined) installPreferences(payload.preferences, activeTableId, payload.views ?? []);
	// Values already in memory are newer than an outline's.
	else
		for (const [key, value] of Object.entries(payload.preferences ?? {}))
			if (!preferences.has(key)) preferences.set(key, value);
	views = orderViewTabs(
		activeTableId,
		(payload.views ?? []).map((view) => ({
			...view,
			layout: readPreference(viewPreference(activeTableId, view)),
			queryDefinition: readPreference(viewQueryPreference(activeTableId, view)),
			rowOrder: readPreference(viewRowOrderPreference(activeTableId, view))
		}))
	);
	if (activeTableId && !views.length)
		views = [
			{
				name: 'Table',
				type: 'table'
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
		if (linkedPage) void refreshLinkedPage();
		else if (refreshing && remoteRecord?.id === peekId && findRecord(peekId) === remoteRecord) {
			peek();
			void refreshRemoteRecord();
		} else if (findRecord(peekId)) peek();
		else closePeek(false);
	}
	refresh();
	showWorkspaceStatus(
		activeTableId
			? payload.groupError
				? 'This view could not be grouped, so its rows show ungrouped. ' + payload.groupError
				: ''
			: tableEntries.length
				? 'Choose a table.'
				: 'Connect to a hub to browse a workspace.'
	);
}

async function refreshLinkedPage() {
	const page = linkedPage;
	const fresh = await backend.loadReference(page.table, page.row.id).catch(() => null);
	if (linkedPage !== page) return;
	if (!fresh) return closePeek(false);
	if (writingOrEditing()) return;
	linkedPage = fresh;
	peek();
}
/** An open page outside the loaded rows: the table refresh does not bring its new values. */
async function refreshRemoteRecord() {
	const page = remoteRecord;
	const fresh = await backend.loadRecord(activeTableId, page.id).catch(() => null);
	if (!fresh || remoteRecord !== page || peekId !== page.id) return;
	if (writingOrEditing()) {
		deferredRefresh = true;
		return;
	}
	remoteRecord = fresh;
	peek();
}
const workspaceTableSnapshots = new Map();
function workspaceTableKey(table, view) {
	return JSON.stringify([table, view ?? null]);
}

/** Keep a loaded page for the tabs on it, also when another tab was opened before it arrived. */
function rememberTableSnapshot(payload, revision, scope) {
	if (
		!scope ||
		!payload.table ||
		revision === undefined ||
		revision !== backend.tableSnapshotRevision?.()
	)
		return;
	const view = payload.views.find((item) => item.name === payload.activeView)?.id;
	const key = workspaceTableKey(payload.table, view);
	workspaceTableSnapshots.delete(key);
	workspaceTableSnapshots.set(key, { revision, scope, payload: structuredClone(payload) });
	if (workspaceTableSnapshots.size > 6)
		workspaceTableSnapshots.delete(workspaceTableSnapshots.keys().next().value);
}

async function openLocalTable(
	id,
	view,
	{
		refresh = false,
		track = true,
		append = false,
		allowQueryDialog = false,
		reuseTable = false
	} = {}
) {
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
	const opening = !refresh && !append;
	if (opening && track) startNavigation();
	const revision = backend.tableSnapshotRevision?.();
	const scope = workspaceTabsKey();
	const cached = reuseTable && scope && workspaceTableSnapshots.get(workspaceTableKey(id, view));
	const retainedIds = new Set(refresh ? newlyCreatedRowIds : []);
	const request = ++loadSequence;
	const db = $('#database');
	if (cached && revision !== undefined && cached.revision === revision && cached.scope === scope) {
		if (peekId !== null) closePeek(false);
		installTable(structuredClone(cached.payload), false);
		$('#iris-workspace-main').scrollTo(0, 0);
		loadingTable = false;
		$('#workspace-loading').hidden = true;
		db.hidden = false;
		db.setAttribute('aria-busy', 'false');
		return true;
	}
	loadingTable = true;
	const placeholder = $('#workspace-loading');
	const outline = opening && backend.outline?.(id, view);
	const continuation = append ? db.querySelector('.table-continuation') : null;
	db.setAttribute('aria-busy', 'true');
	if (outline) {
		closeMenu();
		if (peekId !== null) closePeek(false);
		installTable(outline, false);
		$('#iris-workspace-main').scrollTo(0, 0);
		placeholder.hidden = true;
		db.hidden = false;
		if (track) recordNavigation(!history.state?.irisWorkspace);
	} else if (opening) {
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
			refresh && id === activeTableId && currentView()?.type === 'table' ? loadedOffset : undefined,
			[...retainedIds],
			groupStateFor(id, refresh)
		);
		if (!append && !(payload.groups && query)) rememberTableSnapshot(payload, revision, scope);
		if (!append && request === loadSequence)
			payload.favorites = await loadTableFavorites(payload.tables);
		if (request !== loadSequence) return false;
		if (refresh && [...newlyCreatedRowIds].some((id) => !retainedIds.has(id))) {
			deferredRefresh = true;
			return false;
		}
		if ((refresh || append || outline) && writingOrEditing(allowQueryDialog, Boolean(outline))) {
			if (append) deferredTableContinuation = true;
			else deferredRefresh = true;
			return Boolean(outline);
		}
		db.hidden = false;
		const scroller = $('#iris-workspace-main');
		const scrollTop = scroller.scrollTop;
		if (append) {
			const next = payload.rows ?? [];
			const promoted = new Set(
				next.filter((row) => newlyCreatedRowIds.delete(row.id)).map((row) => row.id)
			);
			if (promoted.size) rows = rows.filter((row) => !promoted.has(row.id));
			const ids = new Set(rows.map((row) => row.id));
			rows.push(...next.filter((row) => !ids.has(row.id)));
			moreRows = Boolean(payload.more);
			loadedOffset += next.length;
			database({ append: !promoted.size });
		} else {
			if (opening && !outline) {
				closeMenu();
				if (peekId !== null) closePeek(false);
			}
			// Rows joining an outline keep what was opened or typed above it meanwhile.
			installTable(payload, refresh || Boolean(outline));
			if (opening && !outline) scroller.scrollTo(0, 0);
			if (track) recordNavigation(refresh || Boolean(outline) || !history.state?.irisWorkspace);
		}
		if (append || refresh) scroller.scrollTop = scrollTop;
		return true;
	} catch (error) {
		if (request === loadSequence) {
			showWorkspaceStatus('Could not load workspace. ' + (error?.message ?? error));
			// Nothing is on its way any more.
			if (outlined)
				for (const ghost of db.querySelectorAll('.ghost-row, .loading-skeleton')) ghost.remove();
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

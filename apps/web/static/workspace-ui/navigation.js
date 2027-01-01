let restoringNavigation = false;
let navigationSequence = 0;
/** The latest navigation owns the screen; anything still loading for an earlier one is dropped. */
function startNavigation(restoring = false) {
	restoringNavigation = restoring;
	recordLoadSequence++;
	$('#record-loading').hidden = true;
	return ++navigationSequence;
}
function workspaceLocation() {
	return {
		table: activeTableId,
		view: currentView()?.id ?? null,
		row: peekId === newRecord?.id ? null : peekId,
		rowTable: linkedPage?.table ?? null,
		recordMode: recordMode,
		resource: openedResource,
		month: currentView()?.type === 'calendar' ? dateKey(showMonth).slice(0, 7) : null,
		sidebar: sidebarIsOpen()
	};
}
const workspaceTabs = [];
const closedWorkspaceTabs = [];
let activeWorkspaceTab;
let workspaceTabAnchor;
let workspaceTabRange = new Set();
let workspaceTabDrag;
let workspaceTabTouched = false;
let renderedWorkspaceTabs;

function workspaceTabsKey() {
	return backend?.tabStorageScope?.()
		? 'iris.workspace.tabs.v1:' + backend.tabStorageScope()
		: null;
}

function saveWorkspaceTabs() {
	const key = workspaceTabsKey();
	if (!key) return;
	const destinations = workspaceTabs.flatMap((tab) => {
		const { table, view } = tab.entries[tab.index];
		return table ? [{ table, view, active: tab === activeWorkspaceTab }] : [];
	});
	try {
		if (destinations.length) localStorage.setItem(key, JSON.stringify(destinations));
	} catch {}
}

function readWorkspaceTabs() {
	const key = workspaceTabsKey();
	if (!key) return [];
	try {
		const saved = JSON.parse(localStorage.getItem(key));
		return Array.isArray(saved)
			? saved.filter(
					(entry) =>
						entry &&
						tableEntries.some(({ id }) => id === entry.table) &&
						(entry.view == null || typeof entry.view === 'string')
				)
			: [];
	} catch {
		return [];
	}
}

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
	// Replacing the tab under a finger would end its touch.
	if (workspaceTabDrag || workspaceTabTouched) return;
	const list = $('#workspace-tabs');
	focus ||= list.contains(document.activeElement);
	const markup = workspaceTabs
		.map((tab) => {
			const label = tabTitle(tab);
			const selected = tab === activeWorkspaceTab;
			const table = tableEntries.find((entry) => entry.id === tab.entries[tab.index].table);
			const attrs = 'data-workspace-tab="' + tab.id + '"';
			return (
				'<div class="workspace-tab" data-tab-item="' +
				tab.id +
				'" data-selected="' +
				selected +
				'" data-in-range="' +
				workspaceTabRange.has(tab) +
				'">' +
				action(
					'switch-workspace-tab',
					label,
					'<span>' + esc(label) + '</span>' + viewMark(table) + tableMark(table),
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
	// Rows landing in the background must not replace a tab under a click or a drag.
	if (markup !== renderedWorkspaceTabs) list.innerHTML = renderedWorkspaceTabs = markup;
	const selected = list.querySelector('[aria-selected="true"]');
	if (selected) {
		const box = list.getBoundingClientRect();
		const item = selected.parentElement.getBoundingClientRect();
		if (item.left < box.left) list.scrollLeft += item.left - box.left;
		if (item.right > box.right) list.scrollLeft += item.right - box.right;
	}
	if (focus) selected?.focus({ preventScroll: true });
}

function selectWorkspaceTab(tab, extend) {
	const end = workspaceTabs.indexOf(tab);
	const anchor = workspaceTabs.indexOf(workspaceTabAnchor);
	if (extend && anchor >= 0) {
		workspaceTabRange = new Set(
			workspaceTabs.slice(Math.min(anchor, end), Math.max(anchor, end) + 1)
		);
		announce(workspaceTabRange.size + ' tabs selected.');
	} else {
		workspaceTabAnchor = tab;
		workspaceTabRange.clear();
	}
	renderWorkspaceTabs(true);
	void activateWorkspaceTab(tab, tab.index, true);
}

function workspaceTabGroup(tab) {
	return workspaceTabRange.has(tab)
		? workspaceTabs.filter((item) => workspaceTabRange.has(item))
		: [tab];
}

function reorderWorkspaceTabs(group, boundary) {
	const before = workspaceTabs.slice(0, boundary).filter((tab) => !group.includes(tab));
	const remaining = workspaceTabs.filter((tab) => !group.includes(tab));
	remaining.splice(before.length, 0, ...group);
	if (remaining.every((tab, index) => tab === workspaceTabs[index])) return;
	workspaceTabs.splice(0, workspaceTabs.length, ...remaining);
	saveWorkspaceTabs();
	renderWorkspaceTabs(true);
	announce(
		'Moved ' +
			(group.length === 1 ? tabTitle(group[0]) : group.length + ' tabs') +
			' to position ' +
			(before.length + 1) +
			'.'
	);
}

function moveWorkspaceTab(tab, direction) {
	const group = workspaceTabGroup(tab);
	const first = workspaceTabs.indexOf(group[0]);
	const last = workspaceTabs.indexOf(group.at(-1));
	reorderWorkspaceTabs(group, direction < 0 ? Math.max(0, first - 1) : last + 2);
}

/** The tab itself follows the pointer along the bar while the others slide out of its way. */
function installWorkspaceTabDrag() {
	const list = $('#workspace-tabs');
	let press = null;

	function begin() {
		// A touched tab is not redrawn, so touch selects on drop.
		if (!press.touch && !workspaceTabRange.has(press.tab)) selectWorkspaceTab(press.tab, false);
		const origin = list.getBoundingClientRect().left - list.scrollLeft;
		const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
		const group = workspaceTabRange.has(press.tab) ? workspaceTabGroup(press.tab) : [press.tab];
		const items = [...list.children].map((element, index) => {
			const { left, width } = element.getBoundingClientRect();
			return { element, tab: workspaceTabs[index], left: left - origin, width: width + gap };
		});
		const held = items.filter(({ tab }) => group.includes(tab));
		const rest = items.filter(({ tab }) => !group.includes(tab));
		const grabbed = held.findIndex(({ tab }) => tab === press.tab);
		const width = (some) => some.reduce((sum, item) => sum + item.width, 0);
		workspaceTabDrag = {
			group,
			items,
			held,
			rest,
			slot: null,
			size: width(held),
			start: held[grabbed].left - width(held.slice(0, grabbed)),
			min: items[0].left,
			max: items[0].left + width(rest)
		};
		for (const { element } of held) element.dataset.dragging = 'true';
		list.dataset.dragging = 'true';
		list.setPointerCapture(press.id);
		follow();
	}

	function place() {
		const drag = workspaceTabDrag;
		const shift = (item, left) => (item.element.style.translate = left - item.left + 'px');
		const moved = press.x - press.startX + list.scrollLeft - press.scroll;
		const block = Math.min(drag.max, Math.max(drag.min, drag.start + moved));
		let left = block;
		for (const item of drag.held) {
			shift(item, left);
			left += item.width;
		}
		// The slot whose resting place is nearest to the held tabs.
		let slot = 0;
		let edge = drag.min;
		for (const [index, item] of drag.rest.entries()) {
			if (block - edge <= item.width / 2) break;
			edge += item.width;
			slot = index + 1;
		}
		if (slot === drag.slot) return;
		drag.slot = slot;
		left = drag.min;
		drag.rest.forEach((item, index) => {
			if (index === slot) left += drag.size;
			shift(item, left);
			left += item.width;
		});
	}

	function follow() {
		if (!workspaceTabDrag) return;
		const box = list.getBoundingClientRect();
		if (press.x < box.left + 28) list.scrollLeft -= 8;
		else if (press.x > box.right - 28) list.scrollLeft += 8;
		place();
		press.frame = requestAnimationFrame(follow);
	}

	function end(commit) {
		if (!press) return;
		const { tab, touch, timer, frame } = press;
		clearTimeout(timer);
		cancelAnimationFrame(frame);
		workspaceTabTouched = false;
		const drag = workspaceTabDrag;
		if (!drag) {
			press = null;
			// After the click that follows a tap.
			if (touch) setTimeout(renderWorkspaceTabs, 0);
			return;
		}
		if (commit) place();
		press = null;
		workspaceTabDrag = null;
		const before = new Map(
			drag.items.map(({ element }) => [
				element.dataset.tabItem,
				element.getBoundingClientRect().left
			])
		);
		delete list.dataset.dragging;
		for (const { element } of drag.items) {
			delete element.dataset.dragging;
			element.style.translate = '';
		}
		if (commit) {
			const next = drag.rest[drag.slot];
			reorderWorkspaceTabs(
				drag.group,
				next ? workspaceTabs.indexOf(next.tab) : workspaceTabs.length
			);
			if (touch && !workspaceTabRange.has(tab)) selectWorkspaceTab(tab, false);
		}
		renderWorkspaceTabs();
		for (const element of list.children) {
			const distance = before.get(element.dataset.tabItem) - element.getBoundingClientRect().left;
			if (distance)
				animateSurface(element, [{ translate: distance + 'px' }, { translate: '0px' }], 180);
		}
		// The release must not also count as a click.
		const swallow = (event) => event.stopPropagation();
		window.addEventListener('click', swallow, { capture: true, once: true });
		setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
	}

	list.addEventListener('pointerdown', (event) => {
		const item = event.target.closest('[data-tab-item]');
		if (!item || event.button !== 0 || !event.isPrimary || press) return;
		if (event.target.closest('[data-action="close-workspace-tab"]')) return;
		const touch = (workspaceTabTouched = event.pointerType === 'touch');
		press = {
			id: event.pointerId,
			tab: workspaceTabs.find(({ id }) => id === item.dataset.tabItem),
			touch,
			startX: event.clientX,
			startY: event.clientY,
			x: event.clientX,
			scroll: list.scrollLeft,
			frame: 0,
			// A finger scrolls the bar, so it picks a tab up by holding it.
			timer: touch ? setTimeout(begin, 350) : 0
		};
	});
	document.addEventListener('pointermove', (event) => {
		if (event.pointerId !== press?.id) return;
		press.x = event.clientX;
		if (workspaceTabDrag) return;
		if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) < 5) return;
		if (press.touch) end(false);
		else if (workspaceTabs.length > 1) begin();
	});
	document.addEventListener('pointerup', (event) => {
		if (event.pointerId !== press?.id) return;
		press.x = event.clientX;
		end(true);
	});
	document.addEventListener('pointercancel', (event) => {
		if (event.pointerId === press?.id) end(false);
	});
	// Taking a finger over from the tab it pressed also reports a lost capture, on that tab.
	list.addEventListener('lostpointercapture', (event) => {
		if (event.target === list && event.pointerId === press?.id) end(false);
	});
	window.addEventListener('blur', () => end(false));
	window.addEventListener(
		'keydown',
		(event) => {
			if (!workspaceTabDrag) return;
			end(false);
			if (event.key !== 'Escape') return;
			event.preventDefault();
			event.stopImmediatePropagation();
		},
		true
	);
	list.addEventListener(
		'touchmove',
		(event) => {
			if (workspaceTabDrag) event.preventDefault();
		},
		{ passive: false }
	);
	list.addEventListener('contextmenu', (event) => {
		if (press?.touch) event.preventDefault();
	});
}

function writeWorkspaceHistory(location, replace) {
	const url = new URL(window.location.href);
	for (const field of ['table', 'view', 'row', 'rowTable']) {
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
	saveWorkspaceTabs();
	renderWorkspaceTabs();
}

function tabNavigationAvailable() {
	if (!activeWorkspaceTab) return false;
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

/** Show a tab at once. Its rows and open page load in the background. */
async function activateWorkspaceTab(tab, index = tab.index, focus = false) {
	if (!tabNavigationAvailable()) return false;
	if (tab === activeWorkspaceTab && index === tab.index) return true;
	if ($('#resource-dialog').open && !(await closeResourceDialog?.())) return false;
	const main = $('#iris-workspace-main');
	const sameTab = tab === activeWorkspaceTab;
	// A tab still loading has not reached its own scroll position yet.
	if (!outlined)
		activeWorkspaceTab.scroll = {
			top: main.scrollTop,
			left: main.scrollLeft,
			grid: $('#database').scrollLeft
		};
	activeWorkspaceTab = tab;
	tab.index = index;
	const target = tab.entries[index];
	if (peekId !== null && peekId !== target.row) closePeek(false);
	const restored = restoreNavigation(sameTab ? target : { ...target, sidebar: undefined }, true);
	if (target.table) writeWorkspaceHistory(target, true);
	saveWorkspaceTabs();
	renderWorkspaceTabs(focus);
	void restored.then((current) => {
		if (!current) return;
		if (!sameTab && tab.scroll) {
			main.scrollTo(tab.scroll.left, tab.scroll.top);
			$('#database').scrollLeft = tab.scroll.grid;
		}
		const location = workspaceLocation();
		tab.entries[index] = location;
		if (location.table) writeWorkspaceHistory(location, true);
		saveWorkspaceTabs();
		renderWorkspaceTabs();
	});
	return true;
}

function newWorkspaceTab() {
	if (tabNavigationAvailable()) openWorkspaceSearch(true);
}

async function startWorkspaceTabFromSearch() {
	if (!tabNavigationAvailable()) return false;
	const tab = makeWorkspaceTab({ ...workspaceLocation(), row: null, resource: null });
	const position = workspaceTabs.indexOf(activeWorkspaceTab) + 1;
	workspaceTabs.splice(position, 0, tab);
	if (await activateWorkspaceTab(tab)) {
		workspaceTabAnchor = tab;
		workspaceTabRange.clear();
		return true;
	}
	workspaceTabs.splice(position, 1);
	renderWorkspaceTabs();
	return false;
}

async function closeWorkspaceTab(tab) {
	if (!tab || !tabNavigationAvailable()) return;
	let position = workspaceTabs.indexOf(tab);
	if (tab === activeWorkspaceTab) {
		const next = workspaceTabs[position + 1] ?? workspaceTabs[position - 1];
		if (!next) {
			if (
				!(await activateWorkspaceTab(
					makeWorkspaceTab({ ...workspaceLocation(), row: null, resource: null })
				))
			)
				return;
			workspaceTabs.push(activeWorkspaceTab);
		} else if (!(await activateWorkspaceTab(next))) return;
		position = workspaceTabs.indexOf(tab);
		if (position < 0) return;
	}
	workspaceTabs.splice(position, 1);
	closedWorkspaceTabs.push({ tab, position });
	workspaceTabRange.delete(tab);
	if (workspaceTabAnchor === tab) workspaceTabAnchor = activeWorkspaceTab;
	saveWorkspaceTabs();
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
	const tab = activeWorkspaceTab;
	const next = tab.index + step;
	if (next >= 0 && next < tab.entries.length) void activateWorkspaceTab(tab, next);
}

let recordLoadSequence = 0;
async function loadWorkspaceRecord(table, id, load = backend.loadRecord) {
	const request = ++recordLoadSequence;
	const opened = activeTableId;
	const placeholder = $('#record-loading');
	placeholder.innerHTML = workspaceSkeleton('Opening record', 4, 2);
	placeholder.hidden = false;
	try {
		const row = await load(table, id);
		return request === recordLoadSequence && opened === activeTableId ? row : null;
	} finally {
		if (request === recordLoadSequence) placeholder.hidden = true;
	}
}
/** Resolves true once the location is on screen, or false when it failed or was superseded. */
async function restoreNavigation(location, reuseTable = false) {
	const navigation = startNavigation(true);
	const superseded = () => navigation !== navigationSequence;
	const showTable = () =>
		(activeTableId &&
			location.table === activeTableId &&
			(location.view ?? null) === (currentView()?.id ?? null)) ||
		openLocalTable(location.table ?? undefined, location.view ?? undefined, {
			track: false,
			reuseTable
		});
	try {
		closeMenu();
		if ($('#resource-dialog').open && !(await closeResourceDialog?.())) {
			return false;
		}
		if (superseded()) return false;
		for (const dialog of workspaceRoot.querySelectorAll('dialog[open]')) dialog.close('cancel');
		let opened;
		if (location.table && location.row && backend?.resolveRecordLink) {
			const resolved = backend.resolveRecordLink(location.rowTable ?? location.table, location.row);
			// A known table shows while its record link resolves.
			if (tableEntries.some(({ id }) => id === location.table)) opened = showTable();
			try {
				const { destination } = await resolved;
				if (superseded()) return false;
				if (location.rowTable) {
					if (destination)
						location = { ...location, rowTable: destination.table, row: destination.row };
				} else if (
					destination &&
					(destination.table !== location.table || destination.row !== location.row)
				) {
					if (destination.table !== location.table) opened = undefined;
					location = { ...location, table: destination.table, row: destination.row, view: null };
				}
			} catch (error) {
				if (superseded()) return false;
				showWriteError('Could not resolve the record link. ' + (error?.message ?? error));
				if (!opened) return false;
				location = { ...location, row: null };
			}
		}
		if (!(await (opened ?? showTable())) || superseded()) return false;
		if (typeof location.sidebar === 'boolean' && location.sidebar !== sidebarIsOpen())
			setSidebar(location.sidebar, false);
		if (currentView()?.type === 'calendar' && /^\d{4}-\d{2}$/.test(location.month ?? '')) {
			showMonth = localDate(location.month + '-01');
			database();
		}
		let linked = null;
		if (location.row && location.rowTable && location.rowTable !== activeTableId) {
			try {
				linked = await loadWorkspaceRecord(location.rowTable, location.row, backend.loadReference);
			} catch (error) {
				if (superseded()) return false;
				showWriteError('Could not open record. ' + (error?.message ?? error));
				location = { ...location, row: null };
			}
			if (superseded() || (!linked && location.row)) return false;
		}
		let row = linked?.row ?? (location.row && findRecord(location.row));
		if (!row && location.row && backend?.loadRecord) {
			try {
				const loaded = await loadWorkspaceRecord(activeTableId, location.row);
				if (superseded()) return false;
				row = remoteRecord = loaded;
			} catch (error) {
				if (superseded()) return false;
				showWriteError('Could not open record. ' + (error?.message ?? error));
			}
		}
		if (row) {
			openRow(row.id, true, linked);
			if (recordLayouts.some(([mode]) => mode === location.recordMode)) {
				recordMode = location.recordMode;
				applyRecordMode();
			}
		} else if (peekId !== null) closePeek(false);
		if (location.resource) restoreResource(location.resource);
		return true;
	} finally {
		if (!superseded()) restoringNavigation = false;
	}
}
function restoreResource({ row, column, id, inPeek }) {
	const col = pageColumns(inPeek).find((item) => item.id === column);
	if (!col || (inPeek && peekId !== row)) return;
	const chip = $(
		(inPeek ? '#peek' : '#database') +
			' [data-action="resource"][data-field="' +
			CSS.escape(column) +
			'"][data-row="' +
			CSS.escape(row) +
			'"][data-value="' +
			CSS.escape(id) +
			'"]'
	);
	void openResource(chip, { id: row }, col, id, inPeek);
}
window.irisWorkspaceReviewEdit = async (table, row, message) => {
	await restoreNavigation({ table, row });
	if (activeTableId === table && peekId === row) {
		recordNavigation();
		showWriteError(message, true);
	}
};
async function installNavigation() {
	installWorkspaceTabDrag();
	const params = new URLSearchParams(window.location.search);
	const initial = {
		table: params.get('table'),
		view: params.get('view'),
		row: params.get('row'),
		rowTable: params.get('rowTable')
	};
	await restoreNavigation(initial);
	const saved = readWorkspaceTabs();
	if (saved.length) {
		workspaceTabs.push(...saved.map(makeWorkspaceTab));
		const savedActive = saved.findIndex((entry) => entry.active);
		// Every open keeps the sidebar closed.
		if (!initial.table && savedActive >= 0)
			await restoreNavigation({ ...saved[savedActive], sidebar: undefined });
		const route = workspaceLocation();
		const match = saved.findIndex(
			(entry) => entry.table === route.table && entry.view === route.view
		);
		const position =
			saved[savedActive]?.table === route.table && saved[savedActive]?.view === route.view
				? savedActive
				: match;
		activeWorkspaceTab = workspaceTabs[position];
		if (activeWorkspaceTab) activeWorkspaceTab.entries[0] = route;
	}
	if (!activeWorkspaceTab) {
		activeWorkspaceTab = makeWorkspaceTab(workspaceLocation());
		workspaceTabs.push(activeWorkspaceTab);
	}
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

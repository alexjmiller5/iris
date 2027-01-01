const workspaceSearch = document.querySelector('#workspace-search');
const workspaceQuery = document.querySelector('#global-query');
const workspaceResults = document.querySelector('#workspace-results');
const workspaceSearchStatus = document.querySelector('#workspace-search-status');
const searchOptions = new Map();
let nextSearchOptionId = 0;
const recentSearchTargets = [];
let searchIndex = [];
let searchResults = [];
let activeSearchResult = 0;
let renderedSearchQuery;
let searchOpensWorkspaceTab = false;

function rememberSearchTarget(kind, id, table = activeTableId) {
	const key = table + ':' + kind + ':' + id;
	const previous = recentSearchTargets.indexOf(key);
	if (previous >= 0) recentSearchTargets.splice(previous, 1);
	recentSearchTargets.unshift(key);
	if (recentSearchTargets.length > 12) recentSearchTargets.pop();
}
function searchField(text, label = '', block = null) {
	const content = String(text ?? '').trim();
	return { text: content, folded: content.toLocaleLowerCase(), label, block };
}
function collectWorkspaceSearch() {
	const records = rows.map((row) => ({
		key: activeTableId + ':record:' + row.id,
		id: row.id,
		tableId: activeTableId,
		kind: 'record',
		heading: searchField(row.name || 'Untitled'),
		meta: title,
		details: columns
			.filter((col) => col.id !== 'name' && !col.system)
			.map((col) =>
				searchField(Array.isArray(row[col.id]) ? row[col.id].join(', ') : row[col.id], col.label)
			)
			.filter((field) => field.text)
	}));
	const tables = tableEntries.map((table) => ({
		key: table.id + ':table:' + table.id,
		id: table.id,
		tableId: table.id,
		kind: 'table',
		heading: searchField(table.title),
		meta: 'Table',
		details: []
	}));
	return [...records, ...tables];
}
function termsForSearch(value) {
	const terms = [...value.matchAll(/"([^"]+)"|[^\s"]+/g)].map((match) =>
		(match[1] ?? match[0]).toLocaleLowerCase().trim()
	);
	return [...new Set(terms.filter(Boolean))];
}
function findWorkspaceMatches(value, terms) {
	if (!terms.length) {
		const recent = recentSearchTargets
			.map((key) => searchIndex.find((entry) => entry.key === key))
			.filter(Boolean);
		return {
			items: (recent.length ? recent : searchIndex)
				.slice(0, 8)
				.map((entry) => ({ entry, details: [] })),
			count: 0
		};
	}
	const phrase = value.trim().toLocaleLowerCase().replace(/^"|"$/g, '');
	const matches = [];
	for (const entry of searchIndex) {
		const { heading } = entry;
		const details = entry.details
			.map((field) => ({
				field,
				coverage: terms.filter((term) => field.folded.includes(term)).length
			}))
			.filter((match) => match.coverage)
			.sort((a, b) => b.coverage - a.coverage)
			.map((match) => match.field);
		if (
			!terms.every(
				(term) =>
					heading.folded.includes(term) || details.some((field) => field.folded.includes(term))
			)
		)
			continue;
		const titleMatches = terms.filter((term) => heading.folded.includes(term)).length;
		const rank =
			heading.folded === phrase
				? 100
				: heading.folded.startsWith(phrase)
					? 80
					: titleMatches === terms.length
						? 60
						: titleMatches
							? 40
							: 20;
		matches.push({
			entry,
			details: details.slice(0, 2),
			rank: rank + (entry.kind === 'table' ? 15 : 0)
		});
	}
	matches.sort((a, b) => b.rank - a.rank);
	return { items: matches.slice(0, 30), count: matches.length };
}
function highlightSearchText(text, terms, excerpt = false) {
	const ranges = terms
		.map((term) => {
			const start = text.toLocaleLowerCase().indexOf(term);
			return [start, start + term.length];
		})
		.filter(([start]) => start >= 0)
		.sort((a, b) => a[0] - b[0]);
	const from = excerpt ? Math.max(0, (ranges[0]?.[0] ?? 0) - 32) : 0;
	const to = excerpt
		? Math.min(text.length, Math.max(from + 115, ranges[0]?.[1] ?? 0))
		: text.length;
	let output = from ? '…' : '',
		cursor = from;
	for (const [start, end] of ranges) {
		if (start < cursor || start >= to) continue;
		output +=
			esc(text.slice(cursor, start)) +
			'<mark>' +
			esc(text.slice(start, Math.min(end, to))) +
			'</mark>';
		cursor = Math.min(end, to);
	}
	return output + esc(text.slice(cursor, to)) + (to < text.length ? '…' : '');
}
function searchOption({ entry, details }, terms, index) {
	let option = searchOptions.get(entry.key);
	if (!option) {
		option = document.createElement('button');
		option.type = 'button';
		option.tabIndex = -1;
		option.setAttribute('role', 'option');
		option.setAttribute('aria-selected', 'false');
		option.id = 'workspace-result-' + nextSearchOptionId++;
		option.dataset.resultKind = entry.kind;
		option.innerHTML =
			'<span class="workspace-result-icon">' +
			icon(entry.kind === 'table' ? 'table' : 'file') +
			'</span><span class="workspace-result-body"><strong></strong>' +
			'<span class="workspace-result-snippet" hidden></span>' +
			'<span class="workspace-result-meta"></span></span>' +
			'<span class="workspace-result-open" aria-hidden="true">' +
			icon('open') +
			'</span>';
		searchOptions.set(entry.key, option);
	}
	option.dataset.resultIndex = index;
	const heading = option.querySelector('strong');
	const snippet = option.querySelector('.workspace-result-snippet');
	const meta = option.querySelector('.workspace-result-meta');
	const headingHTML = highlightSearchText(entry.heading.text, terms);
	const snippetHTML = details
		.map(
			(field) =>
				(field.label ? '<span class="match-field">' + esc(field.label) + '</span> ' : '') +
				highlightSearchText(field.text, terms, true)
		)
		.join(' <span aria-hidden="true">·</span> ');
	if (heading.innerHTML !== headingHTML) heading.innerHTML = headingHTML;
	if (snippet.innerHTML !== snippetHTML) snippet.innerHTML = snippetHTML;
	snippet.hidden = !snippetHTML;
	if (meta.textContent !== entry.meta) meta.textContent = entry.meta;
	return option;
}

function renderWorkspaceSearch() {
	const value = workspaceQuery.value;
	const terms = termsForSearch(value);
	const { items, count } = findWorkspaceMatches(value, terms);
	const previousKey =
		value === renderedSearchQuery ? searchResults[activeSearchResult]?.entry.key : undefined;
	renderedSearchQuery = value;
	const label = terms.length
		? count > items.length
			? 'Showing ' + items.length + ' of ' + count
			: count + ' ' + (count === 1 ? 'result' : 'results')
		: recentSearchTargets.some((key) => searchIndex.some((entry) => entry.key === key))
			? 'Recently opened'
			: 'Workspace';
	if (workspaceSearchStatus.textContent !== label) workspaceSearchStatus.textContent = label;

	const keys = new Set(items.map(({ entry }) => entry.key));
	for (const [key, option] of searchOptions) {
		if (!keys.has(key)) {
			option.remove();
			searchOptions.delete(key);
		}
	}
	items.forEach((item, index) => {
		const option = searchOption(item, terms, index);
		const position = workspaceResults.children[index] ?? null;
		if (option !== position) workspaceResults.insertBefore(option, position);
	});

	searchResults = items;
	const keptIndex = items.findIndex(({ entry }) => entry.key === previousKey);
	if (keptIndex === -1) workspaceResults.scrollTop = 0;
	selectWorkspaceResult(Math.max(keptIndex, 0), false);
}

function selectWorkspaceResult(index, scroll = true) {
	if (!searchResults.length) {
		activeSearchResult = -1;
		workspaceQuery.removeAttribute('aria-activedescendant');
		return;
	}
	activeSearchResult = (index + searchResults.length) % searchResults.length;
	const old = workspaceResults.querySelector('[aria-selected="true"]');
	const selected = workspaceResults.children[activeSearchResult];
	if (old !== selected) {
		old?.setAttribute('aria-selected', 'false');
		selected.setAttribute('aria-selected', 'true');
	}
	workspaceQuery.setAttribute('aria-activedescendant', selected.id);
	if (scroll) selected.scrollIntoView({ block: 'nearest' });
}
function openWorkspaceSearch(inNewTab = false) {
	searchOpensWorkspaceTab = inNewTab;
	if (workspaceSearch.open) {
		workspaceQuery.focus();
		workspaceQuery.select();
		return;
	}
	closeMenu();
	hideCellNotice();
	searchIndex = collectWorkspaceSearch();
	renderedSearchQuery = undefined;
	workspaceQuery.value = '';
	dropPendingSearch();
	renderWorkspaceSearch();
	workspaceSearch.showModal();
	workspaceQuery.focus({ preventScroll: true });
}
async function openWorkspaceSearchResult(index) {
	const result = searchResults[index];
	if (!result) return;
	const { entry } = result;
	const inNewTab = searchOpensWorkspaceTab;
	workspaceSearch.close();
	if (inNewTab && !(await startWorkspaceTabFromSearch())) return;
	if (entry.kind === 'table') {
		rememberSearchTarget('table', entry.id, entry.tableId);
		await openLocalTable(entry.tableId);
		return;
	}
	if (entry.tableId !== activeTableId) {
		const opened = openLocalTable(entry.tableId);
		const navigation = navigationSequence;
		// Another table or tab opened meanwhile keeps the screen.
		if (!(await opened) || navigation !== navigationSequence) return;
	} else startNavigation();
	if (findRecord(entry.id)) openRow(entry.id);
	else if (backend?.loadRecord && entry.tableId === activeTableId) {
		try {
			const row = await loadWorkspaceRecord(entry.tableId, entry.id);
			if (row && activeTableId === entry.tableId) {
				remoteRecord = row;
				openRow(row.id);
			}
		} catch (error) {
			showWriteError('Could not open record. ' + (error?.message ?? error));
		}
	}
}
let searchRequest = 0;
let searchTimer;

function setSearchPending(pending) {
	workspaceResults.setAttribute('aria-busy', String(pending));
	const placeholder = document.querySelector('#workspace-search-loading');
	placeholder.hidden = !pending || workspaceResults.children.length > 0;
	if (!placeholder.hidden && !placeholder.hasChildNodes())
		placeholder.innerHTML = workspaceSkeleton('Finding records', 3, 1);
}

function dropPendingSearch() {
	searchRequest++;
	clearTimeout(searchTimer);
	setSearchPending(false);
}

async function finishWorkspaceSearch(token, text) {
	try {
		const matches = await backend.search(text);
		if (token !== searchRequest || !workspaceSearch.open) return;
		const collected = new Map(collectWorkspaceSearch().map((entry) => [entry.key, entry]));
		for (const row of matches) {
			const key = row.tableId + ':record:' + row.id;
			if (!collected.has(key))
				collected.set(key, {
					key,
					id: row.id,
					tableId: row.tableId,
					kind: 'record',
					heading: searchField(row.name || 'Untitled'),
					details: [searchField(row.snippet ?? text)],
					meta: row.tableTitle
				});
		}
		searchIndex = [...collected.values()];
		renderWorkspaceSearch();
	} catch {
		if (token !== searchRequest || !workspaceSearch.open) return;
		searchIndex = collectWorkspaceSearch();
		renderWorkspaceSearch();
		workspaceSearchStatus.textContent = 'Workspace search is unavailable.';
	} finally {
		if (token === searchRequest) setSearchPending(false);
	}
}

function searchWorkspace() {
	const token = ++searchRequest;
	clearTimeout(searchTimer);
	const text = workspaceQuery.value.trim();
	if (!text || !backend?.search) {
		setSearchPending(false);
		searchIndex = collectWorkspaceSearch();
		renderWorkspaceSearch();
		return;
	}
	// Narrow the prior results immediately while the replica searches the workspace.
	renderWorkspaceSearch();
	setSearchPending(true);
	searchTimer = setTimeout(() => void finishWorkspaceSearch(token, text), 100);
}
workspaceQuery.addEventListener('input', searchWorkspace);
workspaceSearch.addEventListener('close', () => {
	// This event arrives late: the search may already be open again for the next tab.
	if (!workspaceSearch.open) dropPendingSearch();
});
workspaceQuery.addEventListener('keydown', (event) => {
	if (event.isComposing) return;
	if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
		event.preventDefault();
		selectWorkspaceResult(activeSearchResult + (event.key === 'ArrowDown' ? 1 : -1));
	} else if (event.key === 'Enter') {
		event.preventDefault();
		if (searchResults[activeSearchResult]) openWorkspaceSearchResult(activeSearchResult);
	}
});
workspaceResults.addEventListener('click', (event) => {
	const option = event.target.closest('[data-result-index]');
	if (option) openWorkspaceSearchResult(Number(option.dataset.resultIndex));
});
workspaceSearch.addEventListener('click', (event) => {
	if (
		clickedOutside(workspaceSearch, event) ||
		event.target.closest('[data-close-workspace-search]')
	)
		workspaceSearch.close();
});

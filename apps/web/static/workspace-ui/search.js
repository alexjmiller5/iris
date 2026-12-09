const workspaceSearch = document.querySelector('#workspace-search');
const workspaceQuery = document.querySelector('#global-query');
const workspaceResults = document.querySelector('#workspace-results');
const recentSearchTargets = [];
let searchIndex = [];
let searchResults = [];
let activeSearchResult = 0;

function rememberSearchTarget(kind, id) {
	const key = activeTableId + ':' + kind + ':' + id;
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
	return rows.map((row) => ({
		key: activeTableId + ':record:' + row.id,
		id: row.id,
		tableId: activeTableId,
		kind: 'record',
		heading: searchField(row.name || 'Untitled'),
		meta: title,
		details: columns
			.filter((col) => col.id !== 'name')
			.map((col) =>
				searchField(Array.isArray(row[col.id]) ? row[col.id].join(', ') : row[col.id], col.label)
			)
			.filter((field) => field.text)
	}));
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
		matches.push({ entry, details: details.slice(0, 2), rank });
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
function renderWorkspaceSearch() {
	const terms = termsForSearch(workspaceQuery.value);
	const { items, count } = findWorkspaceMatches(workspaceQuery.value, terms);
	searchResults = items;
	const label = terms.length
		? count > items.length
			? 'Showing ' + items.length + ' of ' + count
			: count + ' ' + (count === 1 ? 'result' : 'results')
		: recentSearchTargets.some((key) => searchIndex.some((entry) => entry.key === key))
			? 'Recently opened'
			: 'Workspace';
	$('#workspace-search-status').textContent = label;
	workspaceResults.innerHTML = items
		.map(({ entry, details }, index) => {
			const snippet = details
				.map(
					(field) =>
						(field.label ? '<span class="match-field">' + esc(field.label) + '</span> ' : '') +
						highlightSearchText(field.text, terms, true)
				)
				.join(' <span aria-hidden="true">·</span> ');
			return (
				'<button type="button" tabindex="-1" role="option" aria-selected="false" id="workspace-result-' +
				index +
				'" data-result-index="' +
				index +
				'" data-result-kind="' +
				entry.kind +
				'">' +
				'<span class="workspace-result-icon">' +
				icon(entry.kind === 'document' ? 'file' : 'table') +
				'</span>' +
				'<span class="workspace-result-body"><strong>' +
				highlightSearchText(entry.heading.text, terms) +
				'</strong>' +
				(snippet ? '<span class="workspace-result-snippet">' + snippet + '</span>' : '') +
				'<span class="workspace-result-meta">' +
				esc(entry.meta) +
				'</span></span>' +
				'<span class="workspace-result-open" aria-hidden="true">' +
				icon('open') +
				'</span></button>'
			);
		})
		.join('');
	workspaceResults.scrollTop = 0;
	selectWorkspaceResult(items.length ? 0 : -1, false);
}
function selectWorkspaceResult(index, scroll = true) {
	if (!searchResults.length) {
		workspaceQuery.removeAttribute('aria-activedescendant');
		return;
	}
	const old = workspaceResults.children[activeSearchResult];
	old?.setAttribute('aria-selected', 'false');
	activeSearchResult = (index + searchResults.length) % searchResults.length;
	const selected = workspaceResults.children[activeSearchResult];
	selected.setAttribute('aria-selected', 'true');
	workspaceQuery.setAttribute('aria-activedescendant', selected.id);
	if (scroll) selected.scrollIntoView({ block: 'nearest' });
}
function openWorkspaceSearch() {
	if (workspaceSearch.open) {
		workspaceQuery.focus();
		workspaceQuery.select();
		return;
	}
	closeMenu();
	hideCellNotice();
	searchIndex = collectWorkspaceSearch();
	workspaceQuery.value = '';
	renderWorkspaceSearch();
	workspaceSearch.showModal();
	workspaceQuery.focus({ preventScroll: true });
}
async function openWorkspaceSearchResult(index) {
	const result = searchResults[index];
	if (!result) return;
	const { entry } = result;
	workspaceSearch.close();
	if (entry.tableId !== activeTableId) await openLocalTable(entry.tableId);
	if (findRecord(entry.id)) openRow(entry.id);
	else if (backend?.loadRecord && entry.tableId === activeTableId) {
		try {
			const row = await backend.loadRecord(entry.tableId, entry.id);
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
async function searchWorkspace() {
	const token = ++searchRequest;
	const text = workspaceQuery.value.trim();
	searchIndex = collectWorkspaceSearch();
	renderWorkspaceSearch();
	if (!text || !backend?.search) return;
	try {
		const matches = await backend.search(text);
		if (token !== searchRequest || !workspaceSearch.open) return;
		const collected = new Map(searchIndex.map((entry) => [entry.key, entry]));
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
	} catch (error) {
		if (token === searchRequest && workspaceSearch.open)
			document.querySelector('#workspace-search-status').textContent =
				'Workspace search is unavailable. ' + (error?.message ?? error);
	}
}
workspaceQuery.addEventListener('input', () => void searchWorkspace());
workspaceQuery.addEventListener('keydown', (event) => {
	if (event.isComposing) return;
	if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
		event.preventDefault();
		selectWorkspaceResult(activeSearchResult + (event.key === 'ArrowDown' ? 1 : -1));
	} else if (event.key === 'Enter') {
		event.preventDefault();
		openWorkspaceSearchResult(activeSearchResult);
	}
});
workspaceResults.addEventListener('click', (event) => {
	const option = event.target.closest('[data-result-index]');
	if (option) openWorkspaceSearchResult(Number(option.dataset.resultIndex));
});
workspaceSearch.addEventListener('click', (event) => {
	if (event.target === workspaceSearch || event.target.closest('[data-close-workspace-search]'))
		workspaceSearch.close();
});

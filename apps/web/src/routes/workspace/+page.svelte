<script lang="ts">
	import CatalogEditor from '$lib/CatalogEditor.svelte';
	import RecordFields from '$lib/RecordFields.svelte';
	import { copyRowIds } from '$lib/copy-row-ids';
	import type { SaveCatalogPropertyArgs, SaveCatalogRuleArgs } from 'iris-core/client';
	import PresentationControls from '$lib/PresentationControls.svelte';
	import RecordPresentations from '$lib/RecordPresentations.svelte';
	import type { ViewPresentation, ViewDefault } from 'iris-core/client';
	let presentation = $state<ViewPresentation>({ kind: 'table' });
	let recordLayout = $state<'center' | 'side' | 'full'>('center');
	let relatedView = $state<ViewDefault | null>(null);
	let relatedPermission = $state<Writeability | null>(null);
	let preferredView = $state<ViewDefault | null>(null);
	let defaultPermission = $state<Writeability | null>(null);
	let defaultViewNotice = $state<string | null>(null);
	import PageCaptureViewer from '$lib/PageCaptureViewer.svelte';
	import { savedUndoShortcut } from '$lib/undo-shortcut';
	import { resolveDerivedRecord } from '$lib/resolve-derived';
	import { prepareDuplicate } from '$lib/record-duplicate';
	import {
		blockedBy,
		commitDelay,
		mergeRemote,
		withoutBlocked,
		type Blocked
	} from '$lib/record-autosave';
	import { editRevision } from '$lib/record-revision';
	import { reconcileUndo } from '$lib/record-undo';
	import FieldEditor from '$lib/FieldEditor.svelte';
	import ReferenceCreateDialog from '$lib/ReferenceCreateDialog.svelte';
	import {
		commitCreation,
		creationTarget,
		startCreation,
		type CreationPlan
	} from '$lib/reference-create';
	import { createRetainedFileResolver } from '$lib/retained-files';
	import RejectedEdits from '$lib/RejectedEdits.svelte';
	import type { RejectionSnapshot } from '$lib/rejection-inbox';
	import RecordGrid from '$lib/RecordGrid.svelte';
	import Skeleton from '$lib/Skeleton.svelte';
	import { dateText, flagValue, isFlag, jsonText, markdownPreview } from '$lib/cell-values';
	import BulkActions from '$lib/BulkActions.svelte';
	import { runBulkRecords, type BulkRecordResult } from '$lib/bulk-records';
	import ExportPanel from '$lib/export/ExportPanel.svelte';
	import type { ExportSnapshot } from '$lib/export/serialize';
	import {
		cellPatch,
		recordPatch,
		duplicateValues,
		rawValue,
		type CellKey,
		type CellDraft
	} from '$lib/record-grid';
	import { onDestroy, onMount, setContext, tick } from 'svelte';
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import {
		destinationURL,
		readDestination,
		resolveDestination,
		type Destination
	} from '$lib/workspace-navigation';
	import { referenceLabels } from '$lib/reference-labels';
	import {
		IconDatabase,
		IconPlus,
		IconLayoutSidebarLeftCollapse,
		IconLayoutSidebarLeftExpand,
		IconTrash,
		IconArrowLeft,
		IconArrowUpRight,
		IconSearch,
		IconX,
		IconDeviceFloppy,
		IconLink,
		IconArrowBackUp,
		IconArrowsSort,
		IconArrowUp,
		IconArrowDown,
		IconFlag
	} from '@tabler/icons-svelte';
	import {
		createHttpHub,
		displayName,
		isReadOnlyTable,
		type Row,
		type Property,
		type Filter,
		type SearchHit,
		type SearchIndexStatus,
		type SavedViewRecord,
		type SavedViewDefinition,
		type Writeability,
		type Sort,
		type RejectedEdit,
		type UndoAction
	} from 'iris-core/client';
	import { WorkspaceDatabase } from '$lib/database';
	import IncomingReferences from '$lib/IncomingReferences.svelte';
	import LinkedFrom from '$lib/LinkedFrom.svelte';
	import { createEditorLinks, EDITOR_LINKS, type LinkRequest } from '$lib/editor-links';
	import SchemaGraph from '$lib/SchemaGraph.svelte';
	import HubServices from '$lib/HubServices.svelte';
	import Backup from '$lib/Backup.svelte';
	import SearchSettings from '$lib/SearchSettings.svelte';
	import HubEnrollment from '$lib/HubEnrollment.svelte';
	import SyncStatus from '$lib/SyncStatus.svelte';
	import {
		ChangeSocket,
		SyncScheduler,
		leadership,
		syncProgressLabel,
		type Liveness,
		type SyncProgress
	} from '$lib/sync-status';
	import type { HubConnection } from '$lib/device-enrollment';
	let enrolling = $state(false);
	import SearchDialog from '$lib/SearchDialog.svelte';
	import {
		loadDestinations,
		type NavigationState,
		type PaletteDestination
	} from '$lib/command-palette';
	import ColumnSettings from '$lib/ColumnSettings.svelte';
	import SavedViews from '$lib/SavedViews.svelte';
	import ViewControls from '$lib/ViewControls.svelte';
	import FilterBar from '$lib/FilterBar.svelte';
	import { flagFilters, flagOn, toggleFlag } from '$lib/flag-filters';
	import { labelStatus } from '$lib/search-status';
	import SortMenu from '$lib/SortMenu.svelte';
	import { createViewAutosave } from '$lib/saved-views';
	import { nextDue, queryDefinition } from '$lib/view-controls';
	import { calendarContext } from '$lib/calendar-context';
	import { untrack } from 'svelte';
	import type { FilterGroup, RowAction, ViewLayoutItem } from 'iris-core/client';
	import SidebarTables from '$lib/SidebarTables.svelte';
	import SidebarRecents from '$lib/SidebarRecents.svelte';
	import SidebarPinsView from '$lib/SidebarPins.svelte';
	import { SidebarPins, unpinnedTables, type PinState } from '$lib/sidebar-pins';
	let pinState = $state<PinState>({ snapshot: null, loading: false, busy: false, error: null });
	const pins = new SidebarPins((state) => {
		pinState = state;
	});
	const activePins = $derived(pinState.snapshot?.pins.filter((pin) => !pin.deleted_at) ?? []);
	const pinsDisabled = $derived(
		pinState.loading ||
			pinState.busy ||
			!!pinState.error ||
			!pinState.snapshot ||
			!!pinState.snapshot.unavailable
	);
	async function mutatePins(action: () => Promise<boolean>) {
		const changed = await action();
		if (changed) await refresh();
		return changed;
	}
	import {
		describeRecent,
		loadRecentEntries,
		parseRecents,
		recentKey,
		rememberRecent,
		serializeRecents,
		type RecentEntry
	} from '$lib/sidebar-recents';
	let recentEntries = $state<RecentEntry[]>([]);
	let recentStorageError = $state('');
	let recentReadError = $state('');
	let recentsRequest = 0;
	const recentsStorageKey = () => `iris:recents:${demo ? 'demo' : 'workspace'}`;
	/** Stored snapshots paint with the sidebar; labels refresh in the background. */
	function readRecents() {
		recentsRequest++;
		recentStorageError = '';
		recentReadError = '';
		try {
			recentEntries = parseRecents(localStorage.getItem(recentsStorageKey()));
		} catch {
			recentEntries = [];
			recentReadError =
				'Recents could not be read on this device. New recents remain available until this workspace closes.';
		}
	}
	function persistRecents() {
		if (recentReadError) return;
		try {
			localStorage.setItem(recentsStorageKey(), serializeRecents($state.snapshot(recentEntries)));
			recentStorageError = '';
		} catch {
			recentStorageError =
				'Recents could not be saved on this device. They remain available until this workspace closes.';
		}
	}
	function refreshRecentLabels() {
		const workspace = database,
			scope = demo,
			request = ++recentsRequest;
		if (!workspace) return;
		void loadRecentEntries(
			$state.snapshot(recentEntries),
			async (destination) =>
				describeRecent(destination, await resolveDestination(workspace, destination, '')),
			(entries) => {
				recentEntries = entries;
				persistRecents();
			},
			() => database === workspace && demo === scope && request === recentsRequest
		);
	}
	/** The view the user chose (view switcher, view link, Cmd+K view, a view's
	 * recent). A plain table link opens the default view without choosing it. */
	let explicitView = $state<string | null>(null);
	/** The view each table's plain link opened on this session, so this page's own
	 * URL (Back, reopening) is not mistaken for a chosen view. */
	const plainViews = new Map<string, string>();
	/** Recents name a view only when it was chosen, so a plain table link is
	 * remembered as the table, not as its default view. */
	function recentDestination() {
		const destination = currentDestination();
		return { ...destination, view: chosenView?.id === explicitView ? destination.view : null };
	}
	function recordRecent() {
		const destination = recentDestination();
		if (!destination.table) return;
		if (chosenView && !destination.view) plainViews.set(destination.table, chosenView.id);
		// The visit's snapshot is what this page shows right now.
		recentEntries = rememberRecent(
			recentEntries,
			describeRecent(destination, {
				catalog,
				table: destination.table,
				view: chosenView,
				row: destination.row ? selected : null
			})
		);
		persistRecents();
		refreshRecentLabels();
	}
	function removeRecent(destination: Destination) {
		recentEntries = recentEntries.filter(
			(entry) => recentKey(entry.destination) !== recentKey(destination)
		);
		persistRecents();
		refreshRecentLabels();
	}
	async function openRecent(destination: Destination) {
		const workspace = database,
			version = editorVersion;
		const current = () =>
			database === workspace &&
			editorVersion === version &&
			!findVisible &&
			recentEntries.some((entry) => recentKey(entry.destination) === recentKey(destination));
		try {
			await openDestination(destination, current);
		} catch (e) {
			if (current()) {
				error = message(e);
				refreshRecentLabels();
			}
		}
	}
	import RemoteBrowser from '$lib/RemoteBrowser.svelte';
	import DownloadPrompt from '$lib/DownloadPrompt.svelte';
	import BreakName from '$lib/BreakName.svelte';
	import { hiddenPrompts, willDownload } from '$lib/skipped-tables';
	import type { SkippedTableDetail } from 'iris-core/client';
	let onlineBrowser = $state<{
		workspace: WorkspaceDatabase;
		table: string;
		connection: { endpoint: string; token: string };
	} | null>(null);
	let connectedHub = $state<{ endpoint: string; token: string } | null>(null);
	import { AttachmentOutbox } from '$lib/attachments';
	let attachments = $state<AttachmentOutbox>();
	$effect(() => {
		const workspace = database,
			scope = demo;
		if (!workspace || scope) return;
		let disposed = false,
			owner: AttachmentOutbox | undefined;
		void AttachmentOutbox.open('workspace', () => (database === workspace ? connectedHub : null))
			.then((box) => {
				owner = box;
				if (disposed || database !== workspace) {
					box.dispose();
					return;
				}
				attachments = box;
				void box.retry();
			})
			.catch(() => {
				if (!disposed) error = 'Attachment storage is unavailable. Files cannot be kept offline.';
			});
		return () => {
			disposed = true;
			owner?.dispose();
			if (attachments === owner) attachments = undefined;
		};
	});
	$effect(() => {
		connectedHub;
		if (attachments) void attachments.retry();
	});
	const resolveRetainedFile = $derived.by(() => {
		const remote = connectedHub ? createRetainedFileResolver(connectedHub) : undefined;
		return attachments ? attachments.resolver(remote) : remote;
	});
	let findVisible = $state(false);
	let findVersion = 0;
	let findNavigation = $state<NavigationState>({ destinations: [], loading: false, error: '' });
	function showFind(visible: boolean) {
		findVersion++;
		findVisible = visible;
		findNavigation = { destinations: [], loading: false, error: '' };
		if (visible && database) {
			const workspace = database,
				version = findVersion;
			void loadDestinations(
				catalog.tables.map(tableName),
				(target) => workspace.request('listViews', { table: target }),
				(state) => {
					findNavigation = state;
				},
				() => database === workspace && findVisible && findVersion === version
			);
		}
	}

	let database = $state<WorkspaceDatabase | null>(null);
	// The workspace this browser last opened ('mine' or 'sample') reopens on the next
	// visit, straight to the shell's placeholders; Switch workspace forgets it.
	const remembered = (() => {
		try {
			const kind = localStorage.getItem('iris:workspace');
			return kind === 'mine' || kind === 'sample' ? kind : null;
		} catch {
			return null;
		}
	})();
	let ready = $state(false),
		online = $state(true),
		restoring = $state(remembered !== null);
	onMount(() => {
		ready = true;
		online = navigator.onLine;
		if (remembered) void openWorkspace(remembered === 'sample', true);
	});
	let opened = $state(false),
		// The opened workspace's first catalog read has finished; until then the shell shows
		// placeholders, never the empty-workspace guidance.
		workspaceReady = $state(false),
		// The current page's first rows read has finished; until then the grid shows placeholders.
		rowsLoaded = $state(false),
		demo = $state(remembered === 'sample'),
		busy = $state(false),
		error = $state('');
	$effect(() => {
		if (
			onlineBrowser &&
			(!opened ||
				database !== onlineBrowser.workspace ||
				table !== onlineBrowser.table ||
				connectedHub !== onlineBrowser.connection)
		)
			onlineBrowser = null;
	});
	let writing = $state(false);
	let catalogEditing = $state(false);
	let undoAction = $state<UndoAction | null>(null);
	let referenceCreation = $state<{
		property: Property;
		plan: CreationPlan;
		version: number;
		error: string;
	} | null>(null);
	let undoPaused = $state(false);
	// Record edits save themselves: one write at a time, later edits queue behind it.
	let autosaving = $state(false),
		autosaveFailure = $state(''),
		blockedFields = $state<Blocked>({}),
		lastEdited = $state<string | undefined>(),
		commitNow = $state(false),
		// First paint shows the list's row; the fresh full row unlocks editing.
		provisional = $state(false),
		announcement = $state('');
	// The focused field once typed in: stored values never replace it.
	let focusedField: string | null = null,
		typedInFocus = false;
	const typingField = () => new Set(focusedField && typedInFocus ? [focusedField] : []);
	/** The open editor's stored identity, shared by writes that outlive the editor. */
	let session: { table: string; id: string | null; revision: string | null } = {
		table: '',
		id: null,
		revision: null
	};
	let autosaveChain: Promise<unknown> = Promise.resolve();
	/** The database worker was stopped as this page entered the back/forward cache. */
	let stoppedForCache = false;
	let editorVersion = $state(0);
	let relationOpening = $state<number | null>(null);
	let gridActionOpening = $state<number | null>(null);
	let recordHeading = $state<HTMLHeadingElement>();
	let recordOpenVersion = 0;
	let locationRequest = 0;
	let reflectingURL: string | null = null;
	let navigationLoading = $state(false);
	let catalog = $state<{ tables: Row[]; properties: Property[]; rules: Row[] }>({
		tables: [],
		properties: [],
		rules: []
	});
	let table = $state(''),
		rows = $state<Row[]>([]),
		selected = $state<Row | null>(null),
		editing = $state(false);
	let draft = $state<Record<string, string>>({}),
		search = $state(''),
		trash = $state(false),
		endpoint = $state(''),
		token = $state('');
	let savedDraft = $state('');
	let graphVisible = $state(false),
		groups = $state<Record<string, string>>({});
	$effect(() => {
		if (opened)
			try {
				localStorage.setItem(`iris:groups:${demo ? 'demo' : 'workspace'}`, JSON.stringify(groups));
			} catch {
				notice = 'Table groups could not be saved on this device.';
			}
	});
	let gridDraft = $state<CellDraft | null>(null);
	let selectedRowIds = $state<string[]>([]);
	let explicitCreation = $state<Set<string>>(new Set());
	let copiedCreation = $state<Row | null>(null);
	let gridContext = $state(0);
	const gridDirty = $derived(
		!!gridDraft && gridDraft.raw !== rawValue(gridDraft.baseline[gridDraft.cell.column])
	);
	const dirty = $derived(
		(editing &&
			(JSON.stringify(draft) !== savedDraft ||
				(!selected && (explicitCreation.size > 0 || copiedCreation !== null)))) ||
			gridDirty
	);
	function confirmDiscard() {
		if (catalogEditing || writing) return false;
		// Leaving saves first; the write lands even after this editor closes.
		flushAutosave();
		return !unsaved || confirm('Some changes to this record could not be saved. Discard them?');
	}
	function discard() {
		if (!confirmDiscard()) return false;
		gridDraft = null;
		return true;
	}
	beforeNavigate((navigation) => {
		if (navigation.to?.url.href === reflectingURL) return;
		// Leaving the page while a workspace opens or reopens loses nothing; unsaved
		// edits still ask through onbeforeunload and discard().
		if ((opened && busy && navigation.type !== 'leave') || !discard()) {
			navigation.cancel();
			return;
		}
		locationRequest++;
		recordOpenVersion++;
		showFind(false);
	});
	afterNavigate(({ to }) => {
		if (opened && to && to.url.href !== reflectingURL) void restoreLocation(to.url);
	});
	function currentDestination() {
		return {
			table: table || null,
			view: chosenView?.id ?? null,
			row: editing && selected ? String(selected.id) : null
		};
	}
	async function reflectLocation(replace = false) {
		let url: URL;
		try {
			url = destinationURL(new URL(window.location.href), currentDestination(), true);
		} catch (e) {
			error = message(e);
			return;
		}
		if (url.href === window.location.href) return;
		reflectingURL = url.href;
		try {
			await goto(url, { replaceState: replace, noScroll: true, keepFocus: true });
		} finally {
			if (reflectingURL === url.href) reflectingURL = null;
		}
	}
	async function restoreLocation(url: URL) {
		const workspace = database,
			request = ++locationRequest;
		let version = editorVersion;
		if (!workspace) return;
		navigationLoading = true;
		const current = () =>
			database === workspace && request === locationRequest && version === editorVersion;
		try {
			const destination = readDestination(url);
			const resolved = await resolveDestination(workspace, destination, table);
			if (!current()) return;
			resetView();
			catalog = resolved.catalog;
			table = resolved.table;
			graphVisible = false;
			applyView(resolved.view);
			defaultViewNotice = resolved.defaultNotice;
			if (resolved.row) trash = !!resolved.row.deleted_at;
			if (resolved.row) edit(resolved.row, false);
			version = editorVersion;
			await Promise.all([loadRows(), loadViews(), loadWriteability(), pins.refresh()]);
			await tick();
			if (current()) {
				// This page's own URL (reload, Back) names the view a plain table opened
				// on, the table's default; a link naming any other view chose it.
				// ponytail: after a reload, an estate without view-defaults storage has
				// no default to compare, so its default view reads as chosen.
				explicitView =
					destination.view === preferredView?.view?.id ||
					destination.view === plainViews.get(resolved.table)
						? null
						: destination.view;
				if (resolved.row) recordHeading?.focus();
				recordRecent();
			}
		} catch (e) {
			if (current()) error = message(e);
		} finally {
			if (request === locationRequest) navigationLoading = false;
		}
	}
	async function copyIds(ids: string[]) {
		if (navigationLoading || !ids.length) return;
		try {
			await copyRowIds(ids);
			notice = ids.length === 1 ? 'Row ID copied' : 'Row IDs copied';
		} catch (cause) {
			error = message(cause);
		}
	}

	async function copyLink() {
		try {
			await navigator.clipboard.writeText(
				destinationURL(new URL(window.location.href), currentDestination()).href
			);
			notice = 'Link copied. Open it in the matching workspace.';
		} catch {
			error = 'The link could not be copied. Copy the address from your browser.';
		}
	}
	function closeRecord() {
		if (!discard()) return false;
		editing = false;
		editorVersion++;
		locationRequest++;
		navigationLoading = false;
		void reflectLocation();
		return true;
	}
	/** View edits close an open record or cell first; otherwise they touch nothing
	 * else, so an open filter or sort editor survives every keystroke. */
	function leaveRecord() {
		return (!editing && !gridDraft) || closeRecord();
	}
	let lastSync = $state<string | null>(null),
		pendingEdits = $state(0),
		rejected = $state<RejectionSnapshot>({ page: null, error: '' }),
		rejectedCount = $state(0),
		notice = $state('');
	let skipped = $state<string[]>([]),
		skippedDetails = $state<SkippedTableDetail[]>([]),
		maxRows = $state(50000),
		included = $state<Record<string, boolean>>({});
	// Opening a table this device skips asks to download it, once per visit, unless this
	// device hid that table's prompt. A table that becomes skipped while open only shows
	// its notice. Until it downloads, core keeps the table read-only.
	const prompts = hiddenPrompts({
		getItem: (key) => localStorage.getItem(key),
		setItem: (key, value) => localStorage.setItem(key, value)
	});
	let hiddenPromptTables = $state<string[]>([]),
		downloadPrompt = $state<SkippedTableDetail | null>(null);
	let promptVisit: string | null = null;
	const currentSkip = $derived(skippedDetails.find((d) => d.table === table) ?? null);
	$effect(() => {
		const t = table,
			detail = currentSkip;
		if (!workspaceReady || !t || promptVisit === t) return;
		promptVisit = t;
		if (detail && !demo && !untrack(() => hiddenPromptTables).includes(t))
			untrack(() => (downloadPrompt = detail));
	});
	function approveDownload(next: { maxRows: number; tables: Record<string, boolean> }) {
		maxRows = next.maxRows;
		included = next.tables;
		downloadPrompt = null;
		wakeSync();
	}
	function dismissDownload(hide: boolean) {
		if (hide && downloadPrompt) hiddenPromptTables = prompts.hide(downloadPrompt.table);
		downloadPrompt = null;
	}
	let offset = $state(0);
	let columns = $state<string[] | null>(null),
		widths = $state<Record<string, number>>({}),
		// Columns whose cells wrap their full text (saved view `wrap`).
		wrap = $state<string[]>([]);
	let savedViews = $state<SavedViewRecord[]>([]),
		viewsUnavailable = $state<string | null>(null),
		chosenView = $state<SavedViewRecord | null>(null),
		viewBaseline = $state('');
	let viewVersion = 0,
		viewsRequest = 0;
	let sorts = $state<Sort[]>([]);
	let sortAnchor = $state<HTMLElement>();
	let filterGroups = $state<FilterGroup[]>([]),
		actions = $state<RowAction[]>([]),
		actionLayout = $state<ViewLayoutItem[] | undefined>(),
		timeZone = $state(''),
		dayStartMinutes = $state(0);
	let references = $state<Record<string, Row[]>>({}),
		referenceSearch = $state<Record<string, string>>({});
	let optionValues = $state<Record<string, string[]>>({});
	let names = $state<Record<string, string>>({});
	let rowsRequest = 0;
	let exportSnapshot = $state.raw<ExportSnapshot | null>(null);
	let exportContext = $state('');
	let exportRefreshes = $state(0);
	const referenceRequests: Record<string, number> = {};
	let filters = $state<Filter[]>([]);
	const currentExportContext = $derived(
		JSON.stringify([table, search, trash, filters, sorts, offset])
	);
	const system = new Set(['id', 'created_at', 'updated_at', 'deleted_at', 'hub_at']);
	const properties = $derived(
		catalog.properties
			.filter((p) => p.tbl === table && !system.has(p.col))
			.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.col.localeCompare(b.col))
	);
	const current = $derived(catalog.tables.find((t) => t.id === table));
	const display = $derived(typeof current?.display === 'string' ? current.display : null);
	const viewProperties = $derived([
		...properties,
		...[
			['id', 'ID', 'text'],
			['created_at', 'Created', 'datetime'],
			['updated_at', 'Updated', 'datetime'],
			['deleted_at', 'Deleted', 'datetime'],
			['hub_at', 'Hub revision', 'datetime']
		].map(
			([col, label, type]) => ({ id: `${table}.${col}`, tbl: table, col, label, type }) as Property
		)
	]);
	const columnChoices = $derived(viewProperties.filter((p) => p.col !== (display ?? 'id')));
	const visibleColumns = $derived(
		columns ??
			properties
				.filter((p) => p.col !== display && p.type !== 'markdown')
				.slice(0, 4)
				.map((p) => p.col)
	);
	const gridProperties = $derived(
		visibleColumns
			.map((col) => columnChoices.find((p) => p.col === col))
			.filter((p): p is Property => !!p)
	);
	const recordProperty = $derived(
		properties.find((p) => p.col === display) ?? { col: 'id', label: 'Record', type: 'text' }
	);
	const flags = $derived(flagFilters(properties));
	// An active flag filter shows its reason right after the record title.
	const flagReasons = $derived(
		flags
			.filter(({ flag, reason }) => flagOn(filters, flag.col) && !gridProperties.includes(reason))
			.map(({ reason }) => reason)
	);
	const gridColumns = $derived([recordProperty, ...flagReasons, ...gridProperties]);
	const allWrapped = $derived(gridColumns.every((p) => wrap.includes(p.col)));
	/** Wrapping is layout only: it saves with the view and never re-reads rows. */
	function changeWrap(next: string[]) {
		wrap = next;
		viewAutosave.change();
	}
	const canEditCell = (p: Property) =>
		!system.has(p.col) &&
		!p.derived_by &&
		!p.deprecated &&
		!p.immutable &&
		!readOnly &&
		!blocked &&
		!trash;
	async function beginCell(cell: CellKey): Promise<Row | false> {
		if (!database || busy || navigationLoading) return false;
		const workspace = database,
			target = table,
			version = editorVersion,
			request = ++recordOpenVersion;
		const current = () =>
			database === workspace &&
			target === table &&
			version === editorVersion &&
			request === recordOpenVersion &&
			!busy &&
			!navigationLoading;
		let found: Row[];
		try {
			found = await workspace.request('rows', {
				view: { table: target, filters: [{ column: 'id', op: 'eq', value: cell.rowId }], limit: 1 }
			});
		} catch (e) {
			if (!current()) return false;
			throw e;
		}
		if (!current()) return false;
		if (!found[0])
			throw new Error('This record is no longer available locally. Your saved data is unchanged.');
		const property = properties.find((p) => p.col === cell.column);
		if (!property || !canEditCell(property) || !discard()) return false;
		editing = false;
		editorVersion++;
		selected = found[0];
		draft = rowDraft(found[0]);
		savedDraft = JSON.stringify(draft);
		references = {};
		optionValues = {};
		if (property.type === 'ref' || property.type === 'multi_ref') void loadReferences(property);
		if (property.type === 'select' || property.type === 'multi_select') void loadOptions(property);
		void reflectLocation(true);
		return found[0];
	}
	async function commitCell(cell: CellDraft): Promise<Row> {
		if (!database || busy || navigationLoading)
			throw new Error('Wait for the current operation before saving this cell.');
		const property = properties.find((p) => p.col === cell.cell.column);
		if (!property || !canEditCell(property))
			throw new Error(
				writePermission?.reason?.message ?? 'This field is not editable. Your draft is kept.'
			);
		const workspace = database,
			target = table,
			version = editorVersion;
		writing = true;
		busy = true;
		try {
			const stored = await workspace.request('write', {
				table: target,
				patch: cellPatch(property, cell),
				expectedUpdatedAt: editRevision(cell.baseline)
			});
			if (database === workspace && table === target && editorVersion === version) {
				selected = stored;
				await refresh().catch((e) => {
					error = `Cell saved. Could not refresh records: ${message(e)}`;
				});
			}
			return stored;
		} finally {
			if (database === workspace) {
				writing = false;
				busy = false;
			}
		}
	}
	async function newGridRecord(): Promise<boolean> {
		if (busy || navigationLoading || readOnly || blocked || trash) return false;
		return edit(null);
	}
	async function duplicateRecord(id: string): Promise<boolean> {
		if (!database || busy || navigationLoading || readOnly || blocked || trash) return false;
		flushAutosave();
		await autosaveChain;
		if (!database || busy || navigationLoading) return false;
		const workspace = database,
			target = table,
			version = editorVersion,
			request = ++recordOpenVersion;
		const current = () =>
			database === workspace &&
			table === target &&
			editorVersion === version &&
			recordOpenVersion === request &&
			!busy &&
			!writing &&
			!navigationLoading;
		try {
			const prepared = await prepareDuplicate(workspace, target, id, current);
			if (!prepared || !current() || !discard()) return false;
			catalog = prepared.catalog;
			writePermission = prepared.permission;
			edit(null, true, true);
			const copy = duplicateValues(properties, prepared.row);
			draft = { ...draft, ...copy };
			copiedCreation = Object.fromEntries(Object.keys(copy).map((col) => [col, prepared.row[col]]));
			// Duplicate is explicit creation intent: the copy is stored right away.
			commitNow = true;
			notice = 'Duplicated. Editing the copy.';
			return true;
		} catch (e) {
			if (current()) error = message(e);
			return false;
		}
	}
	async function trashGridRecord(id: string): Promise<boolean> {
		if (!database || busy || navigationLoading || readOnly || blocked || gridActionOpening)
			return false;
		const workspace = database,
			target = table,
			version = editorVersion,
			request = ++recordOpenVersion,
			restore = trash;
		const current = () =>
			database === workspace &&
			table === target &&
			editorVersion === version &&
			recordOpenVersion === request &&
			trash === restore;
		gridActionOpening = request;
		try {
			flushAutosave();
			await autosaveChain;
			const found = await workspace.request('rows', {
				view: {
					table: target,
					trash: restore,
					filters: [{ column: 'id', op: 'eq', value: id }],
					limit: 1
				}
			});
			if (!current() || busy || navigationLoading || readOnly || blocked) return false;
			if (!found[0])
				throw new Error('This record is no longer available locally. Your draft is kept.');
			if (!confirmDiscard()) return false;
			writing = true;
			busy = true;
			error = '';
			try {
				await workspace.request('write', {
					table: target,
					patch: { id, deleted_at: restore ? null : true },
					expectedUpdatedAt: editRevision(found[0])
				});
				if (!current()) return false;
				gridDraft = null;
				editorVersion++;
				editing = false;
				selected = null;
				notice = restore ? 'Record restored' : 'Moved to trash';
				await refresh().catch((e) => {
					error = `${notice}. Could not refresh records: ${message(e)}`;
				});
				await reflectLocation(true);
				return true;
			} finally {
				if (database === workspace) {
					writing = false;
					busy = false;
				}
			}
		} catch (e) {
			if (current()) error = message(e);
			return false;
		} finally {
			if (gridActionOpening === request) gridActionOpening = null;
		}
	}
	function changeColumns(next: string[], sizes: Record<string, number>) {
		if (
			gridDraft &&
			gridDraft.cell.column !== (display ?? 'id') &&
			!next.includes(gridDraft.cell.column) &&
			!discard()
		)
			return;
		columns = next;
		if (actionLayout) {
			const ids = [display ?? 'id', ...next];
			actionLayout = [
				...actionLayout.filter((i) => i.kind === 'action' || ids.includes(i.id)),
				...ids
					.filter((id) => !actionLayout?.some((i) => i.kind === 'column' && i.id === id))
					.map((id) => ({ kind: 'column' as const, id }))
			];
		}
		widths = sizes;
		viewChanged();
	}
	const rules = $derived(catalog.rules.filter((r) => r.tbl === table || r.scope === 'estate'));
	const readOnly = $derived(isReadOnlyTable(table, current));
	let writePermission = $state<Writeability | null>(null);
	let permissionRequest = 0,
		permissionContext: unknown = null;
	const blocked = $derived(!writePermission?.writable);
	async function loadWriteability() {
		const workspace = database,
			target = table,
			request = ++permissionRequest;
		// A re-check of the same table keeps its answer until the new one lands: the
		// refresh after every autosave must not disable the field being typed in.
		const context = workspace && target ? [workspace, target] : null;
		const same =
			Array.isArray(permissionContext) &&
			permissionContext[0] === workspace &&
			permissionContext[1] === target;
		permissionContext = context;
		if (!same) writePermission = null;
		if (!workspace || !target) return;
		try {
			const result = await workspace.request('writeability', { table: target });
			if (database === workspace && table === target && request === permissionRequest)
				writePermission = result;
		} catch (e) {
			if (database === workspace && table === target && request === permissionRequest)
				writePermission = {
					writable: false,
					reason: { tbl: target, row_id: null, col: '', rule: 'storage', message: message(e) }
				};
		}
	}
	const draftProperties = $derived(properties.filter((p) => Object.hasOwn(draft, p.col)));
	/** Every editable change not stored yet, minus values a validation refused. */
	const autosavePatch = $derived(
		editing && !provisional
			? withoutBlocked(
					recordPatch(draftProperties, draft, selected, explicitCreation, copiedCreation ?? {}),
					blockedFields,
					draft
				)
			: null
	);
	const autosaveKey = $derived(JSON.stringify([editorVersion, autosavePatch]));
	/** Changes autosave cannot store: refused values, a failed write or a paused review. */
	const unsaved = $derived(
		(editing &&
			(Object.entries(blockedFields).some(([col, block]) => draft[col] === block.value) ||
				(!!autosaveFailure && autosaveFailure === autosaveKey) ||
				(undoPaused && dirty))) ||
			gridDirty
	);
	const canAutosave = $derived(
		editing &&
			!navigationLoading &&
			!busy &&
			!undoPaused &&
			!readOnly &&
			!blocked &&
			selected?.deleted_at == null
	);
	// Undo, Restore, Resolve and remote merges replace the stored row; writes follow it.
	$effect(() => {
		if (selected && session.id === String(selected.id))
			session.revision = String(selected.updated_at);
	});
	$effect(() => {
		if (!autosavePatch || !canAutosave || autosaving || autosaveFailure === autosaveKey) return;
		const timer = setTimeout(commitAutosave, commitNow ? 0 : commitDelay(lastEdited));
		return () => clearTimeout(timer);
	});
	/** Save pending edits now, without waiting for the idle pause. */
	function flushAutosave() {
		if (autosavePatch && canAutosave && autosaveFailure !== autosaveKey) commitAutosave();
	}
	/** One write per call, queued behind earlier ones. Values are captured now, so a
	 * write that outlives its editor still lands on the record it was made in. */
	function commitAutosave() {
		const patch = $state.snapshot(autosavePatch);
		if (!database || !patch) return;
		const workspace = database,
			version = editorVersion,
			current = session,
			key = autosaveKey,
			values = $state.snapshot(draft);
		commitNow = false;
		autosaving = true;
		const run: Promise<unknown> = autosaveChain
			.then(async () => {
				const edit = current.id !== null;
				const stored: Row = await workspace.request('write', {
					table: current.table,
					patch: edit ? { ...patch, id: current.id } : patch,
					...(edit && current.revision ? { expectedUpdatedAt: current.revision } : {})
				});
				current.id = String(stored.id);
				current.revision = String(stored.updated_at);
				if (database === workspace && editorVersion === version) acknowledge(stored, patch, values);
				// Undo offers this write next, before the change event's refresh lands.
				const { action } = await workspace.request('undoStatus', {});
				if (database === workspace) undoAction = action;
			})
			.catch(async (e) => {
				if (database === workspace && editorVersion === version)
					await refused(e, patch, values, key);
			})
			.finally(() => {
				if (autosaveChain === run) autosaving = false;
			});
		autosaveChain = run;
	}
	function acknowledge(stored: Row, patch: Row, values: Record<string, string>) {
		const created = !selected;
		// Sent fields take their stored form unless typing continued; unsent ones (a
		// refused value, an edit made during the write) stay drafts; untouched ones
		// take stored values such as creation defaults. A new record has no stored
		// baseline: its untouched fields showed previews, as captured with the write;
		// a refused input stays explicit and stays in the draft.
		const baseline = rowDraft(selected);
		const merged = mergeRemote(
			draft,
			Object.fromEntries(
				Object.keys(draft).map((col) => [
					col,
					Object.hasOwn(patch, col) || (created && !explicitCreation.has(col))
						? values[col]
						: baseline[col]
				])
			),
			rowDraft(stored),
			typingField()
		);
		selected = stored;
		draft = merged.values;
		savedDraft = merged.baseline;
		const cleared = { ...blockedFields };
		for (const col of Object.keys(patch)) delete cleared[col];
		blockedFields = cleared;
		autosaveFailure = '';
		error = '';
		announcement = announcement === 'Saved' ? 'Saved.' : 'Saved';
		if (created) {
			explicitCreation = new Set();
			copiedCreation = null;
			notice = '';
			void reflectLocation(true);
		}
	}
	async function refused(e: unknown, patch: Row, values: Record<string, string>, key: string) {
		const violations = (e as { violations?: { col?: string; rule?: string; message?: string }[] })
			.violations;
		// Another writer changed the row: merge it, then the effect retries the rest.
		if (violations?.some((v) => v.rule === 'conflict') && (await adoptLatest(true))) return;
		const fields = blockedBy(violations, patch, values);
		if (fields) blockedFields = { ...blockedFields, ...fields };
		else {
			autosaveFailure = key;
			error = message(e);
		}
		announcement = `Not saved: ${
			Object.values(fields ?? {})
				.map((field) => field.message)
				.join(' ') || message(e)
		}`;
	}
	/** Merge stored values written elsewhere (sync, another tab) into the open record. */
	async function adoptLatest(duringWrite = false): Promise<boolean> {
		const workspace = database,
			version = editorVersion,
			current = session;
		if (!workspace || !editing || provisional || !current.id || !selected) return false;
		const [row] = await workspace.request('rows', {
			view: {
				table: current.table,
				filters: [{ column: 'id', op: 'eq', value: current.id }],
				trash: selected.deleted_at != null,
				limit: 1
			}
		});
		if (!row || database !== workspace || editorVersion !== version) return false;
		if ((autosaving && !duringWrite) || String(row.updated_at) === current.revision) return false;
		const merged = mergeRemote(draft, rowDraft(selected), rowDraft(row), typingField());
		selected = row;
		draft = merged.values;
		savedDraft = merged.baseline;
		current.revision = String(row.updated_at);
		return true;
	}
	const label = (p: Property) =>
		p.label || p.col.charAt(0).toUpperCase() + p.col.slice(1).replaceAll('_', ' ');
	const tableName = (t: Row) => String(t.id);
	const title = (row: Row) => displayName(row, display);
	const locked = (p: Property) =>
		navigationLoading ||
		writing ||
		selected?.deleted_at != null ||
		!!p.derived_by ||
		!!p.deprecated ||
		!!(selected && p.immutable) ||
		readOnly ||
		blocked;
	const creatable = (p: Property) =>
		(p.type === 'ref' || p.type === 'multi_ref') && !locked(p) && !!creationTarget(catalog, p);
	/** Create a related record through the ordinary writer and add its exact id to the draft. */
	async function createReference(p: Property, text: string, plan?: CreationPlan) {
		const target = creationTarget(catalog, p);
		if (!database || !target || busy || !editing || locked(p)) return;
		const workspace = database,
			version = editorVersion;
		const write = (table: string, patch: Row) => workspace.request('write', { table, patch });
		const source = { type: p.type, raw: draft[p.col] ?? '' };
		busy = true;
		writing = true;
		error = '';
		try {
			const result = plan
				? await commitCreation(plan, source, write)
				: await startCreation(target, text, source, write);
			if (database !== workspace || editorVersion !== version) return;
			if (!('row' in result)) {
				referenceCreation = { property: p, plan: result, version, error: '' };
				return;
			}
			referenceCreation = null;
			draft[p.col] = result.value;
			if (!selected) explicitCreation = new Set([...explicitCreation, p.col]);
			references[p.col] = [
				...(references[p.col] ?? []).filter((row) => row.id !== result.row.id),
				result.row
			];
			await refresh();
		} catch (e) {
			if (database !== workspace) return;
			if (referenceCreation) referenceCreation.error = message(e);
			else error = message(e);
		} finally {
			if (database === workspace) {
				busy = false;
				writing = false;
			}
		}
	}
	const list = (value: string) => {
		try {
			const parsed = JSON.parse(value || '[]');
			return Array.isArray(parsed) ? parsed.map(String) : [];
		} catch {
			return [] as string[];
		}
	};
	let actionOptions = $state<Record<string, string[]>>({});
	let actionReferences = $state<Record<string, { id: string; label: string }[]>>({});
	let actionReferenceRequests: Record<string, number> = {};
	let actionReferenceSearch: Record<string, string> = {};
	let actionReferenceSequence = 0;
	$effect(() => {
		const workspace = database,
			target = table,
			definitions = $state.snapshot(actions);
		const properties = viewProperties;
		let active = true;
		untrack(() => {
			actionOptions = {};
			actionReferences = {};
			for (const p of properties.filter((p) =>
				definitions.some((a) => Object.hasOwn(a.values, p.col))
			)) {
				if (['select', 'multi_select'].includes(p.type ?? '')) {
					void workspace
						?.request('options', { table: target, column: p.col })
						.then((values) => {
							if (active) actionOptions[p.col] = values;
						})
						.catch((e) => {
							if (active) error = message(e);
						});
				}
				if (['ref', 'multi_ref'].includes(p.type ?? ''))
					for (const a of definitions.filter((a) => Object.hasOwn(a.values, p.col)))
						void loadActionReferences(
							a,
							p,
							actionReferenceSearch[JSON.stringify([a.id, p.col])] ?? ''
						);
			}
		});
		return () => {
			active = false;
			actionReferenceRequests = {};
		};
	});
	async function loadActionReferences(action: RowAction, p: Property, query = '') {
		const workspace = database,
			version = viewVersion;
		if (!workspace || !p.ref_table) return;
		const key = JSON.stringify([action.id, p.col]);
		actionReferenceSearch[key] = query;
		const request = ++actionReferenceSequence;
		actionReferenceRequests[key] = request;
		const current = () =>
			workspace === database && version === viewVersion && actionReferenceRequests[key] === request;
		try {
			const found = await workspace.request('rows', {
				view: { table: p.ref_table, search: query, limit: 50 }
			});
			const raw = rawValue(action.values[p.col]);
			const selected = p.type === 'multi_ref' ? list(raw) : [raw];
			for (const id of selected.filter(Boolean)) {
				if (!current()) return;
				if (!found.some((row) => row.id === id))
					found.push(
						...(await workspace.request('rows', {
							view: {
								table: p.ref_table,
								filters: [{ column: 'id', op: 'eq', value: id }],
								limit: 1
							}
						}))
					);
			}
			if (current())
				actionReferences[key] = found.map((row) => ({
					id: String(row.id),
					label: refTitle(p, row)
				}));
		} catch (e) {
			if (current()) error = message(e);
		}
	}
	function loadBoardOptions() {
		if (presentation.kind !== 'board') return;
		const property = properties.find((p) => p.col === presentation.groupColumn);
		if (property) void loadOptions(property);
	}
	async function loadOptions(p: Property) {
		const workspace = database,
			version = editorVersion,
			target = table;
		if (!workspace) return;
		try {
			const values: string[] = await workspace.request('options', { table: target, column: p.col });
			if (database === workspace && editorVersion === version && table === target)
				optionValues[p.col] = values;
		} catch (e) {
			if (database === workspace && editorVersion === version) error = message(e);
		}
	}
	const refTitle = (p: Property, row: Row) =>
		displayName(row, catalog.tables.find((t) => t.id === p.ref_table)?.display as string | null);
	const cell = (p: Property, value: unknown): string => {
		if (value == null) return '';
		if (isFlag(p) && flagValue(value) !== null) return flagValue(value) ? 'Yes' : 'No';
		if (p.type === 'json') return jsonText(value);
		if (p.type === 'markdown') return markdownPreview(String(value));
		const date = dateText(p.type, value);
		if (date) return date;
		if (p.type === 'ref') return names[JSON.stringify([p.ref_table, value])] ?? String(value);
		if (p.type === 'multi_ref')
			return list(String(value))
				.map((id) => names[JSON.stringify([p.ref_table, id])] ?? id)
				.join(', ');
		if (p.type === 'multi_select') return list(String(value)).join(', ');
		return String(value);
	};
	async function loadReferences(p: Property, query = '') {
		if (!database || !p.ref_table) return;
		const workspace = database,
			version = editorVersion;
		const request = (referenceRequests[p.col] = (referenceRequests[p.col] ?? 0) + 1);
		try {
			const found: Row[] = await workspace.request('rows', {
				view: { table: p.ref_table, search: query, limit: 50 }
			});
			if (database !== workspace || editorVersion !== version) return;
			const raw = gridDraft?.cell.column === p.col ? gridDraft.raw : draft[p.col];
			const ids = p.type === 'multi_ref' ? list(raw) : [raw];
			for (const id of ids.filter(Boolean))
				if (!found.some((r) => r.id === id))
					found.push(
						...(await workspace.request('rows', {
							view: {
								table: p.ref_table,
								filters: [{ column: 'id', op: 'eq', value: id }],
								limit: 1
							}
						}))
					);
			if (
				database === workspace &&
				editorVersion === version &&
				request === referenceRequests[p.col]
			)
				references[p.col] = found;
		} catch (e) {
			if (database === workspace && editorVersion === version) {
				references[p.col] ??= [];
				error = message(e);
			}
		}
	}
	function message(e: unknown) {
		return e instanceof Error ? e.message : 'The operation failed. Your saved data is unchanged.';
	}
	async function reviewRejected(entry: RejectedEdit) {
		if (!database || busy || writing || navigationLoading) return;
		const workspace = database,
			request = ++recordOpenVersion;
		let version = editorVersion;
		const current = () =>
			database === workspace && editorVersion === version && request === recordOpenVersion && !busy;
		try {
			let found = await workspace.request('rows', {
				view: {
					table: entry.table,
					filters: [{ column: 'id', op: 'eq', value: entry.rowID }],
					limit: 1
				}
			});
			if (!current()) return;
			if (!found.length)
				found = await workspace.request('rows', {
					view: {
						table: entry.table,
						trash: true,
						filters: [{ column: 'id', op: 'eq', value: entry.rowID }],
						limit: 1
					}
				});
			if (!current()) return;
			if (!found[0] || found[0].id !== entry.rowID)
				throw new Error(
					'This record is not available locally. Include its table to download it before repairing the edit.'
				);
			const latest = await workspace.request('snapshot');
			if (!current()) return;
			const permission = await workspace.request('writeability', { table: entry.table });
			if (!current() || !discard()) return;
			locationRequest++;
			resetView();
			catalog = latest.catalog;
			table = entry.table;
			graphVisible = false;
			trash = found[0].deleted_at != null;
			writePermission = permission;
			edit(found[0], false);
			version = editorVersion;
			// Rejected values are an explicit review draft. Preserve the fresh row's
			// revision and keep autosave paused, including while a tombstone is restored.
			undoPaused = true;
			for (const p of properties.filter((p) => !p.derived_by && !p.deprecated && !p.immutable)) {
				if (!Object.hasOwn(entry.submitted, p.col)) continue;
				const value = entry.submitted[p.col];
				draft[p.col] =
					value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
			}
			notice = 'Review the rejected values, then save your correction.';
			const openedVersion = editorVersion;
			await Promise.all([loadRows(), loadViews()]);
			if (database !== workspace || editorVersion !== openedVersion) return;
			await reflectLocation();
		} catch (e) {
			if (current()) error = message(e);
		}
	}
	async function runSavedAction(actionId: string, row: Row) {
		if (
			!database ||
			busy ||
			navigationLoading ||
			!chosenView ||
			!chosenView.updated_at ||
			viewModified ||
			blocked ||
			readOnly ||
			trash ||
			!discard()
		)
			return;
		const workspace = database,
			version = viewVersion;
		busy = true;
		writing = true;
		error = '';
		try {
			await workspace.request('runRowAction', {
				viewId: chosenView.id,
				actionId,
				rowId: String(row.id),
				expectedUpdatedAt: editRevision(row),
				expectedViewUpdatedAt: chosenView.updated_at
			});
			if (database !== workspace || viewVersion !== version) return;
			selected = null;
			editing = false;
			gridDraft = null;
			draft = {};
			savedDraft = '';
			await loadRows();
		} catch (e) {
			if (database === workspace && viewVersion === version) error = message(e);
		} finally {
			if (database === workspace) {
				busy = false;
				writing = false;
			}
		}
	}
	$effect(() => {
		const workspace = database,
			zone = timeZone,
			boundary = dayStartMinutes,
			current = table;
		const relative = [...filters, ...filterGroups.flatMap((g) => g.filters)].map((f) => f.relative);
		// Every reload (sync, edits, a value coming due) plans the next due time again.
		void rows;
		if (!workspace || !relative.some(Boolean)) return;
		let timer: ReturnType<typeof setTimeout>,
			previous: string,
			due: number | null = null,
			live = true;
		try {
			previous = calendarContext(zone, new Date(), boundary).today;
		} catch (e) {
			error = message(e);
			return;
		}
		const refresh = () => {
			clearTimeout(timer);
			const next = calendarContext(zone, new Date(), boundary);
			if (next.today !== previous || (due !== null && Date.now() >= due)) {
				previous = next.today;
				due = null;
				untrack(() => void loadRows().catch((e) => (error = message(e))));
			}
			const until = Math.min(Date.parse(next.end), due ?? Infinity);
			timer = setTimeout(refresh, Math.max(1, until - Date.now() + 1));
		};
		refresh();
		// A Now view also re-runs when its next timed value comes due.
		if (relative.includes('now'))
			untrack(() =>
				nextDue((view) => workspace.request('rows', { view }), current, viewDefinition())
					.then((at) => {
						if (!live) return;
						due = at;
						refresh();
					})
					// Unscheduled is safe: the boundary and focus still refresh the view.
					.catch(() => {})
			);
		window.addEventListener('focus', refresh);
		window.addEventListener('pageshow', refresh);
		document.addEventListener('visibilitychange', refresh);
		return () => {
			live = false;
			clearTimeout(timer);
			window.removeEventListener('focus', refresh);
			window.removeEventListener('pageshow', refresh);
			document.removeEventListener('visibilitychange', refresh);
		};
	});

	async function changeSelectedRows(
		ids: string[],
		patch: Row,
		signal: AbortSignal,
		progress: (results: BulkRecordResult[]) => void
	) {
		if (
			!database ||
			busy ||
			navigationLoading ||
			dirty ||
			gridDraft ||
			readOnly ||
			blocked ||
			trash ||
			!exportSnapshot ||
			exportContext !== currentExportContext
		)
			throw Error('Finish the current edit or refresh before changing selected rows.');
		if (ids.some((id) => !rows.some((row) => row.id === id)))
			throw Error('The selection is no longer on this loaded page. Select the rows again.');
		const workspace = database,
			target = table,
			generation = gridContext,
			query = currentExportContext,
			metadata = JSON.stringify($state.snapshot(catalog));
		// Each accepted write broadcasts a row refresh. That does not change the
		// frozen selection; a different workspace/query/catalog still stops it.
		const isCurrent = () =>
			database === workspace &&
			table === target &&
			gridContext === generation &&
			currentExportContext === query &&
			JSON.stringify(catalog) === metadata;
		busy = true;
		error = '';
		try {
			const results = await runBulkRecords(workspace, target, ids, patch, {
				signal,
				isCurrent,
				onProgress: progress
			});
			if (database === workspace) {
				const succeeded = results.filter((row) => row.status === 'succeeded').length;
				notice = `${target}: ${succeeded} saved, ${results.filter((row) => row.status === 'failed').length} failed, ${results.filter((row) => row.status === 'unattempted').length} unattempted.`;
				await refresh().catch((cause) => {
					error = `Changes were processed. Could not refresh records: ${message(cause)}`;
				});
			}
			return results;
		} finally {
			if (database === workspace) busy = false;
		}
	}
	async function loadRows() {
		selectedRowIds = [];
		exportSnapshot = null;
		if (!database || !table) return;
		const workspace = database;
		const request = ++rowsRequest;
		const capturedContext = currentExportContext;
		const capturedTable = table;
		const capturedProperties = structuredClone(
			$state.snapshot(catalog.properties.filter((p) => p.tbl === table))
		);
		let found: Row[];
		try {
			found = await workspace.request('rows', {
				view: {
					...queryDefinition(table, viewDefinition()),
					limit: 50,
					offset
				}
			});
		} finally {
			if (database === workspace && request === rowsRequest) rowsLoaded = true;
		}
		if (database !== workspace || request !== rowsRequest) return;
		rows = found;
		exportContext = capturedContext;
		exportSnapshot = {
			table: capturedTable,
			properties: capturedProperties,
			rows: structuredClone(found),
			scope: 'loaded',
			completeness: {
				rows: 'unknown',
				// This rows request omits a projection, independently of visible grid columns.
				columns: 'full',
				reasons: [
					'Only the current local page is included; filters, pagination and sync may omit records.',
					'Catalog and sync status are acquired separately from rows. Attached bytes are not included.'
				]
			},
			acquisition: {
				source: 'local-replica',
				capturedAt: new Date().toISOString(),
				freshness: 'unknown',
				lastSync,
				skippedTables: [...skipped],
				pendingUiEdits: pendingEdits,
				rejectedEdits: rejectedCount
			}
		};
		names = {};
		const labels = await referenceLabels(
			workspace,
			gridProperties,
			found,
			new Set(catalog.tables.map((t) => String(t.id)))
		);
		if (database === workspace && request === rowsRequest) names = labels;
	}
	async function refresh() {
		exportSnapshot = null;
		if (!database) return;
		// An older rows reply cannot restore an export while catalog/status refreshes.
		rowsRequest++;
		exportRefreshes++;
		try {
			const workspace = database;
			const state = await workspace.request('snapshot');
			if (database !== workspace) return;
			catalog = state.catalog;
			lastSync = state.lastSync ?? null;
			pendingEdits = state.status.pendingUiEdits;
			undoAction = state.undo;
			rejected = state.rejected;
			rejectedCount = state.status.rejected;
			skipped = state.skipped ?? [];
			skippedDetails = state.status.skippedDetails ?? [];
			if (!table && catalog.tables.length) {
				table = tableName(catalog.tables.find((t) => !t.readOnly) ?? catalog.tables[0]);
				const target = table,
					version = editorVersion;
				const preferred = await openDefaultView(workspace, target);
				if (database !== workspace || table !== target || editorVersion !== version) return;
				applyView(preferred.view);
				defaultViewNotice = preferred.unavailable;
			}
			await Promise.all([loadRows(), loadViews(), loadWriteability(), pins.refresh()]);
			if (database === workspace) refreshRecentLabels();
		} finally {
			exportRefreshes--;
		}
	}
	function resetView() {
		explicitView = null;
		void viewAutosave.flush();
		exportSnapshot = null;
		undoPaused = false;
		gridDraft = null;
		gridContext++;
		permissionRequest++;
		permissionContext = null;
		writePermission = null;
		editorVersion++;
		rowsRequest++;
		editing = false;
		selected = null;
		draft = {};
		savedDraft = '';
		autosaveFailure = '';
		rows = [];
		names = {};
		references = {};
		referenceSearch = {};
		optionValues = {};
		search = '';
		trash = false;
		offset = 0;
		columns = null;
		widths = {};
		wrap = [];
		sorts = [];
		filterGroups = [];
		actions = [];
		actionLayout = undefined;
		presentation = { kind: 'table' };
		timeZone = '';
		dayStartMinutes = 0;
		chosenView = null;
		viewBaseline = '';
		savedViews = [];
		viewsUnavailable = null;
		preferredView = null;
		relatedView = null;
		relatedPermission = null;
		defaultPermission = null;
		defaultViewNotice = null;
		viewVersion++;
		actionReferenceSearch = {};
		viewsRequest++;
		filters = [];
		error = '';
		notice = '';
		rowsLoaded = false;
	}
	/** existing: reopen the remembered workspace, failing if it is no longer stored. */
	async function openWorkspace(sample: boolean, existing = false) {
		if (busy) return;
		showFind(false);
		busy = true;
		connectedHub = null;
		await viewAutosave.flush();
		resetView();
		workspaceReady = false;
		try {
			database?.close();
			database = new WorkspaceDatabase();
			const pinWorkspace = database;
			pins.setWorkspace({
				list: () => pinWorkspace.request('listSidebarPins'),
				pin: (args) => pinWorkspace.request('pinTable', args),
				unpin: (args) => pinWorkspace.request('unpinTable', args),
				move: (args) => pinWorkspace.request('moveTablePin', args)
			});
			demo = sample;
			readRecents();
			hiddenPromptTables = prompts.read();
			promptVisit = null;
			await database.request('open', { demo: sample, existing });
			try {
				const prefs = JSON.parse(localStorage.getItem('iris:replica') ?? '{}');
				maxRows = Number.isSafeInteger(prefs.maxRows) && prefs.maxRows >= 0 ? prefs.maxRows : 50000;
				included =
					prefs.tables && typeof prefs.tables === 'object' && !Array.isArray(prefs.tables)
						? (Object.fromEntries(
								Object.entries(prefs.tables).filter(([, v]) => typeof v === 'boolean')
							) as Record<string, boolean>)
						: {};
			} catch {
				maxRows = 50000;
				included = {};
			}
			graphVisible = false;
			try {
				const saved = JSON.parse(
					localStorage.getItem(`iris:groups:${sample ? 'demo' : 'workspace'}`) ?? '{}'
				);
				groups =
					saved && typeof saved === 'object' && !Array.isArray(saved)
						? (Object.fromEntries(
								Object.entries(saved).filter(([, v]) => typeof v === 'string')
							) as Record<string, string>)
						: {};
			} catch {
				groups = {};
			}
			table = '';
			opened = true;
			editing = false;
			// Remembered once open; a Switch workspace during the open keeps it forgotten.
			if (database === pinWorkspace)
				try {
					localStorage.setItem('iris:workspace', sample ? 'sample' : 'mine');
				} catch {
					/* The next visit starts on the welcome screen. */
				}
			await refresh();
			workspaceReady = true;
			database.addEventListener('change', () => {
				dataRevision++;
				void refresh().catch((e) => (error = message(e)));
				// Sync or another tab may have changed the open record.
				void adoptLatest().catch(() => {});
			});
			const linked = new URL(window.location.href);
			if (['table', 'view', 'row'].some((key) => linked.searchParams.has(key)))
				await restoreLocation(linked);
			else {
				await reflectLocation(true);
				recordRecent();
			}
		} catch (e) {
			error = message(e);
			opened = false;
		} finally {
			busy = false;
			restoring = false;
		}
	}
	async function changeTable(name: string) {
		await openDestination({ table: name, view: null, row: null }, () => true);
	}

	function viewDefinition(): SavedViewDefinition {
		return $state.snapshot({
			version: 2,
			presentation,
			groups: filterGroups,
			...(timeZone ? { timeZone } : {}),
			...(dayStartMinutes !== 0 || chosenView?.definition?.dayStartMinutes !== undefined
				? { dayStartMinutes }
				: {}),
			actions,
			...(actionLayout ? { layout: actionLayout } : {}),
			columns: [...new Set([display ?? 'id', ...visibleColumns])],
			filters,
			sort: sorts,
			search,
			trash,
			widths,
			...(wrap.length ? { wrap } : {})
		});
	}
	/** What autosave writes: search and trash are browsing state, so the stored
	 * values are kept as they are. */
	function savedDefinition(): SavedViewDefinition {
		const { search: _search, trash: _trash, ...live } = viewDefinition();
		const stored = chosenView?.definition;
		return {
			...live,
			...(stored?.search !== undefined ? { search: stored.search } : {}),
			...(stored?.trash !== undefined ? { trash: stored.trash } : {})
		};
	}
	const viewModified = $derived(!!chosenView && JSON.stringify(savedDefinition()) !== viewBaseline);
	// The latest revision this tab wrote for each view, so back-to-back saves
	// never present a stale expectedUpdatedAt.
	const viewRevisions = new Map<string, string>();
	const viewAutosave = createViewAutosave(
		() => ({
			workspace: database,
			view: chosenView,
			definition: savedDefinition(),
			baseline: viewBaseline
		}),
		async ({ workspace, view, definition, baseline }) => {
			const text = JSON.stringify(definition);
			if (!workspace || !view?.updated_at || text === baseline) return;
			const saved = await workspace.request('saveView', {
				table: view.tbl,
				name: view.name,
				definition,
				id: view.id,
				expectedUpdatedAt: viewRevisions.get(view.id) ?? view.updated_at
			});
			if (saved.updated_at) viewRevisions.set(saved.id, saved.updated_at);
			if (database !== workspace) return;
			savedViews = savedViews.map((v) => (v.id === saved.id ? saved : v));
			if (chosenView?.id === saved.id) {
				chosenView = saved;
				viewBaseline = text;
			}
		},
		(e) => (error = `The view was not saved: ${message(e)}`)
	);
	onDestroy(() => viewAutosave.dispose());
	/** Plain table navigation opens the table's default view, creating it when
	 * the table has none. A failure falls back to reading the preference. */
	async function openDefaultView(workspace: WorkspaceDatabase, target: string) {
		try {
			return await workspace.request('ensureDefaultView', { table: target });
		} catch {
			return workspace.request('getViewDefault', { table: target });
		}
	}
	/** A view-definition change: apply it to the query now and save it soon. */
	function viewChanged() {
		offset = 0;
		viewAutosave.change();
		loadRows().catch((e) => (error = message(e)));
	}
	async function editCatalog<M extends 'saveCatalogProperty' | 'saveCatalogRule'>(
		method: M,
		args: M extends 'saveCatalogProperty' ? SaveCatalogPropertyArgs : SaveCatalogRuleArgs
	) {
		const workspace = database,
			target = table;
		if (!workspace || busy || writing || autosaving || navigationLoading || args.table !== target)
			throw new Error('Finish the active operation before editing the catalog.');
		writing = true;
		try {
			const result =
				method === 'saveCatalogProperty'
					? await workspace.request('saveCatalogProperty', args as SaveCatalogPropertyArgs)
					: await workspace.request('saveCatalogRule', args as SaveCatalogRuleArgs);
			if (database !== workspace || table !== target)
				throw new Error('The workspace changed. Reopen the catalog to see the saved result.');
			await refresh();
			return result;
		} finally {
			if (database === workspace) writing = false;
		}
	}
	async function loadViews() {
		if (!database || !table) return;
		const workspace = database,
			target = table,
			request = ++viewsRequest;
		const result = await workspace.request('listViews', { table: target });
		const preferred = await workspace.request('getViewDefault', { table: target });
		const related = await workspace.request('getRelatedViewDefault', { table: target });
		const relatedWritable = await workspace
			.request('writeability', { table: 'related_view_defaults' })
			.catch(() => null);
		const permission = await workspace
			.request('writeability', { table: 'view_defaults' })
			.catch(() => null);
		if (database !== workspace || table !== target || request !== viewsRequest) return;
		preferredView = preferred;
		relatedView = related;
		relatedPermission = relatedWritable;
		defaultPermission = permission;
		savedViews = result.views;
		viewsUnavailable = result.unavailable;
		// Keep the applied revision and query. A remote edit must not silently
		// replace this device's configuration or defeat optimistic conflict checks.
	}
	async function chooseView(id: string | null): Promise<boolean> {
		const usable = (view: SavedViewRecord | undefined) =>
			id === null || (!!view?.definition && !!view.view && !view.unavailable);
		if (!usable(savedViews.find((view) => view.id === id))) return false;
		if (!discard()) return false;
		// Let the outgoing view's save land first: switching back must show what it
		// saved, not the list entry from before that save.
		await viewAutosave.flush();
		const view = id === null ? null : savedViews.find((view) => view.id === id);
		if (!usable(view ?? undefined)) return false;
		locationRequest++;
		navigationLoading = false;
		explicitView = id;
		applyView(view ?? null);
		const version = editorVersion;
		await loadRows();
		if (version === editorVersion) {
			await reflectLocation();
			if (version === editorVersion) recordRecent();
		}
		return true;
	}
	function applyView(view: SavedViewRecord | null) {
		// Save the outgoing view before its settings are replaced.
		void viewAutosave.flush();
		gridDraft = null;
		gridContext++;
		editorVersion++;
		viewVersion++;
		actionReferenceSearch = {};
		editing = false;
		selected = null;
		draft = {};
		savedDraft = '';
		autosaveFailure = '';
		const definition = view?.definition;
		columns = definition?.columns?.filter((col) => col !== (display ?? 'id')) ?? null;
		widths = { ...definition?.widths };
		wrap = [...(definition?.wrap ?? [])];
		filters = definition?.filters?.map((filter) => ({ ...filter })) ?? [];
		filterGroups = $state.snapshot(definition?.groups ?? []);
		actions = $state.snapshot(definition?.actions ?? []);
		actionLayout = definition?.layout ? $state.snapshot(definition.layout) : undefined;
		timeZone = definition?.timeZone ?? '';
		dayStartMinutes = definition?.dayStartMinutes ?? 0;
		presentation = definition?.presentation
			? $state.snapshot(definition.presentation)
			: { kind: 'table' };
		loadBoardOptions();
		search = definition?.search ?? '';
		trash = definition?.trash ?? false;
		sorts = definition?.sort?.map((clause) => ({ ...clause })) ?? [];
		offset = 0;
		chosenView = view ?? null;
		if (view?.updated_at) viewRevisions.set(view.id, view.updated_at);
		viewBaseline = JSON.stringify(savedDefinition());
		error = '';
	}
	async function setDefaultView(id: string | null, related = false) {
		const displayed = related ? relatedView : preferredView;
		const permission = related ? relatedPermission : defaultPermission;
		if (!database || busy || !displayed || !permission?.writable) return;
		const workspace = database,
			target = table,
			version = viewVersion;
		const expectedUpdatedAt = displayed.updated_at;
		busy = true;
		writing = true;
		try {
			const saved = await workspace.request(related ? 'setRelatedViewDefault' : 'setViewDefault', {
				table: target,
				viewId: id,
				expectedUpdatedAt
			});
			if (database !== workspace || table !== target || version !== viewVersion) return;
			if (related) relatedView = saved;
			else preferredView = saved;
			defaultViewNotice = saved.unavailable;
			await refresh();
			notice = related
				? 'Related-record view saved.'
				: 'Default view saved. It applies when opening this table.';
		} catch (e) {
			if (database === workspace && table === target) error = message(e);
		} finally {
			if (database === workspace) {
				busy = false;
				writing = false;
			}
		}
	}
	async function saveNamedView(name: string, update: boolean) {
		if (!database || busy) return;
		const workspace = database,
			target = table,
			version = viewVersion;
		await viewAutosave.flush();
		const selectedView = chosenView;
		if (update && !selectedView?.updated_at)
			throw new Error('Reopen this view before updating it.');
		const definition = savedDefinition();
		busy = true;
		writing = true;
		try {
			const saved = await workspace.request('saveView', {
				table: target,
				name,
				definition,
				...(update
					? {
							id: selectedView!.id,
							expectedUpdatedAt: viewRevisions.get(selectedView!.id) ?? selectedView!.updated_at!
						}
					: {})
			});
			if (saved.updated_at) viewRevisions.set(saved.id, saved.updated_at);
			if (workspace !== database || table !== target || version !== viewVersion) return;
			// A view saved as new is the user's own choice.
			if (!update) explicitView = saved.id;
			chosenView = saved;
			viewBaseline = JSON.stringify(definition);
			await refresh();
			await reflectLocation();
		} finally {
			if (database === workspace) {
				busy = false;
				writing = false;
			}
		}
	}
	async function deleteNamedView(id: string) {
		if (!database || busy) return;
		const workspace = database,
			target = table,
			version = viewVersion;
		await viewAutosave.flush();
		const selectedView = chosenView;
		if (id !== selectedView?.id || !selectedView.updated_at)
			throw new Error('Reopen this view before deleting it.');
		if (!discard()) return;
		busy = true;
		writing = true;
		try {
			await workspace.request('deleteView', {
				id,
				expectedUpdatedAt: viewRevisions.get(id) ?? selectedView.updated_at
			});
			const fallback = await openDefaultView(workspace, target);
			if (workspace !== database || table !== target || version !== viewVersion) return;
			applyView(fallback.view);
			defaultViewNotice = fallback.unavailable;
			await refresh();
			await reflectLocation();
			notice = 'View deleted; records kept';
		} finally {
			if (database === workspace) {
				busy = false;
				writing = false;
			}
		}
	}
	function edit(row: Row | null, reflect = true, discardConfirmed = false): boolean {
		if (!discardConfirmed && !discard()) return false;
		explicitCreation = new Set();
		referenceCreation = null;
		copiedCreation = null;
		undoPaused = false;
		editorVersion++;
		selected = row;
		session = {
			table,
			id: row ? String(row.id) : null,
			revision: row ? String(row.updated_at) : null
		};
		autosaveFailure = '';
		blockedFields = {};
		lastEdited = undefined;
		commitNow = false;
		provisional = false;
		draft = rowDraft(row);
		references = {};
		referenceSearch = {};
		optionValues = {};
		error = '';
		editing = true;
		savedDraft = JSON.stringify(draft);
		for (const p of properties.filter((p) => p.type === 'ref' || p.type === 'multi_ref'))
			void loadReferences(p);
		for (const p of properties.filter((p) => p.type === 'select' || p.type === 'multi_select'))
			void loadOptions(p);
		if (reflect) void reflectLocation();
		return true;
	}
	function rowDraft(row: Row | null) {
		const values: Record<string, string> = {};
		for (const p of properties) {
			const value =
				row?.[p.col] ?? (!row && !p.default_value?.startsWith('sql:') ? p.default_value : null);
			values[p.col] =
				value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
		}
		return values;
	}
	async function moveBoardRecord(row: Row, value: string | null) {
		const property = properties.find((p) => p.col === presentation.groupColumn);
		flushAutosave();
		await autosaveChain;
		if (!database || !property || !canEditCell(property) || busy || navigationLoading || unsaved) {
			error = 'Finish the current edit before moving a record.';
			return;
		}
		const workspace = database,
			target = table;
		busy = true;
		writing = true;
		error = '';
		try {
			await workspace.request('write', {
				table: target,
				patch: { id: row.id, [property.col]: value },
				expectedUpdatedAt: editRevision(row)
			});
			if (database === workspace && table === target) await refresh();
		} catch (e) {
			if (database === workspace) error = message(e);
		} finally {
			if (database === workspace) {
				busy = false;
				writing = false;
			}
		}
	}
	async function resolveField(property: Property) {
		if (!database || !selected || !connectedHub || busy || writing || navigationLoading) return;
		// Resolve needs the stored record: save pending edits first.
		flushAutosave();
		await autosaveChain;
		if (dirty || busy || writing) {
			error =
				'Some changes could not be saved. Fix them before resolving. Your draft has been kept.';
			return;
		}
		const workspace = database,
			version = editorVersion,
			target = table,
			original = $state.snapshot(selected),
			connection = connectedHub;
		const current = () =>
			database === workspace &&
			editorVersion === version &&
			table === target &&
			connectedHub === connection;
		busy = true;
		writing = true;
		error = '';
		try {
			const { record, result } = await resolveDerivedRecord(
				workspace,
				connection,
				target,
				original,
				property.col,
				{ maxRows, tables: $state.snapshot(included) },
				current
			);
			if (!current()) return;
			const reconciled = reconcileUndo(draft, rowDraft(original), rowDraft(record));
			selected = record;
			draft = reconciled.values;
			savedDraft = reconciled.baseline;
			undoPaused = reconciled.dirty;
			error = result.failed.map((failure) => failure.error).join(' ');
			notice = result.failed.length
				? 'Some derived values could not be resolved.'
				: 'Resolved and synced';
			await refresh();
		} catch (failure) {
			if (current()) error = message(failure);
		} finally {
			if (database === workspace) {
				busy = false;
				writing = false;
			}
		}
	}
	async function save() {
		if (!database || busy || navigationLoading || !editing || selected?.deleted_at != null) return;
		const workspace = database,
			version = editorVersion,
			target = table;
		writing = true;
		busy = true;
		error = '';
		try {
			const patch = recordPatch(
				draftProperties,
				draft,
				selected,
				explicitCreation,
				copiedCreation ?? {}
			);
			const stored: Row = await workspace.request('write', {
				table: target,
				patch,
				...(selected ? { expectedUpdatedAt: editRevision(selected) } : {})
			});
			if (database !== workspace || editorVersion !== version || table !== target) return;
			selected = stored;
			session.id = String(stored.id);
			session.revision = String(stored.updated_at);
			draft = rowDraft(stored);
			savedDraft = JSON.stringify(draft);
			explicitCreation = new Set();
			copiedCreation = null;
			blockedFields = {};
			autosaveFailure = '';
			undoPaused = false;
			await refresh();
			await reflectLocation(true);
		} catch (e) {
			if (database === workspace && editorVersion === version) error = message(e);
		} finally {
			if (database === workspace) {
				writing = false;
				busy = false;
			}
		}
	}
	async function undoLastSavedChange() {
		if (!database || busy || navigationLoading) return;
		// Undo reverts the latest edit, so pending edits are saved first.
		flushAutosave();
		await autosaveChain;
		if (!database || busy || navigationLoading) return;
		if ($viewAutosave.pending) {
			// Undo reverts the latest view edit, so it must be saved first.
			const workspace = database;
			await viewAutosave.flush();
			if (database !== workspace) return;
			undoAction = (await workspace.request('undoStatus', {})).action;
		}
		if (!database || !undoAction || busy || navigationLoading) return;
		const workspace = database,
			action = undoAction;
		let version = editorVersion;
		let promoted = false;
		undoPaused = true;
		writing = true;
		busy = true;
		error = '';
		try {
			const receipt = await workspace.request('undo', { receiptId: action.receiptId });
			if (database !== workspace || editorVersion !== version) return;
			if (action.table === 'views') {
				// Read the reverted view directly: the write's own refresh can supersede
				// a shared loadViews() and leave the old definition applied.
				const target = table;
				const list = await workspace.request('listViews', { table: target });
				if (database !== workspace || editorVersion !== version || table !== target) return;
				savedViews = list.views;
				if (chosenView?.id === action.rowId)
					applyView(list.views.find((view) => view.id === action.rowId) ?? null);
			}
			if (gridDraft && table === action.table && gridDraft.cell.rowId === action.rowId) {
				const cell = gridDraft;
				gridDraft = null;
				selected = receipt;
				undoPaused = false;
				if (cell.raw !== rawValue(cell.baseline[cell.cell.column])) {
					const before = rowDraft(cell.baseline);
					const reconciled = reconcileUndo(
						{ ...before, [cell.cell.column]: cell.raw },
						before,
						rowDraft(receipt)
					);
					draft = reconciled.values;
					savedDraft = reconciled.baseline;
					undoPaused = reconciled.dirty;
					editing = true;
					version = ++editorVersion;
					promoted = true;
					explicitCreation = new Set();
					for (const p of properties.filter((p) => p.type === 'ref' || p.type === 'multi_ref'))
						void loadReferences(p);
					for (const p of properties.filter(
						(p) => p.type === 'select' || p.type === 'multi_select'
					))
						void loadOptions(p);
				}
			} else if (editing && selected && table === action.table && selected.id === action.rowId) {
				const reconciled = reconcileUndo(draft, rowDraft(selected), rowDraft(receipt));
				selected = receipt;
				draft = reconciled.values;
				savedDraft = reconciled.baseline;
				undoPaused = reconciled.dirty;
			} else {
				undoPaused = dirty;
			}
			autosaveFailure = '';
			notice = `Undid the last saved change in ${action.table}`;
			await refresh();
			if (promoted && database === workspace && editorVersion === version)
				await reflectLocation(true);
		} catch (e) {
			if (database === workspace && editorVersion === version) error = message(e);
		} finally {
			if (database === workspace) {
				writing = false;
				busy = false;
			}
		}
	}
	async function toggleTrash() {
		if (!database || !selected || busy || navigationLoading) return;
		const restoring = selected.deleted_at != null;
		const preserveDraft = restoring && undoPaused;
		if (!preserveDraft && !discard()) return;
		await autosaveChain;
		if (!database || !selected || busy || navigationLoading) return;
		const workspace = database,
			version = editorVersion,
			target = table;
		writing = true;
		busy = true;
		error = '';
		try {
			const receipt = await workspace.request('write', {
				table: target,
				patch: { id: selected.id, deleted_at: restoring ? null : true },
				expectedUpdatedAt: editRevision(selected)
			});
			if (database !== workspace || editorVersion !== version || table !== target) return;
			if (preserveDraft) {
				const reconciled = reconcileUndo(draft, rowDraft(selected), rowDraft(receipt));
				selected = receipt;
				draft = reconciled.values;
				savedDraft = reconciled.baseline;
				undoPaused = reconciled.dirty;
			} else {
				editorVersion++;
				editing = false;
				selected = null;
			}
			notice = restoring ? 'Record restored' : 'Moved to trash';
			await refresh();
			await reflectLocation(true);
		} catch (e) {
			if (database === workspace && editorVersion === version) error = message(e);
		} finally {
			if (database === workspace) {
				writing = false;
				busy = false;
			}
		}
	}
	async function syncConnection(candidate: HubConnection, isCurrent: () => boolean) {
		if (!database || busy || !isCurrent()) throw new Error('Connection is no longer current.');
		const workspace = database;
		const current = () => database === workspace && isCurrent();
		let connection: HubConnection | null = null;
		let accepted = false;
		let failure: unknown;
		busy = true;
		connecting = true;
		error = '';
		syncError = '';
		try {
			const hub = createHttpHub(candidate.endpoint, candidate.token, fetch);
			connection = { endpoint: hub.endpoint, token: candidate.token };
			const result = await workspace.request('sync', {
				...connection,
				maxRows,
				tables: $state.snapshot(included)
			});
			if (!current()) return;
			accepted = true;
			saveReplicaPreferences();
		} catch (e) {
			if (!current()) return;
			// Core binding checks precede HTTP. A cap still permits usage/notifications.
			accepted = !!connection && message(e) === 'hub HTTP 429';
			failure = e;
			error = message(e);
			syncError = error;
		} finally {
			if (current()) {
				// A refresh failure must not revoke a successfully installed credential.
				await refresh().catch(async (e) => {
					if (!current()) return;
					await loadWriteability();
					if (current()) error = `${error} Could not refresh local records: ${message(e)}`.trim();
				});
				if (current() && accepted && connection) {
					connectedHub = connection;
					endpoint = connection.endpoint;
					token = connection.token;
				}
			}
			if (database === workspace) busy = false;
			connecting = false;
			syncDetail = '';
		}
		if (current() && !accepted) throw failure ?? new Error('Connection failed.');
	}

	// Sync runs by itself: push 750 ms after a write, pull when the hub signals a change,
	// and check every 60 s (2 s while its socket is down) while this tab is visible.
	let backupActivity = $state('');
	let liveness = $state<Liveness | undefined>();
	let connecting = $state(false),
		syncSlow = $state(false),
		syncDetail = $state(''),
		syncError = $state(''),
		syncRevision = $state(0),
		dataRevision = $state(0);
	let wakeSync = () => {};
	let savedReplica = '';
	function saveReplicaPreferences() {
		const next = JSON.stringify({ maxRows, tables: included });
		if (next === savedReplica) return;
		try {
			localStorage.setItem('iris:replica', next);
			savedReplica = next;
		} catch {
			/* Preference storage does not affect sync. */
		}
	}
	// Sync rounds report progress; a round starts at its first report.
	$effect(() => {
		const workspace = database;
		if (!workspace) return;
		let started = 0;
		const progressed = (event: Event) => {
			const p = (event as CustomEvent<SyncProgress>).detail;
			if (!p.tablesDone && !p.rowsReceived) started = Date.now();
			syncDetail = syncProgressLabel(p, Date.now() - started);
		};
		workspace.addEventListener('syncprogress', progressed);
		return () => workspace.removeEventListener('syncprogress', progressed);
	});
	// The worker's search index step reports how far it is. Until it catches up, search and
	// links show what is indexed; finishing refreshes searched rows and links once.
	let searchIndexing = $state(0);
	$effect(() => {
		const workspace = database;
		if (!workspace) return;
		const indexed = (event: Event) => {
			const status = (event as CustomEvent<SearchIndexStatus>).detail;
			const left = status.indexing ? status.pending : 0;
			if (searchIndexing && !left) {
				dataRevision++;
				if (search.trim()) void refresh().catch((e) => (error = message(e)));
			}
			searchIndexing = left;
		};
		workspace.addEventListener('searchindex', indexed);
		return () => {
			workspace.removeEventListener('searchindex', indexed);
			searchIndexing = 0;
		};
	});
	async function backgroundSync(workspace: WorkspaceDatabase, connection: HubConnection) {
		const slow = setTimeout(() => (syncSlow = true), 600);
		try {
			await workspace.request('sync', {
				...connection,
				maxRows,
				tables: $state.snapshot(included)
			});
			if (database !== workspace) return;
			syncError = '';
			saveReplicaPreferences();
			// A sync that moved rows refreshes through the change event; this keeps the pill current.
			const status = await workspace.request('status');
			if (database !== workspace) return;
			lastSync = status.lastSuccessfulSync;
			pendingEdits = status.pendingUiEdits;
			rejectedCount = status.rejected;
			skippedDetails = status.skippedDetails ?? [];
			if (status.skippedTables.join('\n') !== skipped.join('\n')) await refresh();
			syncRevision++;
		} catch (e) {
			if (database === workspace) syncError = message(e);
			throw e;
		} finally {
			clearTimeout(slow);
			syncSlow = false;
			syncDetail = '';
		}
	}
	$effect(() => {
		const workspace = database,
			connection = connectedHub;
		if (!workspace || !connection || demo) return;
		let leader = false;
		const scheduler = new SyncScheduler(
			{
				ready: () =>
					leader &&
					database === workspace &&
					connectedHub === connection &&
					document.visibilityState === 'visible' &&
					navigator.onLine,
				run: () => backgroundSync(workspace, connection)
			},
			() => {}
		);
		// The leader holds the hub's wake socket; a change message or a (re)opened
		// socket starts a round. While it is down, the 2 s check stands in.
		const socket = new ChangeSocket(connection.endpoint, connection.token, {
			wake: () => scheduler.wake(),
			state: (state) => {
				liveness = state;
				scheduler.cadence(state === 'reconnecting' ? 2000 : 60_000);
			}
		});
		const listen = () => {
			const on = leader && document.visibilityState === 'visible' && navigator.onLine;
			socket.want(on);
			if (!on) {
				liveness = undefined;
				scheduler.cadence(2000);
			}
		};
		// One visible tab runs the loop; the others refresh from its change broadcasts.
		const lead = leadership(navigator.locks, 'iris:sync-leader:workspace', (on) => {
			leader = on;
			listen();
			if (on) scheduler.wake();
		});
		const wake = () => {
			lead.want(document.visibilityState === 'visible');
			listen();
			scheduler.wake();
		};
		const changed = (event: Event) => {
			if ((event as CustomEvent).detail !== 'sync') scheduler.wrote();
		};
		wakeSync = wake;
		workspace.addEventListener('change', changed);
		document.addEventListener('visibilitychange', wake);
		window.addEventListener('online', wake);
		window.addEventListener('offline', listen);
		window.addEventListener('focus', wake);
		wake();
		return () => {
			wakeSync = () => {};
			scheduler.stop();
			socket.want(false);
			liveness = undefined;
			lead.want(false);
			workspace.removeEventListener('change', changed);
			document.removeEventListener('visibilitychange', wake);
			window.removeEventListener('online', wake);
			window.removeEventListener('offline', listen);
			window.removeEventListener('focus', wake);
		};
	});
	function syncAction(action: 'rejected' | 'connect') {
		if (action === 'connect') {
			const panel = document.getElementById('hub-connect') as HTMLDetailsElement | null;
			if (panel) panel.open = true;
			panel?.querySelector('summary')?.focus();
			return;
		}
		graphVisible = false;
		void tick().then(() => {
			const panel = document.getElementById('rejected-edits') as HTMLDetailsElement | null;
			if (!panel) return;
			panel.open = true;
			panel.scrollIntoView({ block: 'nearest' });
			panel.querySelector('summary')?.focus();
		});
	}

	let sidebarCollapsed = $state(false),
		shortcutKey = $state('⌘');
	onMount(() => {
		if (!/Mac|iPhone|iPad/.test(navigator.platform)) shortcutKey = 'Ctrl+';
		try {
			sidebarCollapsed = localStorage.getItem('iris:sidebar') === 'collapsed';
		} catch {
			/* The sidebar opens by default. */
		}
	});
	async function toggleSidebar() {
		const toggleFocused = !!document.activeElement?.closest('.sidebar-toggle');
		sidebarCollapsed = !sidebarCollapsed;
		try {
			localStorage.setItem('iris:sidebar', sidebarCollapsed ? 'collapsed' : 'open');
		} catch {
			/* The choice lasts for this page only. */
		}
		if (!toggleFocused) return;
		// The pressed toggle leaves with its container; focus moves to the other one.
		await tick();
		document
			.querySelector<HTMLElement>(
				sidebarCollapsed ? '.link-toolbar > .sidebar-toggle' : '.sidebar-head > .sidebar-toggle'
			)
			?.focus();
	}
	async function find() {
		offset = 0;
		await reflectLocation(true);
		try {
			await loadRows();
		} catch (e) {
			error = message(e);
		}
	}
	async function searchWorkspace(text: string, offset: number) {
		if (!database) throw new Error('Open a workspace first.');
		const workspace = database;
		const hits = await workspace.request('search', { text, offset, limit: 50 });
		return labelStatus(hits, catalog.properties, async (table, id) => {
			const [row] = await workspace.request('rows', {
				view: { table, filters: [{ column: 'id', op: 'eq', value: id }], limit: 1 }
			});
			return row?.status;
		});
	}
	async function openRecord(
		target: { table: string; id: string },
		sourceIsCurrent: () => boolean,
		preserveView = false
	) {
		if (!database || busy) return false;
		locationRequest++;
		navigationLoading = false;
		const workspace = database,
			version = editorVersion,
			request = ++recordOpenVersion,
			find = findVersion;
		const current = () =>
			database === workspace &&
			version === editorVersion &&
			request === recordOpenVersion &&
			!busy &&
			sourceIsCurrent();
		const known =
			preserveView && table === target.table
				? rows.find((row) => String(row.id) === target.id)
				: undefined;
		if (known) return openListedRecord(known, target.id);
		let found: Row[];
		try {
			// Picker labels and saved-view projections are not editable record snapshots.
			found = await workspace.request('rows', {
				view: {
					table: target.table,
					filters: [{ column: 'id', op: 'eq', value: target.id }],
					trash: preserveView && trash,
					limit: 1
				}
			});
		} catch (e) {
			if (current()) throw e;
			return false;
		}
		if (!current()) return false;
		if (!found[0])
			throw new Error(
				'This record is not available locally. It may be missing, in the trash, or outside this replica.'
			);
		if (!discard()) return false;
		locationRequest++;
		navigationLoading = false;
		if (preserveView && table === target.table) editing = false;
		else resetView();
		table = target.table;
		graphVisible = false;
		edit(found[0], false);
		// A palette opened while this record was loading stays open.
		if (findVersion === find) showFind(false);
		const openedVersion = editorVersion;
		await tick();
		if (database !== workspace || editorVersion !== openedVersion) return false;
		recordHeading?.focus();
		let loaded = true;
		await Promise.all([loadRows(), loadViews(), loadWriteability()]).catch((e) => {
			loaded = false;
			if (database === workspace && editorVersion === openedVersion) error = message(e);
		});
		if (database !== workspace || editorVersion !== openedVersion) return false;
		await reflectLocation();
		if (loaded && database === workspace && editorVersion === openedVersion) recordRecent();
		return true;
	}
	/** A row the list already shows paints in the same frame. Editing unlocks when
	 * the fresh full row arrives: list rows can be projected, truncated or stale. */
	async function openListedRecord(listed: Row, id: string) {
		const workspace = database!;
		if (!discard()) return false;
		locationRequest++;
		navigationLoading = false;
		editing = false;
		// Asked before the editor's own reads, so the worker answers it first.
		const fresh = workspace.request('rows', {
			view: { table, filters: [{ column: 'id', op: 'eq', value: id }], trash, limit: 1 }
		});
		edit(listed, false, true);
		provisional = true;
		showFind(false);
		const openedVersion = editorVersion;
		const current = () => database === workspace && editorVersion === openedVersion;
		await tick();
		if (current()) recordHeading?.focus();
		let row: Row | undefined;
		try {
			[row] = await fresh;
		} catch (e) {
			if (!current()) return false;
			closeRecord();
			throw e;
		}
		if (!current()) return false;
		if (!row) {
			closeRecord();
			throw new Error(
				'This record is not available locally. It may be missing, in the trash, or outside this replica.'
			);
		}
		selected = row;
		draft = rowDraft(row);
		savedDraft = JSON.stringify(draft);
		provisional = false;
		await reflectLocation();
		if (current()) recordRecent();
		return true;
	}
	function openSearchHit(hit: SearchHit) {
		const version = findVersion;
		return openRecord(hit, () => findVisible && findVersion === version);
	}
	function openSearchDestination(destination: PaletteDestination): Promise<boolean> {
		const version = findVersion;
		return openDestination(
			{
				table: destination.table,
				view: destination.kind === 'view' ? destination.id : null,
				row: null
			},
			() => findVisible && findVersion === version
		);
	}
	async function openDestination(
		destination: Destination,
		sourceIsCurrent: () => boolean,
		reservedRequest?: number
	): Promise<boolean> {
		if (!database || busy || writing) return false;
		const workspace = database,
			sourceEditor = editorVersion,
			request = reservedRequest ?? ++recordOpenVersion,
			find = findVersion;
		const current = () =>
			database === workspace &&
			editorVersion === sourceEditor &&
			request === recordOpenVersion &&
			sourceIsCurrent();
		let resolved;
		try {
			resolved = await resolveDestination(workspace, destination, table);
		} catch (e) {
			if (current()) throw e;
			return false;
		}
		if (!current() || busy || writing || !discard()) return false;
		locationRequest++;
		navigationLoading = false;
		resetView();
		explicitView = destination.view;
		catalog = resolved.catalog;
		table = resolved.table;
		graphVisible = false;
		applyView(resolved.view);
		defaultViewNotice = resolved.defaultNotice;
		if (resolved.row) {
			trash = !!resolved.row.deleted_at;
			edit(resolved.row, false);
		}
		// A palette opened while this destination was resolving stays open.
		if (findVersion === find) showFind(false);
		const openedVersion = editorVersion;
		let loaded = true;
		await Promise.all([loadRows(), loadViews(), loadWriteability()]).catch((e) => {
			loaded = false;
			if (database === workspace && editorVersion === openedVersion) error = message(e);
		});
		if (database !== workspace || editorVersion !== openedVersion) return false;
		await reflectLocation();
		if (database !== workspace || editorVersion !== openedVersion) return false;
		if (loaded) recordRecent();
		if (resolved.row) {
			await tick();
			recordHeading?.focus();
		}
		return true;
	}
	// Mentions, view embeds and their pickers read through the open workspace's core.
	setContext(
		EDITOR_LINKS,
		createEditorLinks(((op, args) => {
			const workspace = database;
			if (!workspace) return Promise.reject(Error('Open a workspace to resolve links.'));
			return op === 'catalog'
				? Promise.resolve(catalog)
				: workspace.request(op as 'search', args as never);
		}) as LinkRequest)
	);
	async function openSourceLink(url: string): Promise<boolean> {
		if (!database || busy || writing)
			throw Error('Wait for the current save, then open the link again.');
		const workspace = database,
			version = editorVersion,
			request = ++recordOpenVersion;
		const current = () =>
			database === workspace &&
			editorVersion === version &&
			recordOpenVersion === request &&
			(editing || !!gridDraft) &&
			!findVisible;
		try {
			const { destination, view } = await workspace.request('resolveSourceLink', { url });
			if (!current()) throw new DOMException('Navigation superseded', 'AbortError');
			if (!destination && !view) return false;
			// Web Markdown publishes each transaction synchronously. The shared
			// destination guard checks that live draft immediately before discard;
			// opening a link never commits an inline cell or replaces its source.
			const opened = await openDestination(
				destination
					? { ...destination, view: null }
					: { table: view!.table, view: view!.view, row: null },
				current,
				request
			);
			if (!opened) throw new DOMException('Navigation canceled', 'AbortError');
			return opened;
		} catch (reason) {
			if (!current()) throw new DOMException('Navigation superseded', 'AbortError');
			throw reason;
		}
	}
	async function openRelatedRecord(
		target: { table: string; id: string },
		button: HTMLButtonElement
	) {
		if (!target.table || busy || relationOpening === editorVersion) return;
		const workspace = database,
			version = editorVersion;
		const current = () =>
			database === workspace && editorVersion === version && editing && !findVisible;
		relationOpening = version;
		error = '';
		try {
			await openRecord(target, current);
		} catch (e) {
			if (current()) error = message(e);
		} finally {
			if (relationOpening === version) relationOpening = null;
			await tick();
			if (current() && !busy && button.isConnected) button.focus();
		}
	}
	onDestroy(() => {
		locationRequest++;
		editorVersion++;
		database?.close();
		database = null;
		pins.setWorkspace(null);
		recentsRequest++;
	});
</script>

{#snippet undoButton()}
	<button
		type="button"
		class="secondary"
		aria-keyshortcuts="Meta+Z Control+Z"
		onclick={undoLastSavedChange}
		disabled={!undoAction || busy || navigationLoading}
		title={undoAction
			? `Last saved change in ${undoAction.table}`
			: 'No saved change to undo in this session'}
		><IconArrowBackUp size={16} />Undo last saved change</button
	>
{/snippet}

{#snippet sidebarToggle()}
	<button
		type="button"
		class="secondary icon-button sidebar-toggle"
		aria-controls="workspace-sidebar"
		aria-expanded={!sidebarCollapsed}
		aria-label={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
		title={`${sidebarCollapsed ? 'Show' : 'Hide'} sidebar (${shortcutKey}\\)`}
		onclick={toggleSidebar}
		>{#if sidebarCollapsed}<IconLayoutSidebarLeftExpand
				size={18}
			/>{:else}<IconLayoutSidebarLeftCollapse size={18} />{/if}</button
	>
{/snippet}

<svelte:head><title>Workspace | Iris</title></svelte:head>
<svelte:document
	onvisibilitychange={() => {
		if (opened && document.visibilityState === 'visible') void pins.refresh();
	}}
/>
<svelte:window
	onkeydown={(event) => {
		if (
			opened &&
			!catalogEditing &&
			!findVisible &&
			!onlineBrowser &&
			!event.defaultPrevented &&
			!event.isComposing &&
			(event.metaKey || event.ctrlKey) &&
			event.shiftKey &&
			event.key.toLowerCase() === 'c'
		) {
			const target = event.target;
			if (
				!(target instanceof HTMLElement) ||
				target.closest('input, textarea, select, [contenteditable="true"]')
			)
				return;
			const ids = editing && selected ? [String(selected.id)] : selectedRowIds;
			if (ids.length) {
				event.preventDefault();
				void copyIds(ids);
			}
			return;
		}
		if (
			savedUndoShortcut(event) &&
			(undoAction || $viewAutosave.pending) &&
			!busy &&
			!navigationLoading
		) {
			event.preventDefault();
			void undoLastSavedChange();
			return;
		}
		// The shell, and with it the sidebar, also shows while a remembered workspace reopens.
		if ((event.metaKey || event.ctrlKey) && event.key === '\\' && (opened || restoring)) {
			event.preventDefault();
			toggleSidebar();
			return;
		}
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && opened) {
			event.preventDefault();
			if (!busy && !findVisible && !onlineBrowser) showFind(true);
		}
	}}
	ononline={() => (online = true)}
	onoffline={() => (online = false)}
	onpagehide={(event) => {
		flushAutosave();
		void viewAutosave.flush();
		// Chrome can crash the tab when it evicts a page from the back/forward cache while
		// its frozen database worker is mid-write to OPFS, and a cached page keeps the
		// database's file handles from the next one. Stop the worker unless a save is still
		// landing; a page restored without it reloads, which reopens the workspace.
		if (event.persisted && database && !writing && !autosaving && !$viewAutosave.pending) {
			database.terminate();
			stoppedForCache = true;
		}
	}}
	onpageshow={(event) => {
		if (event.persisted && stoppedForCache) location.reload();
	}}
	onbeforeunload={(e) => {
		if (dirty || writing || autosaving || $viewAutosave.pending) {
			flushAutosave();
			void viewAutosave.flush();
			e.preventDefault();
			e.returnValue = '';
		}
	}}
/>

{#if !opened && !restoring}
	<main class="start">
		<a class="back" href="/"><IconArrowLeft size={18} /> Iris</a>
		<h1>Open Iris</h1>
		<p>Connect your Soma workspace to browse and edit records on this device.</p>
		<div class="start-actions">
			<button onclick={() => openWorkspace(false)} disabled={busy || !ready}
				>Open my workspace</button
			><button class="secondary" onclick={() => openWorkspace(true)} disabled={busy || !ready}
				>Try sample workspace</button
			>
		</div>
		<p class="hint">
			The sample is a separate, editable workspace. It never connects to your account.
		</p>
		{#if error}<p role="alert" class="failure">{error}</p>{/if}
	</main>
{:else}
	{#if onlineBrowser && database === onlineBrowser.workspace && table === onlineBrowser.table && connectedHub === onlineBrowser.connection}
		{@const context = onlineBrowser}
		<RemoteBrowser
			table={context.table}
			properties={catalog.properties.filter((p) => p.tbl === context.table)}
			readPage={(cursor) =>
				context.workspace.request('remoteRows', {
					...context.connection,
					table: context.table,
					limit: 50,
					...(cursor === undefined ? {} : { cursor })
				})}
			readRow={(id) =>
				context.workspace.request('remoteRow', { ...context.connection, table: context.table, id })}
			onclose={() => {
				onlineBrowser = null;
			}}
		/>
	{/if}
	{#if findVisible}
		<SearchDialog
			search={searchWorkspace}
			onchoose={openSearchHit}
			onclose={() => showFind(false)}
			incomplete={skipped.length > 0}
			indexing={searchIndexing}
			destinations={findNavigation.destinations}
			navigationLoading={findNavigation.loading}
			navigationError={findNavigation.error}
			onnavigate={openSearchDestination}
		/>
	{/if}
	{#if referenceCreation && referenceCreation.version === editorVersion}
		{@const creation = referenceCreation}
		<ReferenceCreateDialog
			plan={creation.plan}
			error={creation.error}
			busy={writing}
			oncancel={() => (referenceCreation = null)}
			onsave={(plan) => createReference(creation.property, '', plan)}
		/>
	{/if}
	{#if downloadPrompt}
		{#key downloadPrompt}<DownloadPrompt
				detail={downloadPrompt}
				prefs={{ maxRows, tables: included }}
				onapprove={approveDownload}
				ondismiss={dismissDownload}
			/>{/key}
	{/if}
	{#if catalogEditing}
		<CatalogEditor
			{table}
			{catalog}
			onclose={() => (catalogEditing = false)}
			onproperty={async (args) => (await editCatalog('saveCatalogProperty', args)) as Property}
			onrule={async (args) => await editCatalog('saveCatalogRule', args)}
		/>
	{/if}
	<!-- The fieldset only disables every control while a write is in flight; it is
	     not a group, so the sidebar and records stay top-level landmarks. -->
	<fieldset class="workspace-controls" disabled={writing} role="none">
		<div class="data-shell" class:collapsed={sidebarCollapsed}>
			<aside class="tables" id="workspace-sidebar" inert={sidebarCollapsed}>
				<div class="sidebar-head">
					<a
						class="wordmark"
						href="/"
						aria-disabled={writing}
						onclick={(event) => {
							if (writing) event.preventDefault();
						}}><IconDatabase size={22} /> Iris</a
					>{@render sidebarToggle()}
				</div>
				<div class="workspace-label">
					{demo ? 'Sample workspace' : 'My workspace'}<span
						>{demo ? 'Example data' : 'Stored on this device'}</span
					>
				</div>
				<button class="secondary" onclick={() => showFind(true)} disabled={busy}
					><IconSearch size={16} /> Find records <kbd>⌘K</kbd></button
				>
				<SidebarRecents
					entries={recentEntries}
					current={recentDestination()}
					busy={busy || writing}
					storageError={[recentReadError, recentStorageError].filter(Boolean).join(' ')}
					onchoose={openRecent}
					onremove={removeRecent}
				/>
				<SidebarPinsView
					pins={activePins}
					current={table}
					disabled={busy || writing}
					mutationDisabled={pinsDisabled}
					error={pinState.error || pinState.snapshot?.unavailable || null}
					onchoose={changeTable}
					onunpin={(id) => mutatePins(() => pins.unpin(id))}
					onreorder={(id, to) => mutatePins(() => pins.reorder(id, to))}
					onretry={() => pins.refresh()}
				/>
				{#if workspaceReady}<SidebarTables
						tables={unpinnedTables(catalog.tables, activePins)}
						current={table}
						disabled={busy || writing}
						pinDisabled={pinsDisabled}
						onchoose={changeTable}
						onpin={(table) => mutatePins(() => pins.pin(table))}
					/>{:else}<Skeleton shape="list" rows={6} label="Loading tables" />{/if}
				<button
					class="secondary"
					onclick={() => {
						if (closeRecord()) {
							graphVisible = !graphVisible;
						}
					}}>{graphVisible ? 'Records' : 'Table graph'}</button
				>
				<div class="sidebar-foot">
					{#if !demo}
						{#key connectedHub}<HubServices
								connection={connectedHub}
								{syncRevision}
								canReview={!busy &&
									!writing &&
									!autosaving &&
									!dirty &&
									!gridDraft &&
									pendingEdits === 0}
							/>{/key}
						<details class="connect" id="hub-connect">
							<summary>Connect to a hub</summary>
							{#if database}{#key database}<HubEnrollment
										core={database}
										bind:endpoint
										bind:token
										bind:pending={enrolling}
										disabled={busy}
										onconnect={syncConnection}
									/>{/key}{/if}
							<label for="max-rows">Automatic sync row limit</label><input
								id="max-rows"
								type="number"
								min="0"
								step="1"
								bind:value={maxRows}
								onchange={() => wakeSync()}
							/>
							<p class="hint">
								Larger tables stay out of automatic sync. Catalogs always sync. Local rows are
								retained.
							</p>
							{#if hiddenPromptTables.length}<div class="hidden-prompts">
									<p id="hidden-prompts-label">Download prompts turned off</p>
									<ul aria-labelledby="hidden-prompts-label">
										{#each hiddenPromptTables as hidden (hidden)}<li>
												<span><BreakName name={hidden} /></span><button
													class="secondary"
													aria-label={`Show prompt for ${hidden}`}
													onclick={() => (hiddenPromptTables = prompts.show(hidden))}
													>Show prompt</button
												>
											</li>{/each}
									</ul>
								</div>{/if}
						</details>
					{/if}
					{#if database}<SearchSettings {database} />{/if}
					{#if database}<Backup
							{database}
							{demo}
							connection={connectedHub}
							canRestore={!busy &&
								!writing &&
								!autosaving &&
								!dirty &&
								!gridDraft &&
								pendingEdits === 0}
							onactivity={(label) => (backupActivity = label)}
							onrestored={() => {
								// Every table was replaced: reopen on the first table, as a fresh workspace does.
								resetView();
								table = '';
							}}
						/>{/if}
					<button
						class="secondary leave"
						onclick={() => {
							if (!discard()) return;
							database?.close();
							database = null;
							pins.setWorkspace(null);
							recentsRequest++;
							recentEntries = [];
							opened = false;
							showFind(false);
							resetView();
							token = '';
							try {
								localStorage.removeItem('iris:workspace');
							} catch {
								/* Nothing was remembered. */
							}
						}}>Switch workspace</button
					>
					<div class="pill-dock">
						<SyncStatus
							{demo}
							connected={!!connectedHub}
							{online}
							syncing={connecting || syncSlow}
							{syncDetail}
							pending={pendingEdits}
							rejected={rejectedCount}
							{lastSync}
							error={syncError}
							activity={backupActivity}
							{liveness}
							indexing={searchIndexing}
							waiting={skippedDetails}
							onaction={syncAction}
						/>
					</div>
				</div>
			</aside>
			<main class="records">
				{#if sidebarCollapsed || (!editing && (table || undoAction))}<div class="link-toolbar">
						{#if sidebarCollapsed}{@render sidebarToggle()}{/if}
						{#if table && !editing}
							<button
								class="secondary"
								onclick={copyLink}
								disabled={navigationLoading || (editing && !selected)}
								><IconLink size={16} /> Copy link</button
							>
						{/if}
						{#if !editing && (table || undoAction)}{@render undoButton()}{/if}
					</div>{/if}
				{#if navigationLoading}<p role="status" class="hint">Opening link…</p>{/if}
				{#if notice}<p role="status" class="hint">{notice}</p>{/if}
				{#if error}<p role="alert" class="failure">{error}</p>{/if}
				{#if graphVisible}<SchemaGraph
						tables={catalog.tables}
						properties={catalog.properties}
						bind:groups
						onSelect={changeTable}
					/>{:else}
					{#if skipped.includes(table)}<div class="notice" data-testid="skipped-notice">
							<p>
								{currentSkip && willDownload(currentSkip, { maxRows, tables: included })
									? 'Downloading this table on this device. It becomes editable once its rows arrive.'
									: 'Not synced on this device. Its records here are read-only and may be incomplete.'}
							</p>
							<button
								class="secondary"
								disabled={busy || writing || !connectedHub || !online}
								onclick={() => {
									if (database && connectedHub)
										onlineBrowser = { workspace: database, table, connection: connectedHub };
								}}>Browse online</button
							>
							{#if currentSkip && !willDownload(currentSkip, { maxRows, tables: included })}<button
									class="secondary"
									onclick={() => (downloadPrompt = currentSkip)}>Download…</button
								>{/if}
						</div>{/if}
					{#if included[table]}<button
							class="secondary"
							onclick={() => {
								const next = { ...included };
								delete next[table];
								included = next;
								wakeSync();
							}}>Use automatic size rule</button
						>{/if}
					<header class="records-heading">
						{#if table || workspaceReady}<div>
								<p class="eyebrow">{demo ? 'Sample data' : 'Workspace'} / Table</p>
								<h1>{table || 'Welcome'}</h1>
								<p class="purpose">
									{String(current?.purpose ?? 'Browse your records and keep their rules in view.')}
								</p>
							</div>{:else}<div class="heading-placeholder">
								<Skeleton shape="lines" rows={3} label="Opening workspace" />
							</div>{/if}
						<button
							class="secondary"
							disabled={busy || writing || navigationLoading || !table || readOnly}
							onclick={() => {
								if (discard()) catalogEditing = true;
							}}>Catalog</button
						>
						<button
							onclick={newGridRecord}
							disabled={busy || navigationLoading || !table || readOnly || blocked || trash}
							><IconPlus size={17} />New</button
						>
					</header>
					{#if !table && workspaceReady}<div class="empty">
							Connect to your hub in the sidebar to bring your tables to this device.
						</div>{:else if !table}<Skeleton
							shape="grid"
							rows={8}
							columns={[280, 180, 180, 180]}
							announce={false}
						/>{/if}
					{#if table}
						<div class="view-toolbar">
							{#key table}
								<SavedViews
									list={savedViews}
									unavailable={viewsUnavailable}
									{busy}
									selected={chosenView?.id ?? null}
									modified={$viewAutosave.pending}
									onchoose={chooseView}
									onsave={saveNamedView}
									ondelete={deleteNamedView}
								>
									<div class="view-defaults" role="group" aria-label="Default view">
										<p>Opens by default: {preferredView?.view?.name ?? 'Catalog default'}</p>
										<button
											class="secondary"
											disabled={busy || !defaultPermission?.writable || !chosenView || viewModified}
											onclick={() => setDefaultView(chosenView?.id ?? null)}
											>Use current view by default</button
										>
										<button
											class="secondary"
											disabled={busy || !defaultPermission?.writable || !preferredView?.viewId}
											onclick={() => setDefaultView(null)}>Use catalog default</button
										>
										{#if preferredView?.unavailable}<p>{preferredView.unavailable}</p>{/if}
										<p>Related records: {relatedView?.view?.name ?? 'All live links'}</p>
										<button
											type="button"
											class="secondary"
											onclick={() => setDefaultView(chosenView?.id ?? null, true)}
											disabled={busy || !relatedPermission?.writable || !chosenView || viewModified}
											>Use current view for related records</button
										>
										<button
											type="button"
											class="secondary"
											onclick={() => setDefaultView(null, true)}
											disabled={busy || !relatedPermission?.writable || !relatedView?.viewId}
											>Use all live related records</button
										>
										{#if relatedView?.unavailable}<p>{relatedView.unavailable}</p>{/if}
									</div>
									<ViewControls
										properties={viewProperties}
										{actions}
										layout={actionLayout}
										{timeZone}
										{dayStartMinutes}
										{actionOptions}
										{actionReferences}
										onactionsearch={loadActionReferences}
										columns={[display ?? 'id', ...visibleColumns]}
										disabled={busy || navigationLoading || !chosenView}
										onchange={(patch) => {
											if (!leaveRecord()) return;
											if (patch.actions) actions = patch.actions;
											if (patch.layout) actionLayout = patch.layout;
											if (patch.timeZone !== undefined) timeZone = patch.timeZone;
											if (patch.dayStartMinutes !== undefined)
												dayStartMinutes = patch.dayStartMinutes;
											viewChanged();
										}}
									/>
								</SavedViews>
							{/key}
							<FilterBar
								{filters}
								groups={filterGroups}
								properties={viewProperties}
								disabled={busy || navigationLoading || !chosenView}
								options={optionValues}
								references={(p) =>
									(references[p.col] ?? []).map((row) => ({
										id: String(row.id),
										label: refTitle(p, row)
									}))}
								onsearch={(p, query) => {
									if (p.type === 'ref' || p.type === 'multi_ref') void loadReferences(p, query);
									else void loadOptions(p);
								}}
								onchange={(next) => {
									if (!leaveRecord()) return false;
									filters = next.filters;
									filterGroups = next.groups;
									viewChanged();
									return true;
								}}
								ontoggle={(open) => viewAutosave.hold(open)}
							>
								{#snippet leading()}
									{#if sorts.length}
										{@const first = sorts[0]}
										<button
											type="button"
											class="sort-chip"
											popovertarget="view-sort"
											disabled={busy || navigationLoading || !chosenView}
											onclick={(e) => (sortAnchor = e.currentTarget)}
											>{#if sorts.length > 1}<IconArrowsSort
													size={14}
													aria-hidden="true"
												/>{sorts.length}
												sorts{:else}{#if first.direction === 'asc'}<IconArrowUp
														size={14}
														aria-label="Ascending"
													/>{:else}<IconArrowDown
														size={14}
														aria-label="Descending"
													/>{/if}{viewProperties.find((p) => p.col === first.column)?.label ||
													first.column}{/if}</button
										>
									{/if}
									{#each flags as { flag } (flag.col)}
										{#if !flagOn(filters, flag.col)}
											<button
												type="button"
												class="sort-chip flag-chip"
												title={flag.description ?? undefined}
												disabled={busy || navigationLoading || !chosenView}
												onclick={() => {
													if (!leaveRecord()) return;
													filters = toggleFlag(filters, flag.col);
													viewChanged();
												}}><IconFlag size={14} aria-hidden="true" />{flag.label || flag.col}</button
											>
										{/if}
									{/each}
								{/snippet}
							</FilterBar>
							<SortMenu
								id="view-sort"
								{sorts}
								properties={viewProperties}
								bind:anchor={sortAnchor}
								disabled={busy || navigationLoading || !chosenView}
								onchange={(next) => {
									if (!leaveRecord()) return false;
									sorts = next;
									viewChanged();
									return true;
								}}
								ontoggle={(open) => viewAutosave.hold(open)}
							/>
							<PresentationControls
								value={presentation}
								{properties}
								disabled={busy || navigationLoading || !chosenView}
								onchange={(value) => {
									if (!leaveRecord()) return;
									presentation = value;
									loadBoardOptions();
									viewChanged();
								}}
							/>
							<form
								onsubmit={(e) => {
									e.preventDefault();
									find();
								}}
								class="search"
							>
								<IconSearch size={17} /><input
									aria-label="Search records"
									placeholder="Search records"
									bind:value={search}
									oninput={find}
								/>
							</form>
							<button
								class="secondary"
								onclick={() => {
									if (!closeRecord()) return;
									trash = !trash;
									offset = 0;
									loadRows().catch((e) => (error = message(e)));
								}}><IconTrash size={16} />{trash ? 'All records' : 'Trash'}</button
							>
							<ExportPanel
								snapshot={exportSnapshot}
								selectedIds={selectedRowIds.length ? selectedRowIds : undefined}
								disabled={busy ||
									navigationLoading ||
									exportRefreshes > 0 ||
									exportContext !== currentExportContext}
							/>
							<button
								class="secondary"
								disabled={navigationLoading || !selectedRowIds.length}
								onclick={() => copyIds(selectedRowIds)}>Copy row IDs</button
							>
							<BulkActions
								selectedIds={selectedRowIds}
								properties={properties.filter((p) => canEditCell(p))}
								disabled={busy ||
									navigationLoading ||
									dirty ||
									!!gridDraft ||
									readOnly ||
									blocked ||
									trash ||
									!exportSnapshot ||
									exportContext !== currentExportContext}
								onrun={changeSelectedRows}
								options={optionValues}
								references={(p) =>
									(references[p.col] ?? []).map((row) => ({
										id: String(row.id),
										label: refTitle(p, row)
									}))}
								onsearch={(p, query) => {
									if (p.type === 'ref' || p.type === 'multi_ref') void loadReferences(p, query);
									else void loadOptions(p);
								}}
							/>
						</div>
						{#if defaultViewNotice}<p role="status" class="notice">{defaultViewNotice}</p>{/if}
						<ColumnSettings
							properties={columnChoices}
							columns={visibleColumns}
							{widths}
							onChange={changeColumns}
							wrapAll={allWrapped}
							onWrapAll={chosenView
								? (on) =>
										changeWrap(on ? [...new Set([...wrap, ...gridColumns.map((p) => p.col)])] : [])
								: undefined}
						/>
						{#if blocked && writePermission?.reason?.rule !== 'not_synced'}<p
								role="status"
								aria-label="Editing availability"
								class="notice"
							>
								{writePermission?.reason?.message ?? 'Checking editing rules…'}
							</p>{/if}
						{#key database}
							{#if database}<RejectedEdits
									core={database}
									total={rejectedCount}
									snapshot={rejected}
									disabled={busy || writing || navigationLoading}
									onreview={reviewRejected}
								/>{/if}
						{/key}
						{#if presentation.kind !== 'table' && !rowsLoaded && !rows.length}<Skeleton
								shape="list"
								rows={6}
								label="Loading records"
							/>{:else if presentation.kind !== 'table'}
							<RecordPresentations
								{presentation}
								{rows}
								{properties}
								{display}
								{timeZone}
								{dayStartMinutes}
								options={optionValues[presentation.groupColumn ?? ''] ?? []}
								canMove={!busy &&
									!navigationLoading &&
									!unsaved &&
									!!properties.find((p) => p.col === presentation.groupColumn && canEditCell(p))}
								onmove={moveBoardRecord}
								resolveFile={resolveRetainedFile}
								onopen={(id) =>
									openRecord({ table, id }, () => !findVisible, true).catch((e) => {
										error = message(e);
										return false;
									})}
							/>
						{:else}
							{#key gridContext}
								<RecordGrid
									{rows}
									bind:selectedIds={selectedRowIds}
									{actions}
									{actionLayout}
									canRunAction={!!chosenView &&
										!viewModified &&
										!blocked &&
										!readOnly &&
										!trash &&
										!navigationLoading}
									onaction={runSavedAction}
									sortOf={(column) =>
										sorts.find((sort) => sort.column === column)?.direction ?? null}
									onsort={chosenView && !busy && !navigationLoading
										? (column, direction) => {
												if (!leaveRecord()) return;
												sorts = [{ column, direction }];
												viewChanged();
											}
										: undefined}
									properties={gridColumns}
									{widths}
									wrapped={wrap}
									onwrap={chosenView && !busy && !navigationLoading
										? (column, on) =>
												changeWrap(on ? [...wrap, column] : wrap.filter((c) => c !== column))
										: undefined}
									loading={!rowsLoaded}
									busy={busy || gridActionOpening !== null}
									canCreate={!navigationLoading && !readOnly && !blocked && !trash}
									canTrash={!navigationLoading && !readOnly && !blocked}
									{trash}
									bind:edit={gridDraft}
									format={(p, value) => cell(p, value)}
									canEdit={(p) => !navigationLoading && canEditCell(p)}
									onbegin={beginCell}
									oncommit={commitCell}
									resolveFile={resolveRetainedFile}
									{attachments}
									onopenlink={openSourceLink}
									onopen={(id) =>
										openRecord({ table, id }, () => !findVisible, true).catch((e) => {
											error = message(e);
											return false;
										})}
									onnew={newGridRecord}
									onduplicate={duplicateRecord}
									oncopy={copyIds}
									ontrash={trashGridRecord}
									options={optionValues}
									referenceOptions={(p) =>
										(references[p.col] ?? []).map((row) => ({
											id: String(row.id),
											label: refTitle(p, row)
										}))}
									onsearch={loadReferences}
								/>
							{/key}
						{/if}
						{#if gridActionOpening !== null}<p role="status">Opening record action…</p>{/if}
						{#if rows.length === 0 && rowsLoaded}<div class="empty">
								{trash
									? 'Nothing in the trash.'
									: search
										? 'No matching records.'
										: 'No records yet. Create one to get started.'}
							</div>{/if}
						<footer class="pagination">
							<span
								>{#if rowsLoaded || rows.length}{rows.length}
									{rows.length === 1 ? 'record' : 'records'} shown{/if}</span
							><button
								class="secondary"
								disabled={offset === 0}
								onclick={() => {
									offset = Math.max(0, offset - 50);
									loadRows();
								}}>Previous</button
							><button
								class="secondary"
								disabled={rows.length < 50}
								onclick={() => {
									offset += 50;
									loadRows();
								}}>Next</button
							>
						</footer>
					{/if}
				{/if}
			</main>
			{#if editing}
				{#if recordLayout !== 'side'}
					<button
						type="button"
						class="record-backdrop"
						tabindex="-1"
						aria-label="Dismiss record"
						onclick={closeRecord}
					></button>
				{/if}
				<aside class="record-panel" data-layout={recordLayout} aria-label="Record editor">
					<header>
						<div>
							<p class="eyebrow">{selected ? 'Edit record' : 'New record'}</p>
							<h2 bind:this={recordHeading} tabindex="-1">
								{selected ? title(selected) : 'Untitled'}
							</h2>
						</div>
						<div class="record-navigation">
							<select aria-label="Record layout" bind:value={recordLayout}>
								<option value="center">Center view</option>
								<option value="side">Side view</option>
								<option value="full">Full page</option>
							</select>
							<button
								class="secondary"
								disabled={navigationLoading || !selected}
								onclick={() => selected && copyIds([String(selected.id)])}>Copy row ID</button
							>
							<button
								class="icon-button secondary"
								aria-label="Copy link"
								title="Copy link"
								disabled={navigationLoading || !selected}
								onclick={copyLink}><IconLink size={18} /></button
							>
							<button class="icon-button secondary" aria-label="Close record" onclick={closeRecord}
								><IconX size={18} /></button
							>
						</div>
					</header>
					{#if undoPaused}<p class="hint" role="status" aria-label="Draft review">
							Your unsaved draft is kept. {selected?.deleted_at != null
								? 'Restore the record, then review and save your draft.'
								: 'Review it, then choose Save draft to store it.'} Autosave is paused.
						</p>{/if}
					<!-- Saving is silent on screen; assistive technology hears each save or refusal. -->
					<p
						class="sr-only"
						role="status"
						aria-label="Record save status"
						data-state={autosaving
							? 'saving'
							: unsaved
								? 'failed'
								: autosavePatch
									? 'pending'
									: 'saved'}
					>
						{announcement}
					</p>
					{#if draftProperties.length !== properties.length}
						<p class="hint">Columns changed. Reopen this record to edit newly added fields.</p>
					{/if}
					<form
						onsubmit={(e) => {
							e.preventDefault();
							commitNow = true;
						}}
						onfocusin={(e) => {
							const col =
								(e.target as Element).closest('[data-col]')?.getAttribute('data-col') ?? null;
							if (col !== focusedField) typedInFocus = false;
							focusedField = col;
						}}
						onfocusout={() => {
							// Leaving a field commits it at once.
							focusedField = null;
							if (autosavePatch) commitNow = true;
						}}
						inert={provisional}
						novalidate
					>
						{#snippet recordField(p: Property)}
							{@const refusal =
								blockedFields[p.col]?.value === draft[p.col] ? blockedFields[p.col].message : ''}
							<div class="field" data-col={p.col}>
								<label for={`field-${p.col}`}
									>{label(p)}{#if p.required}<span class="required" aria-hidden="true"
											>Required</span
										>{/if}</label
								>

								{#key editorVersion}
									<FieldEditor
										id={`field-${p.col}`}
										property={p}
										resolveFile={resolveRetainedFile}
										{attachments}
										onopenlink={openSourceLink}
										bind:value={draft[p.col]}
										invalid={refusal ? `field-${p.col}-error` : undefined}
										onchange={() => {
											lastEdited = p.type ?? undefined;
											commitNow = false;
											if (focusedField === p.col) typedInFocus = true;
											if (!selected) explicitCreation = new Set([...explicitCreation, p.col]);
										}}
										disabled={locked(p)}
										showReferenceSelections={false}
										options={optionValues[p.col]}
										referencesLoading={references[p.col] === undefined}
										references={(references[p.col] ?? []).map((row) => ({
											id: String(row.id),
											label: refTitle(p, row)
										}))}
										onsearch={(query) => loadReferences(p, query)}
										oncreate={creatable(p) ? (text) => createReference(p, text) : undefined}
									/>
								{/key}
								{#if refusal}<p class="field-error" id={`field-${p.col}-error`}>
										{refusal} Not saved; the rest of the record is.
									</p>{/if}
								{#if p.type === 'ref' || p.type === 'multi_ref'}
									<div
										class="relation-links"
										role="group"
										aria-label={`${label(p)} related records`}
									>
										{#each p.type === 'ref' ? [draft[p.col]].filter(Boolean) : list(draft[p.col]) as id}
											{@const related = (references[p.col] ?? []).find((row) => row.id === id)}
											{@const available =
												!!p.ref_table && catalog.tables.some((target) => target.id === p.ref_table)}
											<div class="relation">
												<button
													type="button"
													class="secondary relation-open"
													aria-label={`Open ${refTitle(p, related ?? { id })}`}
													disabled={busy || relationOpening === editorVersion || !available}
													onclick={(event) =>
														openRelatedRecord({ table: p.ref_table!, id }, event.currentTarget)}
												>
													<span>{refTitle(p, related ?? { id })}</span><IconArrowUpRight
														size={16}
														aria-hidden="true"
													/>
												</button>
												{#if p.type === 'multi_ref'}
													<button
														type="button"
														class="secondary relation-remove"
														disabled={locked(p)}
														aria-label={`Remove ${refTitle(p, related ?? { id })}`}
														onclick={() => {
															draft[p.col] = JSON.stringify(
																list(draft[p.col]).filter((value) => value !== id)
															);
															lastEdited = p.type ?? undefined;
															if (!selected)
																explicitCreation = new Set([...explicitCreation, p.col]);
														}}
													>
														<IconX size={16} aria-hidden="true" />
													</button>
												{/if}
											</div>
											{#if !available}<span class="hint"
													>Related table is not available on this device.</span
												>{/if}
										{/each}
									</div>
								{/if}
								{#if p.derived_by?.startsWith('http:') && !p.deprecated}
									<button
										type="button"
										class="secondary"
										aria-label={`Resolve ${label(p)}`}
										disabled={!selected ||
											selected.deleted_at != null ||
											!connectedHub ||
											busy ||
											writing ||
											navigationLoading ||
											readOnly ||
											blocked}
										onclick={() => resolveField(p)}>Resolve</button
									>
									{#if !connectedHub}<span class="hint">Connect to the hub to resolve.</span>{/if}
								{/if}
								<p class="field-note">
									{p.description || p.type}{p.derived_by
										? ' / Filled automatically'
										: ''}{p.immutable ? ' / Set once' : ''}{p.type === 'markdown'
										? ' / Markdown'
										: ''}
								</p>
							</div>
						{/snippet}
						<RecordFields properties={draftProperties} field={recordField} />
						{#if error}<p role="status" class="failure">{error}</p>{/if}
						<div class="editor-actions">
							{#if selected}{#key `${editorVersion}:${selected.id}:${connectedHub?.endpoint}:${connectedHub?.token}`}<PageCaptureViewer
										row={selected}
										resolveFile={resolveRetainedFile}
										disabled={busy || navigationLoading}
									/>{/key}{/if}
							{@render undoButton()}
							{#if selected && selected.deleted_at == null}<button
									type="button"
									class="secondary"
									disabled={busy || navigationLoading || readOnly || blocked}
									onclick={() => duplicateRecord(String(selected!.id))}>Duplicate record</button
								>{/if}
							{#if undoPaused}<button
									type="button"
									onclick={save}
									disabled={busy ||
										navigationLoading ||
										readOnly ||
										blocked ||
										selected?.deleted_at != null}><IconDeviceFloppy size={17} />Save draft</button
								>{/if}{#if selected}<button
									type="button"
									class="secondary"
									onclick={toggleTrash}
									disabled={busy || navigationLoading || readOnly || blocked}
									>{selected.deleted_at != null ? 'Restore record' : 'Move to trash'}</button
								>{/if}
						</div>
					</form>
					{#if selected && database}{#key `${editorVersion}:${selected.id}:${JSON.stringify([catalog, skipped])}`}<IncomingReferences
								core={database}
								revision={dataRevision}
								{table}
								rowId={String(selected.id)}
								disabled={busy || navigationLoading || relationOpening === editorVersion}
								onopen={openRelatedRecord}
							/><LinkedFrom
								core={database}
								revision={dataRevision}
								{table}
								rowId={String(selected.id)}
								disabled={busy || navigationLoading || relationOpening === editorVersion}
								onopen={openRelatedRecord}
							/>{/key}{/if}
					{#if rules.length}<div class="rules">
							<h3>Rules in force</h3>
							{#each rules as rule}<p>{String(rule.text ?? rule.id)}</p>{/each}
						</div>{/if}
				</aside>
			{/if}
		</div>
	</fieldset>
{/if}

<style>
	.workspace-controls {
		display: contents;
	}
	button,
	input {
		font: inherit;
	}
	button {
		display: inline-flex;
		gap: 7px;
		align-items: center;
		justify-content: center;
		min-height: 38px;
		border: 1px solid transparent;
		border-radius: 6px;
		background: var(--color-accent);
		color: var(--color-on-accent);
		padding: 8px 13px;
		cursor: pointer;
		font-size: 13px;
		font-weight: 600;
	}
	button:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.secondary {
		color: var(--color-ink);
		background: var(--color-paper);
		border-color: var(--color-rule);
	}
	.start {
		max-width: 720px;
		margin: 12vh auto;
		padding: 24px;
	}
	.start h1 {
		font-size: clamp(32px, 5vw, 48px);
		letter-spacing: -1.7px;
		line-height: 1.1;
		margin: 42px 0 18px;
	}
	.start p {
		color: var(--color-muted);
		line-height: 1.7;
	}
	/* A failed open keeps its alert color and stands apart from the hint above it. */
	.start .failure {
		margin-top: 16px;
		color: var(--color-violation);
	}
	.back,
	.wordmark {
		display: flex;
		align-items: center;
		gap: 9px;
		text-decoration: none;
		font-weight: 650;
	}
	.start-actions {
		display: flex;
		gap: 12px;
		flex-wrap: wrap;
		margin: 30px 0 20px;
	}
	.hint {
		font-size: 12px;
	}
	/* The sidebar slides: its column narrows while it keeps its own width, so the
	   records reflow smoothly and the sidebar's content never rewraps. */
	.data-shell {
		display: grid;
		grid-template-columns: 224px minmax(0, 1fr);
		min-height: 100svh;
		transition: grid-template-columns 200ms ease-out;
	}
	.tables {
		width: 224px;
		justify-self: end;
		min-width: 0;
		box-sizing: border-box;
		position: sticky;
		top: 0;
		height: 100svh;
		overflow-y: auto;
		background: var(--color-paper);
		border-right: 1px solid var(--color-rule);
		padding: 14px 10px;
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	.wordmark {
		font-size: 20px;
		padding: 0 8px;
	}
	.wordmark :global(svg) {
		color: var(--color-accent);
	}
	.workspace-label {
		font-size: 13px;
		padding: 0 8px;
		font-weight: 600;
	}
	.workspace-label span {
		display: block;
		font-size: 11px;
		color: var(--color-muted);
		font-weight: 400;
		margin-top: 5px;
	}
	.data-shell.collapsed {
		grid-template-columns: 0 minmax(0, 1fr);
	}
	/* Inert at once; invisible (and out of find-in-page) once it has slid out. */
	.data-shell.collapsed .tables {
		visibility: hidden;
		transition: visibility 0s 200ms;
	}
	@media (prefers-reduced-motion: reduce) {
		.data-shell,
		.data-shell.collapsed .tables {
			transition: none;
		}
	}
	.sidebar-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.sidebar-toggle {
		display: inline-flex;
		color: var(--color-muted);
	}
	.link-toolbar > .sidebar-toggle {
		margin-right: auto;
	}
	.sidebar-foot {
		margin-top: auto;
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	/* The one sync status stays in view while the sidebar scrolls. */
	.pill-dock {
		position: sticky;
		bottom: -24px;
		margin: 0 -16px -24px;
		padding: 10px 16px 14px;
		border-top: 1px solid var(--color-rule);
		background: var(--color-paper);
	}
	.connect {
		font-size: 12px;
	}
	.connect label {
		display: block;
		margin: 12px 0 4px;
	}
	.connect input {
		width: 100%;
	}
	.connect summary {
		cursor: pointer;
	}
	.hidden-prompts p {
		margin: 12px 0 4px;
	}
	.hidden-prompts ul {
		display: grid;
		gap: 4px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.hidden-prompts li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		min-width: 0;
	}
	.hidden-prompts span {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.hidden-prompts button {
		flex: none;
	}
	.leave {
		width: 100%;
	}
	.records {
		min-width: 0;
		padding: clamp(24px, 4vw, 60px);
		background: var(--color-paper);
	}
	.records-heading {
		display: flex;
		justify-content: space-between;
		gap: 20px;
		align-items: center;
		padding-bottom: 24px;
	}
	.eyebrow {
		color: var(--color-muted);
		font-size: 12px;
		margin: 0 0 10px;
	}
	/* Holds the heading's height so the grid does not jump when the catalog arrives. */
	.heading-placeholder {
		flex: 1;
		max-width: 420px;
		min-height: 88px;
	}
	h1 {
		font-size: 40px;
		font-weight: 720;
		letter-spacing: -1px;
		margin: 0 0 8px;
	}
	h2 {
		font-size: 22px;
		margin: 0;
		overflow-wrap: anywhere;
	}
	.purpose {
		font-size: 13px;
		color: var(--color-muted);
		margin: 0;
		max-width: 520px;
		line-height: 1.6;
	}
	.link-toolbar {
		display: flex;
		justify-content: flex-end;
		margin-bottom: 8px;
	}
	.relation-links {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 8px;
	}
	.relation {
		display: flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
	}
	.relation-open {
		min-width: 0;
		max-width: 100%;
		text-align: left;
	}
	.relation-open span {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.relation-open :global(svg) {
		flex: none;
	}
	.relation-remove {
		flex: none;
		min-width: 36px;
		min-height: 36px;
		padding: 6px;
	}
	.view-toolbar {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
		margin: 0 0 16px;
		min-width: 0;
	}
	.view-toolbar .search {
		flex: 1 1 180px;
	}
	.view-defaults {
		display: grid;
		gap: 6px;
		justify-items: start;
		padding-top: 12px;
		border-top: 1px solid var(--color-rule);
		font-size: 13px;
	}
	.view-defaults p {
		margin: 4px 0 0;
		color: var(--color-muted);
	}
	.view-defaults button {
		min-height: 36px;
	}
	.sort-chip {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 5px;
		min-height: 30px;
		padding: 0 10px;
		border: 1px solid color-mix(in srgb, var(--color-accent) 35%, var(--color-rule));
		border-radius: 999px;
		background: var(--color-accent-soft);
		color: var(--color-ink);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}
	.sort-chip:focus-visible {
		outline-offset: -2px;
	}
	.sort-chip :global(svg) {
		color: var(--color-accent);
	}
	/* A suggestion, not an applied filter. */
	.flag-chip {
		border-style: dashed;
		background: transparent;
	}
	.search {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: 1;
		min-width: 180px;
		background: var(--color-paper);
		border: 1px solid var(--color-rule);
		border-radius: 6px;
		padding-left: 10px;
		color: var(--color-muted);
	}
	.search input {
		border: 0;
		min-width: 0;
		width: 100%;
		background: none;
	}
	input {
		border: 1px solid var(--color-rule);
		border-radius: 6px;
		padding: 9px 10px;
		background: var(--color-paper);
		color: var(--color-ink);
		font-size: 13px;
		min-height: 38px;
	}
	.empty {
		padding: 60px 24px;
		text-align: center;
		color: var(--color-muted);
		font-size: 14px;
	}
	.pagination {
		display: flex;
		align-items: center;
		justify-content: end;
		gap: 8px;
		margin-top: 16px;
		font-size: 12px;
		color: var(--color-muted);
	}
	.pagination span {
		margin-right: auto;
	}
	.failure {
		padding: 13px 16px;
		background: color-mix(in srgb, var(--color-violation) 9%, var(--color-paper));
		color: var(--color-violation);
		font-size: 13px;
		border-radius: 6px;
		white-space: pre-line;
		overflow-wrap: anywhere;
	}
	.notice {
		font-size: 13px;
		padding: 12px;
		background: var(--color-accent-soft);
		border-radius: 6px;
		margin-bottom: 16px;
	}
	.record-panel {
		position: fixed;
		right: 0;
		top: 0;
		bottom: 0;
		width: min(470px, 100vw);
		overflow: auto;
		background: var(--color-paper);
		border-left: 1px solid var(--color-rule);
		box-shadow: -12px 0 40px #0000000c;
		padding: 28px;
		z-index: 5;
	}
	.record-backdrop {
		position: fixed;
		inset: 0;
		z-index: 4;
		background: rgb(0 0 0 / 30%);
		border: 0;
		border-radius: 0;
	}
	.record-backdrop:hover {
		background: rgb(0 0 0 / 30%);
	}
	.record-panel[data-layout='center'] {
		inset: 0;
		margin: auto;
		width: min(690px, calc(100vw - 32px));
		height: min(780px, calc(100dvh - 48px));
		border: 1px solid var(--color-rule);
		border-radius: 12px;
		box-shadow: 0 20px 65px rgb(0 0 0 / 30%);
	}
	.record-panel[data-layout='full'] {
		inset: 0;
		width: 100vw;
		border: 0;
	}
	.record-navigation {
		display: flex;
		align-items: start;
		gap: 6px;
		flex-shrink: 0;
	}
	.record-panel header {
		display: flex;
		justify-content: space-between;
		align-items: start;
		gap: 16px;
		margin-bottom: 32px;
	}
	.field {
		margin-bottom: 24px;
	}
	.field label {
		display: flex;
		justify-content: space-between;
		font-size: 13px;
		font-weight: 600;
		margin-bottom: 7px;
	}
	.required {
		font-size: 11px;
		color: var(--color-muted);
		font-weight: 400;
	}
	.field-error {
		font-size: 12px;
		color: var(--color-violation);
		margin: 7px 0 0;
		line-height: 1.5;
	}
	.field-note {
		font-size: 12px;
		color: var(--color-muted);
		margin: 7px 0 0;
		line-height: 1.5;
	}
	.editor-actions {
		display: flex;
		gap: 9px;
		flex-wrap: wrap;
		border-top: 1px solid var(--color-rule);
		padding-top: 20px;
	}
	.rules {
		border-top: 1px solid var(--color-rule);
		padding-top: 18px;
		margin-top: 24px;
		font-size: 13px;
		line-height: 1.6;
	}
	.rules h3 {
		font-size: 13px;
	}
	.icon-button {
		padding: 8px;
	}
	@media (max-width: 700px) {
		.data-shell {
			grid-template-columns: 1fr;
			grid-template-rows: auto 1fr;
		}
		.data-shell.collapsed {
			grid-template-columns: minmax(0, 1fr);
		}
		.data-shell.collapsed .tables {
			display: none;
		}
		.tables {
			width: auto;
			justify-self: stretch;
			position: static;
			height: auto;
			overflow: visible;
			padding: 16px;
			border-right: 0;
			border-bottom: 1px solid var(--color-rule);
			gap: 14px;
		}
		.workspace-label {
			display: none;
		}
		.records {
			padding: 22px 16px;
		}
		.records-heading {
			align-items: start;
		}
		.records-heading h1 {
			font-size: 28px;
		}
		.records-heading > button {
			white-space: nowrap;
		}
		.record-panel {
			padding: 22px 20px;
		}
		.pagination {
			flex-wrap: wrap;
		}
	}
</style>

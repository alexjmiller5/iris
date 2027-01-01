import {
	allowed,
	calendarPolicy,
	compileView,
	createHttpHub,
	displayName,
	validEditTimestamp,
	type CalendarPolicy,
	type Filter,
	type FilterGroup,
	type Property,
	type RejectionsPage,
	type RunRowActionArgs,
	type SavedViewDefinition,
	type SavedViewRecord,
	type SidebarPin,
	type Sort,
	type TableGrouping,
	type View,
	type ViewPresentation,
	type Row
} from 'iris-core/client';
import type { WorkspaceSnapshot } from './database-contract';
import { calendarContext, localTimeInstant } from './calendar-context';
import { fetchTotals, totalsKey, totalsRequest } from './chart-totals';
import type { ChartSettings } from './chart-view';
import type { WorkspaceDatabase } from './database';
import {
	readFile,
	resourceFields,
	resourceIds,
	resourceTables,
	resourceType,
	transferFile,
	type ResourceType
} from './workspace-resources';
import type { HubConnection } from './device-enrollment';
import { duplicateFields } from './record-grid';
import { mapGroupingColumns, readGroups, type GroupItem, type GroupState } from './grouped-rows';
import { hubQuery, windowLabel } from './window-merge';
import { referenceKey, referenceLabels } from './reference-labels';

type Column = {
	id: string;
	source?: string;
	label: string;
	type: string;
	width: number;
	description?: string;
	derived?: boolean;
	refTable?: string;
	maxItems?: number;
	/** The id order of this reference list is data the user can rearrange. */
	ordered?: boolean;
	/** Kept by Soma on every stored row; a view hides it until someone shows it. */
	system?: boolean;
	readOnly: boolean;
};
type Entry = { column: Column; property: Property | null };
type Table = { id: string; title: string; readOnly: boolean; sqlView: boolean; sources: string[] };
type ActionColumn = {
	id: string;
	actionId: string;
	label: string;
	type: 'button';
	width: number;
	index: number;
};
type LabeledFilter = Filter & { label: string; field?: string; deprecated?: true };
type LabeledSort = Sort & { label: string; field?: string };
type LabeledGroup = Omit<FilterGroup, 'filters' | 'groups'> & {
	filters: LabeledFilter[];
	groups?: LabeledGroup[];
};
const wholeViewRowLimit = 50_000;
const hubViewInterval = 10_000;
type SavedFilters = { filters: Filter[]; groups: FilterGroup[] };
type CutoutView = {
	id?: string;
	name: string;
	type: string;
	revision?: string;
	filterCalendar?: CalendarPolicy;
	savedFilters?: LabeledFilter[];
	savedSorts?: LabeledSort[];
	savedFilterGroups?: LabeledGroup[];
	actionColumns?: ActionColumn[];
	groupBy?: string;
	dateField?: string;
	endDateField?: string;
	/** A calendar entry shows the saved columns: linked titles beside its own, a select as its color. */
	entryFields?: string[];
	/** Built-in columns the saved definition asks for. */
	shownSystem?: string[];
	/** A chart view's settings, naming grid column ids. */
	chart?: ChartSettings;
	/** How a table groups its rows, naming grid column ids. */
	grouping?: TableGrouping;
	icon?: string;
	iconRecord?: string;
};
/** A saved chart's settings, with its columns named as the caller knows them. */
function chartSettings(
	{ presentation, timeZone, dayStartMinutes }: SavedViewDefinition,
	keyFor: (column?: string) => string | undefined
): ChartSettings {
	return {
		x: keyFor(presentation!.xColumn)!,
		bucket: presentation!.bucket,
		measure: presentation!.measure ?? 'count',
		value: keyFor(presentation!.valueColumn),
		series: keyFor(presentation!.seriesColumn),
		kind: presentation!.chartKind ?? 'bar',
		range: presentation!.range,
		start: presentation!.rangeStart,
		end: presentation!.rangeEnd,
		percent: presentation!.percent,
		running: presentation!.runningTotal,
		trailing: presentation!.trailingAverage,
		hideAmounts: presentation!.hideAmounts,
		hidden: presentation!.hiddenSeries,
		ends: keyFor(presentation!.endColumn),
		fromFirst: presentation!.runningFromFirst,
		topics: presentation!.markerTopics,
		timeZone,
		dayStart: dayStartMinutes
	};
}
/** The zone that decides which day a timed value groups under: the view's own, else the device's. */
const groupCalendar = (definition?: SavedViewDefinition | null) => ({
	timeZone: definition?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
	dayStartMinutes: definition?.dayStartMinutes ?? 0
});
/** Rows with the text in any column. Reference titles live in other tables and never match. */
const searchGroup = (columns: Entry[], value: string): FilterGroup => ({
	match: 'any',
	filters: columns
		.flatMap(({ property }) => (property && !property.deprecated ? [property.col] : []))
		.slice(0, 64)
		.map((column) => ({ column, op: 'contains', value }))
});
/** The linked rows that group headings and lists name, shaped as rows so their titles load too. */
function groupReferences(items: GroupItem[], grouping?: TableGrouping): Row[] {
	return items.flatMap((item) => {
		if (item.kind !== 'group') return [];
		const column = grouping?.levels[item.depth]?.column;
		return [
			...(column ? [{ [column]: item.group.key }] : []),
			...item.group.totals.flatMap((total) =>
				[total.value, ...(total.values ?? [])].map((value) => ({ [total.column]: value }))
			)
		];
	});
}
type Patch = Row & { id: string };
/** What a table's heading, tabs and columns need besides the catalog. */
type TableFacts = {
	views: SavedViewRecord[];
	writable: boolean;
	defaultViewId?: string | null;
	preferences?: Record<string, unknown> | null;
	icons: Map<string, ViewIcon>;
};
type ViewIcon = { name: string; id: string };
const preferenceTable = 'iris_preferences';
const preferenceFields = ['key', 'scope', 'value'];
function preferenceScope(table?: string) {
	return table ? 'table:' + table : 'workspace';
}
function preferenceValues(rows: Row[]): Record<string, unknown> {
	return Object.fromEntries(
		rows.flatMap(({ key, value }) => {
			if (typeof key !== 'string' || typeof value !== 'string') return [];
			try {
				return [[key, JSON.parse(value)]];
			} catch {
				return [];
			}
		})
	);
}
function viewIcons(rows: Row[]) {
	return new Map(
		rows.flatMap(({ id, view_id, icon }) =>
			typeof id === 'string' && typeof view_id === 'string' && typeof icon === 'string'
				? [[view_id, { name: icon.trim().replace(/^tabler:/, ''), id }] as const]
				: []
		)
	);
}
type NewProperty = { name: string; description: string; type: string; options?: string };
const creatableTypes = new Set([
	'text',
	'markdown',
	'number',
	'int',
	'bool',
	'date',
	'datetime',
	'date_or_datetime',
	'url',
	'email',
	'phone',
	'select',
	'multi_select',
	'document',
	'attachment'
]);
const systemEntries: Entry[] = [
	['created_at', 'Created', 'datetime', 'When this row was added.'],
	[
		'updated_at',
		'Last edited',
		'datetime',
		'When any value in this row last changed, bulk updates included.'
	],
	['id', 'ID', 'id', 'The permanent ID of this row.']
].map(([id, label, type, description]) => ({
	property: { col: id, type: type === 'id' ? 'text' : type },
	column: {
		id,
		source: id,
		label,
		type,
		width: id === 'id' ? 145 : 170,
		description,
		system: true,
		readOnly: true
	}
}));
/** Soma's own column, offered by the core only on tables that store it. */
const isAddedBy = (property: Property) => property.source_ref === 'added-by/v1';
const addedByEntry = (property: Property): Entry => ({
	property,
	column: {
		id: property.col,
		source: property.col,
		label: property.label ?? 'Added by',
		type: 'text',
		width: 170,
		description: property.description ?? undefined,
		system: true,
		readOnly: true
	}
});
const systemColumns = new Set(['id', 'created_at', 'updated_at', 'deleted_at', 'hub_at']);
function actionColumns(definition: SavedViewDefinition, columnCount: number): ActionColumn[] {
	const actions = definition.actions ?? [];
	const layout =
		definition.layout ??
		actions.map(({ id }) => ({ kind: 'action' as const, id, width: undefined }));
	let index = definition.layout ? 0 : columnCount;
	return layout.flatMap((item) => {
		if (item.kind === 'column') {
			index++;
			return [];
		}
		const action = actions.find(({ id }) => id === item.id);
		if (!action) return [];
		return [
			{
				id: 'action:' + action.id,
				actionId: action.id,
				label: action.label,
				type: 'button',
				width: item.width ?? 110,
				index: index++
			}
		];
	});
}

function titleOf(table: Row) {
	const label = table.label || table.title || table.name;
	if (label) return String(label);
	return String(table.id)
		.replaceAll('_', ' ')
		.replace(/^./, (initial) => initial.toUpperCase());
}

/** A day chosen for a timed column means that whole local day, not its text. */
function wholeDays(
	query: { filters?: Filter[]; groups?: FilterGroup[] },
	properties: (Property | null)[],
	policy: CalendarPolicy | null
) {
	const timed = new Set(properties.flatMap((p) => (p?.type === 'datetime' ? [p.col] : [])));
	const expand = (filter: Filter): Filter | FilterGroup => {
		const { column, op, value } = filter;
		if (!timed.has(column) || typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
			return filter;
		const minutes = policy?.dayStartMinutes ?? 0;
		const clock = [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, '0'));
		const instant = localTimeInstant(value + 'T' + clock.join(':'), policy?.timeZone);
		if (instant === null) return filter;
		const { start, end } = calendarContext(policy?.timeZone, new Date(instant), minutes);
		const from = { column, op: 'gte' as const, value: start };
		const until = { column, op: 'lt' as const, value: end };
		const before = { ...until, value: start };
		const after = { ...from, value: end };
		if (op === 'eq') return { match: 'all', filters: [from, until] };
		if (op === 'ne') return { match: 'any', filters: [before, after, { column, op: 'empty' }] };
		return (
			{ gt: after, gte: from, lt: before, lte: until }[op as 'gt' | 'gte' | 'lt' | 'lte'] ?? filter
		);
	};
	const split = (
		match: FilterGroup['match'],
		filters: Filter[] = [],
		groups: FilterGroup[] = [],
		depth = 0
	) => {
		const flat: Filter[] = [];
		const nested = groups.map((group): FilterGroup => {
			const { filters, groups } = split(group.match, group.filters, group.groups, depth + 1);
			return { match: group.match, filters, ...(groups.length ? { groups } : {}) };
		});
		for (const filter of filters) {
			const item = expand(filter);
			if ('column' in item) flat.push(item);
			else if (item.match === match) flat.push(...item.filters);
			// The core compiles three levels of groups; a deeper day keeps its text comparison.
			else if (depth === 3) flat.push(filter);
			else nested.push(item);
		}
		return { filters: flat, groups: nested };
	};
	return split('all', query.filters, query.groups);
}

function entries(
	properties: Property[],
	display: string | undefined,
	writable: boolean,
	stored: boolean
): Entry[] {
	const displayProperty = properties.find((property) => property.col === display) ?? null;
	const title: Entry = {
		column: {
			id: 'name',
			source: displayProperty?.col,
			derived: Boolean(displayProperty?.derived_by),
			label: displayProperty?.label || 'Name',
			type: 'text',
			width: 277,
			readOnly:
				!writable ||
				!displayProperty ||
				Boolean(displayProperty.immutable || displayProperty.derived_by)
		},
		property: displayProperty
	};
	return [
		title,
		...properties
			.filter(
				(property) =>
					property.col !== display &&
					!systemColumns.has(property.col) &&
					!isAddedBy(property) &&
					!property.deprecated
			)
			.map((property) => {
				const resource = resourceType(property);
				const type = resource ?? property.type ?? 'text';
				const refTable =
					!resource && (type === 'ref' || type === 'multi_ref') ? property.ref_table : undefined;
				return {
					property,
					column: {
						id: property.col === 'name' ? 'property:name' : property.col,
						source: property.col,
						derived: Boolean(property.derived_by),
						...(refTable ? { refTable } : {}),
						...(refTable && property.max_items ? { maxItems: property.max_items } : {}),
						...(property.type === 'multi_ref' && property.ordered ? { ordered: true } : {}),
						label: property.label || property.col,
						type,
						width: 145,
						description: property.description ?? undefined,
						readOnly: !writable || Boolean(property.immutable || property.derived_by)
					}
				};
			}),
		// A SQL view has no times of its own.
		...(stored ? [...properties.filter(isAddedBy).map(addedByEntry), ...systemEntries] : []).filter(
			({ column }) => column.id !== display
		)
	];
}

function shapeRow(row: Row, columns: Entry[]): Patch {
	const shaped: Patch = { id: String(row.id) };
	for (const { column, property } of columns)
		shaped[column.id] = property ? (row[property.col] ?? null) : displayName(row);
	return shaped;
}

export class CutoutWorkspace {
	private readonly columnsByTable = new Map<string, Entry[]>();
	private readonly revisions = new Map<string, Map<string, Row>>();
	private readonly referenceTitles: Record<string, string | null> = {};
	private catalog?: Promise<WorkspaceSnapshot['catalog']>;

	invalidateCatalog() {
		this.catalog = undefined;
	}

	/** Opening the database already read the catalog; the first table uses that copy. */
	useCatalog(catalog: WorkspaceSnapshot['catalog']) {
		this.knownCatalog = catalog;
		this.catalog = Promise.resolve(catalog);
	}

	private loadCatalog() {
		if (!this.catalog) {
			const pending = this.database
				.request('snapshot')
				.then(({ catalog }) => (this.knownCatalog = catalog));
			this.catalog = pending;
			// A late failure must not discard a newer catalog after a sync.
			void pending.catch(() => {
				if (this.catalog === pending) this.invalidateCatalog();
			});
		}
		return this.catalog;
	}

	// The last known shape of every table, so opening one can paint before it loads.
	private knownCatalog?: WorkspaceSnapshot['catalog'];
	private outlinedCatalog?: WorkspaceSnapshot['catalog'];
	private readonly facts = new Map<string, TableFacts>();
	private viewCreationError = '';
	private loads = 0;
	private lastTable = '';
	private writes: Promise<void> = Promise.resolve();
	// Recent-row windows: one hub merge per table query, then explicit "more from hub" pages.
	private readonly hubMerges = new Map<
		string,
		{ cursor: string | null; fetching?: Promise<void> }
	>();
	private hubUnreachable = false;
	private lastHubKey = '';

	private readonly hubViews = new Map<
		string,
		{ fetchedAt: number; failed: boolean; timer?: ReturnType<typeof setTimeout> }
	>();

	/** A SQL view over a table this device holds in part is computed by the hub. Loads that follow
	 * each other share one request, and a last one runs after them to catch their changes. */
	private refreshHubView(table: string) {
		this.refreshFromHub(table, table, async (hub) => {
			const { data } = await hub.post('/v1/views/snapshot', { views: [table] });
			await this.database.request('storeHubView', {
				table,
				rows: (data as Record<string, Row[]>)[table]
			});
		});
	}

	private refreshFromHub(
		table: string,
		key: string,
		read: (hub: ReturnType<typeof createHttpHub>) => Promise<void>
	) {
		const state = this.hubViews.get(key) ?? { fetchedAt: 0, failed: false };
		this.hubViews.set(key, state);
		if (state.timer) return;
		state.timer = setTimeout(
			async () => {
				state.timer = undefined;
				const connection = this.connection();
				if (!connection || this.lastTable !== table) return;
				state.fetchedAt = Date.now();
				try {
					const hub = createHttpHub(connection.endpoint, connection.token, (url, init) =>
						fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })
					);
					await read(hub);
					state.failed = false;
				} catch {
					state.failed = true;
				}
			},
			Math.max(0, state.fetchedAt + hubViewInterval - Date.now())
		);
	}

	private async mergeFromHub(table: string, key: string, query: ReturnType<typeof hubQuery>) {
		const connection = this.connection();
		const state = this.hubMerges.get(key) ?? { cursor: null };
		this.hubMerges.set(key, state);
		if (!connection || state.fetching) return;
		const previous = state.cursor;
		state.fetching = this.database
			.request('fetchWindowRows', {
				...connection,
				table,
				...query,
				limit: 200,
				...(previous ? { cursor: previous } : {})
			})
			.then((page) => {
				state.cursor = page.nextCursor;
				this.hubUnreachable = false;
			})
			.catch(() => {
				this.hubUnreachable = true;
				this.hubMerges.delete(key);
			})
			.finally(() => (state.fetching = undefined));
		await state.fetching;
	}

	/** The next hub page of the open windowed view; its rows land locally and the view refreshes. */
	async loadMoreFromHub() {
		const [table, query] = JSON.parse(this.lastHubKey || 'null') ?? [];
		if (table) await this.mergeFromHub(table, this.lastHubKey, query);
	}

	constructor(
		private readonly database: Pick<WorkspaceDatabase, 'request'>,
		private readonly connection: () => HubConnection | null = () => null
	) {}

	private listTables(catalog: WorkspaceSnapshot['catalog']) {
		const availableTables = catalog.tables.filter(
			(entry) => entry.id !== preferenceTable && !entry.deprecated
		);
		const tables: Table[] = availableTables.map((table) => ({
			id: String(table.id),
			title: titleOf(table),
			readOnly: Boolean(table.readOnly),
			sqlView: Boolean(table.sqlView),
			sources: Array.isArray(table.sources) ? table.sources.map(String) : []
		}));
		// The catalog comes in id order, which need not match the titles.
		tables.sort((a, b) => a.title.localeCompare(b.title));
		return { availableTables, tables };
	}

	private shapeTable(
		catalog: WorkspaceSnapshot['catalog'],
		table: WorkspaceSnapshot['catalog']['tables'][number],
		facts: TableFacts,
		viewName?: string
	) {
		const id = String(table.id);
		const display = typeof table.display === 'string' ? table.display : undefined;
		const properties = catalog.properties.filter((property) => property.tbl === id);
		const columns = entries(properties, display, facts.writable, !table.sqlView);
		const deprecated = new Set(
			properties.filter((property) => property.deprecated).map(({ col }) => col)
		);
		const usable = facts.views.filter((view) => view.view && view.definition && !view.unavailable);
		const order = facts.preferences?.['iris.workspace.view-order.' + id];
		const firstOrderedView = Array.isArray(order)
			? order.map((viewId) => usable.find((item) => item.id === viewId)).find(Boolean)
			: undefined;
		const defaultView = usable.find((item) => item.id === facts.defaultViewId);
		const view =
			usable.find((item) => item.id === viewName || item.name === viewName) ??
			defaultView ??
			firstOrderedView ??
			usable[0];
		const filterColumns = new Map(columns.map(({ property, column }) => [property?.col, column]));
		const labelFilter = (filter: Filter): LabeledFilter => ({
			...filter,
			label: filterColumns.get(filter.column)?.label ?? filter.column,
			field: filterColumns.get(filter.column)?.id,
			...(deprecated.has(filter.column) ? { deprecated: true } : {})
		});
		const labelGroup = ({ match, filters, groups }: FilterGroup): LabeledGroup => ({
			match,
			filters: filters.map(labelFilter),
			...(groups ? { groups: groups.map(labelGroup) } : {})
		});
		const views: CutoutView[] = usable.map((item) => {
			const presentation = item.definition?.presentation;
			const revision = item.updated_at;
			const definition = item.definition;
			const actionable =
				facts.writable &&
				definition &&
				typeof revision === 'string' &&
				validEditTimestamp(revision);
			const keyFor = (column?: string) =>
				column && columns.find((entry) => entry.property?.col === column)?.column.id;
			return {
				id: item.id,
				revision: revision ?? undefined,
				filterCalendar: definition
					? (calendarPolicy({
							...definition,
							filters: item.view?.filters,
							groups: item.view?.groups
						}) ?? undefined)
					: undefined,
				savedFilters: definition?.filters?.map(labelFilter),
				savedSorts: definition?.sort?.map((sort) => ({
					...sort,
					label: filterColumns.get(sort.column)?.label ?? sort.column,
					field: filterColumns.get(sort.column)?.id
				})),
				savedFilterGroups: definition?.groups?.map(labelGroup),
				actionColumns: actionable ? actionColumns(definition, columns.length) : [],
				name: item.name,
				icon: facts.icons.get(item.id)?.name,
				iconRecord: facts.icons.get(item.id)?.id,
				type: presentation?.kind ?? 'table',
				groupBy: keyFor(presentation?.groupColumn),
				shownSystem: definition?.columns?.filter((source) =>
					columns.some(({ column }) => column.system && column.source === source)
				),
				...(presentation?.grouping
					? {
							grouping: mapGroupingColumns(
								presentation.grouping,
								(column) => keyFor(column) ?? column
							)
						}
					: {}),
				dateField: keyFor(presentation?.dateColumn),
				endDateField: keyFor(presentation?.endDateColumn),
				...(presentation?.kind === 'calendar' && definition?.columns
					? {
							entryFields: definition.columns.flatMap((column) => keyFor(column) ?? [])
						}
					: {}),
				...(presentation?.kind === 'chart' && keyFor(presentation.xColumn)
					? {
							chart: chartSettings(definition!, keyFor)
						}
					: {})
			};
		});
		if (!views.length) views.push({ name: 'All Rows', type: 'table' });
		return { properties, columns, views, view, defaultView };
	}

	/** A table's title from the catalog already in memory. */
	tableTitle(tableId: string) {
		const table = this.knownCatalog?.tables.find((entry) => entry.id === tableId);
		return table && titleOf(table);
	}

	/** Everything already known about a table, without waiting for the database: all but its rows. */
	outline(tableId?: string, viewName?: string) {
		const catalog = this.knownCatalog;
		if (!catalog || !tableId) return null;
		const { availableTables, tables } = this.listTables(catalog);
		const table = availableTables.find((entry) => entry.id === tableId);
		if (!table) return null;
		const facts = this.facts.get(tableId) ?? {
			views: [],
			writable: !table.readOnly,
			icons: new Map<string, ViewIcon>()
		};
		const { columns, views, view, defaultView } = this.shapeTable(catalog, table, facts, viewName);
		if (!this.columnsByTable.has(tableId)) this.columnsByTable.set(tableId, columns);
		if (!this.revisions.has(tableId)) this.revisions.set(tableId, new Map());
		const active = tables.find((entry) => entry.id === tableId);
		if (active) active.readOnly ||= !facts.writable;
		return {
			outline: true,
			tables,
			table: tableId,
			title: titleOf(table),
			columns: columns.map(({ column }) => column),
			rows: [],
			options: {},
			views,
			activeView: view?.name ?? views[0].name,
			defaultView: defaultView?.id,
			hasViewIcons: catalog.tables.some((entry) => entry.id === 'view_icons'),
			preferences: facts.preferences,
			readOnly: !facts.writable,
			viewCreationError: this.viewCreationError,
			more: false,
			downloading: true
		};
	}

	/** Read the views and saved layouts of tables not opened yet, so their outlines are complete. */
	private async loadOutlines(catalog: WorkspaceSnapshot['catalog']) {
		this.outlinedCatalog = catalog;
		const optional = (view: View) =>
			catalog.tables.some((entry) => entry.id === view.table)
				? this.readPage(view, 0, 1000).catch((): Row[] => [])
				: [];
		try {
			const [{ views }, defaults, icons, preferences] = await Promise.all([
				this.database.request('listViews', {}),
				optional({ table: 'view_defaults' }),
				optional({ table: 'view_icons' }),
				optional({ table: preferenceTable })
			]);
			const iconsByView = viewIcons(icons);
			for (const table of catalog.tables) {
				const id = String(table.id);
				this.facts.set(id, {
					views: views.filter((view) => view.tbl === id),
					writable: this.facts.get(id)?.writable ?? !table.readOnly,
					defaultViewId: defaults.find((row) => row.tbl === id)?.view_id as string | undefined,
					preferences: preferenceValues(
						preferences.filter((row) => row.scope === preferenceScope(id))
					),
					icons: iconsByView
				});
			}
		} catch {
			// An outline without its views still names the table and its columns.
		}
	}

	async load(
		tableId?: string,
		viewName?: string,
		offset = 0,
		minimumRows = 0,
		retainedIds: string[] = [],
		groupState: (viewId?: string) => GroupState = () => ({ open: null })
	) {
		const catalog = await this.loadCatalog();
		const load = ++this.loads;
		const { availableTables, tables } = this.listTables(catalog);
		const wanted = tableId || this.lastTable;
		// Without a table to return to, start on the first pinned one.
		const pins = wanted
			? []
			: await this.database.request('listSidebarPins', {}).then(
					({ pins }) => pins,
					() => []
				);
		const table =
			availableTables.find((entry) => entry.id === wanted) ??
			pins
				.map((pin) => availableTables.find((entry) => entry.id === pin.tbl))
				.find((entry) => entry) ??
			availableTables.find((entry) => !entry.readOnly) ??
			availableTables[0];
		if (!table) {
			return {
				tables,
				table: '',
				title: 'Workspace',
				columns: [],
				rows: [],
				options: {},
				views: [],
				activeView: '',
				defaultView: undefined,
				readOnly: true,
				more: false
			};
		}
		const id = String(table.id);
		const hasPreferences =
			catalog.tables.some((entry) => entry.id === preferenceTable) &&
			preferenceFields.every((field) =>
				catalog.properties.some(
					(property) => property.tbl === preferenceTable && property.col === field
				)
			);
		const [permissions, viewList, storedDefault, preferences, viewPermissions, status, hubView] =
			await Promise.all([
				this.database.request('writeability', { table: id }),
				this.database.request('listViews', { table: id }),
				this.database.request('getViewDefault', { table: id }).catch(() => null),
				hasPreferences ? this.loadPreferences(id) : null,
				this.database.request('writeability', { table: 'views' }),
				this.database.request('status', { table: id }).catch(() => null),
				table.sqlView ? this.database.request('hubView', { table: id }).catch(() => null) : null
			]);
		const downloading = permissions.reason?.rule === 'coverage' && Boolean(this.connection());
		const hasViewIcons = catalog.tables.some((entry) => entry.id === 'view_icons');
		const viewIds = viewList.views.map((view) => view.id);
		const icons =
			hasViewIcons && viewIds.length
				? await this.loadViewIcons(viewIds).catch(() => new Map<string, ViewIcon>())
				: new Map<string, ViewIcon>();
		const facts: TableFacts = {
			views: viewList.views,
			writable: permissions.writable,
			defaultViewId: storedDefault?.viewId,
			preferences,
			icons
		};
		this.facts.set(id, facts);
		const { properties, columns, views, view, defaultView } = this.shapeTable(
			catalog,
			table,
			facts,
			viewName
		);
		const active = tables.find((entry) => entry.id === id);
		if (active) active.readOnly ||= !permissions.writable;
		const { query, calendar } = this.viewQuery(id, view, columns);
		const viewType = views.find((item) => item.id === view?.id)?.type ?? 'table';
		const charted = viewType === 'chart';
		// A chart of some of its rows is wrong, and a calendar of some shows busy days as empty.
		const whole = charted || viewType === 'calendar';
		const pageSize = whole
			? wholeViewRowLimit
			: Math.max(minimumRows, viewType === 'table' ? 500 : 200);
		const windowed = status?.windowedTables?.find((entry) => entry.table === id);
		const totals =
			charted && windowed && view?.definition?.presentation?.xColumn
				? await this.chartTotals(id, view, query, calendar, properties)
				: null;
		const hasMarkers = charted && catalog.tables.some((entry) => entry.id === 'chart_markers');
		const hasValues = charted && catalog.tables.some((entry) => entry.id === 'chart_values');
		const grouping = viewType === 'table' ? view?.definition?.presentation?.grouping : undefined;
		let groupError: string | undefined;
		const readGrouped = async () => {
			if (!grouping) return;
			const state = groupState(view?.id);
			const text = state.search?.trim();
			try {
				return await readGroups(
					this.database,
					{
						...query,
						calendar,
						table: id,
						// Typing in the table's search narrows the rows before they are grouped.
						...(text ? { groups: [...(query.groups ?? []), searchGroup(columns, text)] } : {})
					},
					grouping,
					state,
					groupCalendar(view?.definition)
				);
			} catch (error) {
				groupError = error instanceof Error ? error.message : String(error);
			}
		};
		const readRows = async () => {
			if (totals) return { rows: totals.rows };
			const groups = await readGrouped();
			if (groups) return { groups, rows: groups.rows };
			return {
				rows: whole
					? await this.database.request('rows', {
							view: { ...query, calendar, table: id, offset, limit: pageSize + 1 },
							maximum: pageSize + 1
						})
					: await this.readPage({ ...query, calendar, table: id }, offset, pageSize)
			};
		};
		const [dateRules, { rows, groups }, cellOptions, markers, markerTopics, chartValues] =
			await Promise.all([
				!offset &&
				catalog.tables.some((t) => t.id === 'catalog_date_defaults') &&
				properties.some((p) => p.type === 'date' || p.type === 'date_or_datetime')
					? this.database
							.request('rows', {
								view: {
									table: 'catalog_date_defaults',
									filters: [{ column: 'tbl', op: 'eq', value: id }],
									limit: 200
								}
							})
							.catch(() => [])
					: [],
				readRows(),
				this.columnOptions(id, columns),
				hasMarkers
					? this.readPage(
							{ table: 'chart_markers', sort: [{ column: 'starts_on', direction: 'asc' }] },
							0,
							1000
						)
					: [],
				hasMarkers
					? this.database.request('options', { table: 'chart_markers', column: 'topics' })
					: [],
				hasValues ? this.readPage({ table: 'chart_values' }, 0, 1000) : []
			]);
		// A table left behind while it loaded must not redirect the one now on screen.
		if (load === this.loads) this.lastTable = id;
		this.columnsByTable.set(id, columns);
		let hubWindow;
		if (totals) {
			if (totals.missing)
				hubWindow = { label: 'Waiting for the hub', more: false, unreachable: totals.failed };
		} else if (windowed) {
			const hub = hubQuery(query as Parameters<typeof hubQuery>[0]);
			const key = JSON.stringify([id, hub]);
			if (load === this.loads) this.lastHubKey = key;
			// Local rows show now; matching hub rows arrive through the change refresh.
			if (!offset && !this.hubMerges.has(key)) void this.mergeFromHub(id, key, hub);
			hubWindow = {
				label: windowLabel({ ...windowed, local: windowed.local ?? 0 }),
				more: Boolean(this.hubMerges.get(key)?.cursor),
				unreachable: this.hubUnreachable || !this.connection()
			};
		}
		if (hubView?.needed) {
			if (load === this.loads) this.refreshHubView(id);
			if (!hubView.stored && (!this.connection() || this.hubViews.get(id)?.failed))
				hubWindow = { label: 'Some rows missing', more: false, unreachable: true };
		}
		const page = groups ? rows : rows.slice(0, pageSize);
		// New rows can be waiting for server defaults before they match the saved query.
		const pageIds = new Set(page.map((row) => String(row.id)));
		const missing = retainedIds.filter((rowId) => !pageIds.has(rowId));
		const retained = missing.length
			? await this.readPage(
					{
						table: id,
						groups: [
							{ match: 'any', filters: missing.map((value) => ({ column: 'id', op: 'eq', value })) }
						]
					},
					0,
					missing.length
				)
			: [];
		const [labels] = await Promise.all([
			// Charts never show reference titles.
			this.resourceLabels(charted ? [] : [...page, ...retained], columns),
			this.loadReferenceTitles(
				charted ? [] : [...page, ...retained, ...groupReferences(groups?.items ?? [], grouping)],
				columns
			)
		]);
		const known = this.revisions.get(id);
		// Pages opened by search, a link or a kept tab stay on screen outside this page of rows.
		const canonical = new Map(known);
		const shapeCurrentRow = (row: Row) => {
			const rowId = String(row.id);
			const recent = known?.get(rowId);
			// A refresh can finish shaping a table after a local write has committed.
			const current =
				recent && String(recent.updated_at ?? '') > String(row.updated_at ?? '') ? recent : row;
			canonical.set(rowId, current);
			return this.shapeResources(current, columns, labels);
		};
		// A total stands for many rows: it has no record behind it to open or edit.
		const currentPage = totals
			? page.map((row, i): Patch => ({
					...this.shapeResources(row, columns, labels),
					id: 'total-' + i,
					_rows: row._rows,
					_values: row._values
				}))
			: page.map(shapeCurrentRow);
		const retainedRows = retained.map(shapeCurrentRow);
		this.revisions.set(id, canonical);
		this.viewCreationError =
			viewList.unavailable ??
			(viewPermissions.writable
				? ''
				: viewPermissions.reason?.message || 'Saved views are read-only.');
		if (this.outlinedCatalog !== catalog) void this.loadOutlines(catalog);
		return {
			tables,
			table: id,
			title: titleOf(table),
			columns: columns.map(({ column, property }) => ({
				...column,
				...(!column.readOnly &&
				property &&
				!property.deprecated &&
				!resourceType(property) &&
				!systemColumns.has(property.col)
					? {
							initial: property.default_value ?? null,
							required: Boolean(property.required),
							dateRule: dateRules.find((rule) => rule.col === property.col)
						}
					: {})
			})),
			rows: currentPage,
			retainedRows,
			options: cellOptions,
			views,
			activeView: view?.name ?? views[0].name,
			defaultView: defaultView?.id,
			hasViewIcons,
			...(hasValues ? { chartValues } : {}),
			...(hasMarkers ? { chartMarkers: { rows: markers, topics: markerTopics } } : {}),
			preferences,
			readOnly: !permissions.writable,
			viewCreationError: this.viewCreationError,
			more: rows.length > page.length,
			...(groups ? { groups: { items: groups.items, rowCount: groups.rowCount } } : {}),
			...(groupError ? { groupError } : {}),
			window: hubWindow,
			downloading
		};
	}

	/** What the hub added up for a chart of a table this device holds in part. */
	private async chartTotals(
		table: string,
		view: SavedViewRecord,
		query: object,
		calendar: unknown,
		properties: Property[]
	) {
		const chart = chartSettings(view.definition!, (column) => column);
		const request = totalsRequest(
			{ ...query, calendar, table },
			chart,
			new Map(properties.map((property) => [property.col, property]))
		);
		const key = totalsKey(request, chart);
		const rows = await this.database.request('hubTotals', { view: view.id, key });
		this.refreshFromHub(table, view.id + key, async (hub) => {
			const fetched = await fetchTotals((route, body) => hub.post(route, body), request, chart);
			await this.database.request('storeHubTotals', { view: view.id, key, rows: fetched });
		});
		return {
			rows: rows ?? [],
			missing: !rows,
			failed: !this.connection() || Boolean(this.hubViews.get(view.id + key)?.failed)
		};
	}

	/** A saved view's query as it runs now: whole local days, and the calendar relative dates need. */
	private viewQuery(table: string, view: SavedViewRecord | undefined, columns: Entry[]) {
		const { columns: _projection, ...saved } = view?.view ?? { table };
		const policy = view?.definition
			? calendarPolicy({ ...view.definition, filters: saved.filters, groups: saved.groups })
			: null;
		const query = {
			...saved,
			...wholeDays(
				saved,
				columns.map(({ property }) => property),
				policy
			)
		};
		const calendar = policy
			? calendarContext(policy.timeZone, undefined, policy.dayStartMinutes)
			: query.calendar;
		return { query, calendar };
	}

	private async columnOptions(table: string, columns: Entry[]) {
		const pairs = await Promise.all(
			columns
				.filter(({ property }) => property?.type === 'select' || property?.type === 'multi_select')
				.map(async ({ column, property }) => {
					if (!property) return [column.id, []] as const;
					const labels = property.options_sql
						? await this.database
								.request('options', { table, column: property.col })
								.catch(() => allowed(property))
						: allowed(property);
					return [
						column.id,
						labels.map((label): [string, string] => [
							label,
							property.options?.find((option) => option.v === label)?.color ?? 'gray'
						])
					] as const;
				})
		);
		return Object.fromEntries(pairs);
	}

	private async loadReferenceTitles(rows: Row[], columns: Entry[]) {
		const properties = columns.flatMap(({ column, property }) =>
			column.refTable && property ? [property] : []
		);
		if (!properties.length) return;
		const { tables } = await this.loadCatalog();
		Object.assign(
			this.referenceTitles,
			await referenceLabels(
				this.database,
				properties,
				rows,
				new Set(tables.map((table) => String(table.id)))
			)
		);
	}

	/** The target's current title. Null when it is in the trash or not on this device. */
	referenceTitle(table: string, id: string) {
		return this.referenceTitles[referenceKey(table, id)] ?? null;
	}

	/** A linked page with what it needs to be shown and edited outside its own table. */
	async loadReference(table: string, id: string) {
		const catalog = await this.loadCatalog();
		const target = catalog.tables.find((entry) => entry.id === table);
		if (!target) throw new Error('This table is unavailable on this device.');
		const { writable } = await this.database.request('writeability', { table });
		const columns = entries(
			catalog.properties.filter((property) => property.tbl === table),
			typeof target.display === 'string' ? target.display : undefined,
			writable,
			!target.sqlView
		);
		this.columnsByTable.set(table, columns);
		if (!this.revisions.has(table)) this.revisions.set(table, new Map());
		const [row, options] = await Promise.all([
			this.loadRecord(table, id),
			this.columnOptions(table, columns)
		]);
		return {
			table,
			title: titleOf(target),
			columns: columns.map(({ column }) => ({ ...column, choices: options[column.id] ?? [] })),
			readOnly: !writable,
			row
		};
	}

	/** Rows of link tables (catalog kind `link`) whose end points at this record: the
	 * other end and the link's own fields. A self-link appears once per direction. */
	async linkGroups(table: string, id: string) {
		const catalog = await this.loadCatalog();
		const live = new Set(catalog.tables.map((entry) => String(entry.id)));
		const groups = [];
		for (const link of catalog.tables) {
			if (link.kind !== 'link' || link.deprecated || typeof link.ends !== 'string') continue;
			let ends: unknown;
			try {
				ends = JSON.parse(link.ends);
			} catch {
				continue;
			}
			if (!Array.isArray(ends) || ends.length !== 2) continue;
			const props = catalog.properties.filter((p) => p.tbl === link.id && !p.deprecated);
			const extras = props
				.filter((p) => !ends.includes(p.col))
				.sort((a, b) => Number(a.sort ?? 1e9) - Number(b.sort ?? 1e9));
			for (const [here, there] of [ends, [...ends].reverse()]) {
				const near = props.find((p) => p.col === here);
				const far = props.find((p) => p.col === there);
				if (near?.ref_table !== table || !far?.ref_table) continue;
				// shortcut: first 100 links only; page them if an end ever holds more
				const rows = await this.database.request('rows', {
					view: {
						table: String(link.id),
						filters: [{ column: here, op: 'eq', value: id }],
						limit: 100
					}
				});
				const labels = await referenceLabels(this.database, [far], rows, live);
				groups.push({
					table: String(link.id),
					// a self-link names the side it lists
					title:
						near.ref_table === far.ref_table
							? `${titleOf(link)}: ${far.label?.trim() || far.col}`
							: titleOf(link),
					farTable: far.ref_table,
					rows: rows.map((row) => ({
						id: String(row.id),
						far: String(row[there] ?? ''),
						farTitle: labels[referenceKey(far.ref_table!, String(row[there] ?? ''))] ?? null,
						fields: extras.map((p) => ({
							label: p.label?.trim() || p.col,
							value: row[p.col] == null ? '' : String(row[p.col])
						}))
					}))
				});
			}
		}
		return groups;
	}

	private loadPreferences(table: string) {
		return this.queue(async () => {
			const rows = await this.readPage(
				{
					table: preferenceTable,
					columns: ['key', 'value'],
					groups: [
						{
							match: 'any',
							filters: [undefined, table].map((scope) => ({
								column: 'scope',
								op: 'eq',
								value: preferenceScope(scope)
							}))
						}
					]
				},
				0,
				1000
			);
			return preferenceValues(rows);
		});
	}

	savePreference(key: string, value: unknown, table?: string, importLegacy = false) {
		return this.queue(async () => {
			const permission = await this.database.request('writeability', { table: preferenceTable });
			if (!permission.writable)
				throw new Error(
					permission.reason?.message || 'Workspace preferences could not be saved to Soma.'
				);
			const view: View = {
				table: preferenceTable,
				filters: [{ column: 'key', op: 'eq', value: key }],
				limit: 1
			};
			const [active] = await this.database.request('rows', { view });
			const [deleted] = active
				? []
				: await this.database.request('rows', {
						view: { ...view, trash: true }
					});
			const before = active ?? deleted;
			const json = JSON.stringify(value);
			if ((importLegacy && before) || active?.value === json) return;
			const revision = before?.updated_at;
			if (before && (typeof revision !== 'string' || !validEditTimestamp(revision)))
				throw new Error('Refresh the workspace before saving this preference.');
			await this.database.request('write', {
				table: preferenceTable,
				patch: {
					...(before ? { id: before.id } : {}),
					key,
					scope: preferenceScope(table),
					value: json,
					...(deleted ? { deleted_at: null } : {})
				},
				...(typeof revision === 'string' ? { expectedUpdatedAt: revision } : {})
			});
		});
	}

	private async readPage(view: View, offset: number, size: number) {
		// The shared read operation caps each query at 200, including the lookahead row.
		const rows: Row[] = [];
		while (rows.length <= size) {
			const limit = Math.min(200, size + 1 - rows.length);
			const batch = await this.database.request('rows', {
				view: { ...view, offset: offset + rows.length, limit }
			});
			rows.push(...batch);
			if (batch.length < limit) break;
		}
		return rows;
	}

	private async loadViewIcons(ids: string[]) {
		const view: View = {
			table: 'view_icons',
			columns: ['id', 'view_id', 'icon'],
			groups: [
				{ match: 'any', filters: ids.map((id) => ({ column: 'view_id', op: 'eq', value: id })) }
			]
		};
		const rows = await this.readPage(view, 0, ids.length);
		return viewIcons(rows);
	}

	loadFavorites(legacy: string[]) {
		return this.queue(async () => {
			let state = await this.database.request('listSidebarPins', {});
			if (state.unavailable) return state;
			for (const table of legacy) {
				// A shared pin or tombstone supersedes the old device preference.
				if (state.pins.some((pin) => pin.tbl === table)) continue;
				try {
					state = await this.database.request('pinTable', { table, expectedUpdatedAt: null });
				} catch (error) {
					state = await this.database.request('listSidebarPins', {});
					if (!state.pins.some((pin) => pin.tbl === table)) throw error;
				}
			}
			return state;
		});
	}

	saveFavorite(table: string, favorite: boolean, previous?: SidebarPin) {
		return this.queue(() => {
			if (favorite)
				return this.database.request('pinTable', {
					table,
					expectedUpdatedAt: previous?.updated_at ?? null
				});
			if (!previous || previous.tbl !== table)
				throw new Error('Refresh the favorite before removing it.');
			return this.database.request('unpinTable', {
				id: previous.id,
				expectedUpdatedAt: previous.updated_at
			});
		});
	}

	previewViewFilters(table: string, filters: SavedFilters, policy?: CalendarPolicy) {
		const properties = (this.columnsByTable.get(table) ?? []).flatMap(({ property }) =>
			property ? [property] : []
		);
		return compileView(
			{
				table,
				...wholeDays(filters, properties, policy ?? null),
				calendar: calendarContext(policy?.timeZone, undefined, policy?.dayStartMinutes)
			},
			properties
		);
	}

	saveViewFilters(
		table: string,
		viewId: string | undefined,
		revision: string | undefined,
		draft: SavedFilters
	) {
		return this.saveViewQuery(table, viewId, revision, draft);
	}

	saveViewSorts(
		table: string,
		viewId: string | undefined,
		revision: string | undefined,
		sort: Sort[]
	) {
		return this.saveViewQuery(table, viewId, revision, { sort });
	}

	/** Group a table view, or stop with null. Every level runs first, so a mistake saves nothing. */
	async saveViewGrouping(
		table: string,
		viewId: string | undefined,
		revision: string | undefined,
		grouping: TableGrouping | null
	) {
		const columns = this.columnsByTable.get(table) ?? [];
		const named =
			grouping &&
			mapGroupingColumns(
				grouping,
				(field) => columns.find(({ column }) => column.id === field)?.property?.col ?? field
			);
		if (named) {
			const { views } = await this.database.request('listViews', { table });
			const view = views.find(({ id }) => id === viewId);
			const { query, calendar } = this.viewQuery(table, view, columns);
			for (let depth = 0; depth < named.levels.length; depth++)
				await this.database.request('groupedRows', {
					view: { ...query, calendar, table, limit: 1 },
					grouping: named,
					path: Array(depth).fill(null),
					...groupCalendar(view?.definition)
				});
		}
		return this.saveViewQuery(table, viewId, revision, {
			presentation: { kind: 'table', ...(named ? { grouping: named } : {}) }
		});
	}

	/** Save every setting of a chart view; settings that no longer apply are dropped. */
	saveViewChart(table: string, viewId: string, revision: string, chart: ChartSettings) {
		const propertyOf = (field?: string) =>
			this.columnsByTable.get(table)?.find(({ column }) => column.id === field)?.property;
		const x = propertyOf(chart.x);
		if (!x) throw new Error('Choose a column for the horizontal axis.');
		const dated = ['date', 'datetime', 'date_or_datetime'].includes(x.type ?? '');
		const timeline = chart.kind === 'timeline';
		const measure = timeline
			? 'count'
			: dated
				? chart.measure
				: chart.measure === 'closing'
					? 'sum'
					: chart.measure === 'open'
						? 'count'
						: chart.measure;
		const counting = measure === 'count' || measure === 'open';
		const value = counting ? undefined : propertyOf(chart.value)?.col;
		if (!counting && !value) throw new Error('Choose a number column to chart.');
		const ends = timeline || measure === 'open' ? propertyOf(chart.ends)?.col : undefined;
		if ((timeline || measure === 'open') && !ends)
			throw new Error('Choose the column that ends each row.');
		const series = propertyOf(chart.series)?.col;
		const adds = !timeline && (measure === 'count' || measure === 'sum');
		const presentation: ViewPresentation = {
			kind: 'chart',
			xColumn: x.col,
			measure,
			chartKind: chart.kind,
			...(value ? { valueColumn: value } : {}),
			...(series ? { seriesColumn: series } : {}),
			...(series && chart.hidden?.length ? { hiddenSeries: chart.hidden } : {}),
			...(chart.percent && !timeline ? { percent: true } : {}),
			...(chart.hideAmounts ? { hideAmounts: true } : {}),
			...(dated
				? {
						bucket: chart.bucket ?? 'month',
						...(chart.range
							? { range: chart.range }
							: chart.start && chart.end
								? { rangeStart: chart.start, rangeEnd: chart.end }
								: {}),
						...(ends ? { endColumn: ends } : {}),
						...(chart.running && adds
							? { runningTotal: true, ...(chart.fromFirst ? { runningFromFirst: true } : {}) }
							: {}),
						// A level is a running total unless it is switched off.
						...(chart.running === false &&
						!timeline &&
						(measure === 'closing' || measure === 'open')
							? { runningTotal: false }
							: {}),
						...(chart.topics?.length ? { markerTopics: chart.topics } : {}),
						...(chart.trailing && !timeline ? { trailingAverage: true } : {})
					}
				: {})
		};
		return this.saveViewQuery(table, viewId, revision, {
			presentation,
			timeZone: chart.timeZone,
			dayStartMinutes: chart.dayStart
		});
	}

	private saveViewQuery(
		table: string,
		viewId: string | undefined,
		revision: string | undefined,
		changes: Pick<
			SavedViewDefinition,
			'filters' | 'groups' | 'sort' | 'presentation' | 'timeZone' | 'dayStartMinutes'
		>
	) {
		return this.queue(async () => {
			const { views } = await this.database.request('listViews', { table });
			const current = views.find(({ id }) => id === viewId);
			if (viewId && (!current?.definition || !revision))
				throw new Error('Refresh the view before editing its query.');
			if (!viewId && views.length) throw new Error('Open a saved view before editing its query.');
			const definition: SavedViewDefinition = {
				...current?.definition,
				version: 2,
				...changes
			};
			const saved = await this.database.request('saveView', {
				table,
				name: current?.name ?? 'All Rows',
				definition,
				...(current ? { id: current.id, expectedUpdatedAt: revision } : {})
			});
			return { id: saved.id, revision: saved.updated_at };
		});
	}

	renameView(table: string, id: string, revision: string, input: string) {
		const name = input.trim();
		if (!name || name.length > 100) throw new Error('Enter a view name up to 100 characters.');
		return this.queue(async () => {
			const { views } = await this.database.request('listViews', { table });
			const view = views.find((entry) => entry.id === id);
			if (!view?.definition) throw new Error('Refresh the view before renaming it.');
			if (view.name === name) return view.id;
			const saved = await this.database.request('saveView', {
				id,
				table,
				name,
				definition: view.definition,
				expectedUpdatedAt: revision
			});
			return saved.id;
		});
	}

	setDefaultView(table: string, id: string) {
		return this.queue(async () => {
			const { updated_at } = await this.database.request('getViewDefault', { table });
			await this.database.request('setViewDefault', {
				table,
				viewId: id,
				expectedUpdatedAt: updated_at
			});
		});
	}

	deleteView(id: string, revision: string) {
		return this.queue(() =>
			this.database.request('deleteView', { id, expectedUpdatedAt: revision })
		);
	}

	async createView(
		table: string,
		input: {
			name: string;
			kind: ViewPresentation['kind'];
			field?: string;
			endField?: string;
			chart?: Pick<ViewPresentation, 'measure' | 'bucket' | 'chartKind'> & {
				valueField?: string;
				seriesField?: string;
			};
		}
	) {
		const name = input.name.trim();
		if (!name || name.length > 100) throw new Error('Enter a view name up to 100 characters.');
		const presentation: ViewPresentation = { kind: input.kind };
		if (input.kind === 'board' || input.kind === 'calendar' || input.kind === 'chart') {
			const propertyOf = (field?: string) =>
				this.columnsByTable.get(table)?.find(({ column }) => column.id === field)?.property;
			const property = propertyOf(input.field);
			if (!property) throw new Error('Choose a column for this view.');
			if (input.kind === 'board') presentation.groupColumn = property.col;
			else if (input.kind === 'chart') {
				const dated = ['date', 'datetime', 'date_or_datetime'].includes(property.type ?? '');
				const measure = input.chart?.measure ?? 'count';
				const value = measure === 'count' ? undefined : propertyOf(input.chart?.valueField)?.col;
				if (measure !== 'count' && !value) throw new Error('Choose a number column to chart.');
				const series = propertyOf(input.chart?.seriesField || undefined)?.col;
				Object.assign(presentation, {
					xColumn: property.col,
					measure,
					chartKind: input.chart?.chartKind ?? 'bar',
					...(dated ? { bucket: input.chart?.bucket ?? 'month' } : {}),
					...(value ? { valueColumn: value } : {}),
					...(series ? { seriesColumn: series } : {})
				});
			} else {
				presentation.dateColumn = property.col;
				if (input.endField) {
					const end = this.columnsByTable
						.get(table)
						?.find(({ column }) => column.id === input.endField)?.property;
					if (!end || end.col === property.col || end.type !== property.type)
						throw new Error('Choose a different end date column of the same type.');
					presentation.endDateColumn = end.col;
				}
			}
		}
		const saved = await this.database.request('saveView', {
			table,
			name,
			definition: { version: 2, presentation }
		});
		return saved.id;
	}

	async addProperty(table: string, input: NewProperty) {
		const name = input.name.trim();
		if (!name || name.length > 100) throw new Error('Enter a column name up to 100 characters.');
		const description = input.description.trim();
		if (!description) throw new Error('Enter a description for this column.');
		if (!creatableTypes.has(input.type)) throw new Error('Choose a supported column type.');
		const { catalog } = await this.database.request('snapshot');
		const target = catalog.tables.find((item) => item.id === table);
		if (!target || target.readOnly) throw new Error('This table is read-only.');
		const properties = catalog.properties.filter((property) => property.tbl === table);
		const typedResource = Object.hasOwn(resourceTables, input.type)
			? (input.type as ResourceType)
			: undefined;
		const refTable = typedResource && resourceTables[typedResource];
		if (
			typedResource &&
			(!catalog.tables.some((item) => item.id === refTable) ||
				!Object.entries(resourceFields[typedResource]).every(([col, type]) =>
					catalog.properties.some(
						(property) =>
							property.tbl === refTable && property.col === col && property.type === type
					)
				))
		)
			throw new Error('Set up the matching Soma resource table before adding this column.');
		const type = typedResource ? 'multi_ref' : input.type;
		const existing = properties.find(
			(property) =>
				!property.deprecated &&
				(property.label || property.col).toLocaleLowerCase() === name.toLocaleLowerCase()
		);
		if (existing) {
			if (
				existing.type === type &&
				(!refTable || existing.ref_table === refTable) &&
				(await this.retryPropertyDescription(table, existing, description))
			)
				return existing.col;
			throw new Error('A column with this name already exists.');
		}
		const slug = name
			.normalize('NFKD')
			.replace(/\p{Mark}/gu, '')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '_')
			.slice(0, 40)
			.replace(/^_+|_+$/g, '');
		// The physical ID must be stable and independent of both its label and
		// any uncatalogued column that may already use the same human name.
		const column =
			'p_' +
			(slug || 'column') +
			'_' +
			crypto.randomUUID().replaceAll('-', '').slice(0, 12) +
			(typedResource ? '_ids' : '');
		// Columns without a saved place are shown last, newest at the end: a new one joins them there.
		const sort = properties.some((property) => property.sort == null)
			? null
			: properties.reduce((last, property) => Math.max(last, property.sort ?? 0), 0) + 1;
		const choiceType = input.type === 'select' || input.type === 'multi_select';
		const choices = [
			...new Set(
				(input.options ?? '')
					.split(/\r?\n/)
					.map((value) => value.trim())
					.filter(Boolean)
			)
		];
		if (choiceType && !choices.length) throw new Error('Enter at least one option.');
		await this.database.request('saveCatalogProperty', {
			table,
			column,
			expectedUpdatedAt: null,
			addColumn: true,
			fields: {
				label: name,
				description,
				type,
				...(refTable ? { ref_table: refTable } : {}),
				sort,
				...(choiceType ? { options: choices.map((v, index) => ({ v, sort: index })) } : {})
			}
		});
		return column;
	}

	async saveColumnDescription(table: string, column: string, value: string) {
		const { catalog } = await this.database.request('snapshot');
		const target = catalog.tables.find((item) => item.id === table);
		if (!target || target.readOnly) throw new Error('This table is read-only.');
		const property = catalog.properties.find((item) => item.tbl === table && item.col === column);
		if (!property || typeof property.updated_at !== 'string')
			throw new Error('This column is not in the catalog.');
		await this.savePropertyDescription(table, column, property.updated_at, value.trim());
		this.invalidateCatalog();
	}

	async columnDescriptionRepair(id: string) {
		const { catalog } = await this.database.request('snapshot');
		const property = catalog.properties.find((candidate) => candidate.id === id);
		if (!property?.tbl) return null;
		const revision = await this.rejectedPropertyRevision(property);
		return revision ? { table: property.tbl, column: property.col, revision } : null;
	}

	async repairColumnDescription(id: string, revision: string, value: string) {
		const description = value.trim();
		if (!description) throw new Error('Enter a description for this column.');
		const target = await this.columnDescriptionRepair(id);
		if (!target || target.revision !== revision)
			throw new Error('This rejected edit changed. Reopen it before retrying.');
		await this.savePropertyDescription(target.table, target.column, revision, description);
		return target.table;
	}

	private async retryPropertyDescription(table: string, property: Property, description: string) {
		const revision = await this.rejectedPropertyRevision(property);
		if (!revision) return false;
		await this.savePropertyDescription(table, property.col, revision, description);
		return true;
	}

	private savePropertyDescription(
		table: string,
		column: string,
		revision: string,
		description: string
	) {
		return this.database.request('saveCatalogProperty', {
			table,
			column,
			expectedUpdatedAt: revision,
			fields: { description }
		});
	}

	private async rejectedPropertyRevision(property: Property) {
		const revision = property.updated_at;
		if (
			property.description?.trim() ||
			!property.id ||
			typeof revision !== 'string' ||
			!/^p_[a-z0-9]+(?:_[a-z0-9]+)*_[a-f0-9]{12}(?:_ids)?$/.test(property.col) ||
			(property.type === 'multi_ref' && !property.col.endsWith('_ids'))
		)
			return null;

		let offset: number | null = 0;
		while (offset !== null) {
			const page: RejectionsPage = await this.database.request('rejections', { offset });
			if (
				page.rejections.some(
					(edit) =>
						edit.table === 'catalog_columns' &&
						edit.rowID === property.id &&
						edit.submitted.updated_at === revision
				)
			)
				return revision;
			offset = page.nextOffset;
		}
		return null;
	}

	async referenceOptions(table: string, column: string, query: string) {
		const property = this.columnsByTable
			.get(table)
			?.find((entry) => entry.column.id === column)?.property;
		if (!property?.ref_table) return [];
		const { catalog } = await this.database.request('snapshot');
		const target = catalog.tables.find((entry) => entry.id === property.ref_table);
		if (!target) return [];
		const display = typeof target.display === 'string' ? target.display : 'id';
		const text = query.trim();
		const rows = await this.database.request('rows', {
			view: {
				table: property.ref_table,
				columns: [...new Set(['id', display])],
				filters: text ? [{ column: display, op: 'contains', value: text }] : [],
				limit: 40
			}
		});
		return rows.map((row) => {
			const option = { id: String(row.id), label: String(row[display] || row.id) };
			this.referenceTitles[referenceKey(String(target.id), option.id)] = option.label;
			return option;
		});
	}

	async loadRecord(
		table: string,
		id: string,
		fetched = false
	): Promise<ReturnType<CutoutWorkspace['shapeResources']>> {
		const columns = this.columnsByTable.get(table);
		if (!columns) throw new Error('Open this table first.');
		const [row] = await this.database.request('rows', {
			view: { table, filters: [{ column: 'id', op: 'eq', value: id }], limit: 1 }
		});
		if (!row) {
			if (fetched) throw new Error('This record is unavailable.');
			return this.loadHubRecord(table, id);
		}
		void this.database.request('pinWindowRow', { table, id }).catch(() => {});
		this.revisions.get(table)?.set(id, row);
		const [labels] = await Promise.all([
			this.resourceLabels([row], columns),
			this.loadReferenceTitles([row], columns)
		]);
		return this.shapeResources(row, columns, labels);
	}

	/** A deep link into a windowed table: fetch the one row from the hub, or say it is not here yet. */
	private async loadHubRecord(
		table: string,
		id: string
	): Promise<ReturnType<CutoutWorkspace['shapeResources']>> {
		const status = await this.database.request('status').catch(() => null);
		if (!status?.windowedTables?.some((entry) => entry.table === table))
			throw new Error('This record is unavailable.');
		const connection = this.connection();
		const found = connection
			? await this.database.request('fetchWindowRow', { ...connection, table, id }).then(
					(r) => r.found,
					() => null
				)
			: null;
		if (found === null) throw new Error('Not on this device yet. Reconnect to the hub to open it.');
		if (!found) throw new Error('This record is unavailable.');
		await this.database.request('pinWindowRow', { table, id });
		return this.loadRecord(table, id, true);
	}

	private async resourceLabels(rows: Row[], columns: Entry[]) {
		const ids = new Map<string, { table: string; id: string }>();
		for (const { property } of columns) {
			const kind = resourceType(property);
			if (!kind || !property) continue;
			const table = resourceTables[kind];
			for (const row of rows) {
				for (const id of resourceIds(row[property.col])) ids.set(table + '/' + id, { table, id });
			}
		}
		const targets = [...ids.values()];
		const labels = new Map<string, string>();
		for (let offset = 0; offset < targets.length; offset += 200) {
			const found = await this.database.request('mentionLabels', {
				targets: targets.slice(offset, offset + 200)
			});
			for (const item of found)
				if (!item.trashed && item.label) labels.set(item.table + '/' + item.id, item.label);
		}
		return labels;
	}

	private shapeResources(row: Row, columns: Entry[], labels: Map<string, string>) {
		const shaped = shapeRow(row, columns);
		for (const { column, property } of columns) {
			const kind = resourceType(property);
			if (!kind || !property) continue;
			shaped[column.id] = JSON.stringify(
				resourceIds(row[property.col]).map((id) => ({
					id,
					title: labels.get(resourceTables[kind] + '/' + id) ?? 'Unavailable'
				}))
			);
		}
		return shaped;
	}

	private resourceMember(table: string, row: string, column: string) {
		const entry = this.columnsByTable
			.get(table)
			?.find((candidate) => candidate.column.id === column);
		const kind = resourceType(entry?.property);
		const current = this.revisions.get(table)?.get(row);
		if (!current || !entry?.property || !kind)
			throw new Error('Refresh this record before opening the column.');
		const field = entry.property.col;
		return { kind, field, ids: resourceIds(current[field]), readOnly: entry.column.readOnly };
	}

	async getResource(table: string, row: string, column: string, id: string) {
		const member = this.resourceMember(table, row, column);
		if (!member.ids.includes(id)) throw new Error('This item is no longer linked.');
		const target = resourceTables[member.kind];
		const record = await this.readResource(target, id);
		if (!record) throw new Error('This item is unavailable.');
		return record;
	}

	private async readResource(table: string, id: string) {
		const [record] = await this.database.request('rows', {
			view: { table, filters: [{ column: 'id', op: 'eq', value: id }], limit: 1 }
		});
		return record;
	}

	private async createResource(table: string, retryField: string, retryKey: string, patch: Row) {
		const [prior] = await this.database.request('rows', {
			view: { table, filters: [{ column: retryField, op: 'eq', value: retryKey }], limit: 1 }
		});
		if (prior && Object.entries(patch).some(([field, value]) => prior[field] !== value))
			throw new Error(
				'This draft already exists with different content. Close and reopen the editor.'
			);
		const record =
			prior ??
			(await this.database.request('write', {
				table,
				patch: { ...patch, [retryField]: retryKey }
			}));
		return String(record.id);
	}

	private async setMembership(
		table: string,
		row: string,
		column: string,
		id: string,
		link: boolean
	) {
		const member = this.resourceMember(table, row, column);
		if (member.readOnly) throw new Error('This column is read-only.');
		const ids = link
			? [...new Set([...member.ids, id])]
			: member.ids.filter((value) => value !== id);
		if (ids.length !== member.ids.length)
			await this.persist(table, row, { id: row, [member.field]: ids });
	}

	saveDocument(
		table: string,
		row: string,
		column: string,
		title: string,
		body: string,
		existing?: { id: string; revision: string },
		draft = crypto.randomUUID().replaceAll('-', '')
	) {
		return this.queue(async () => {
			const member = this.resourceMember(table, row, column);
			if (member.kind !== 'document' || member.readOnly)
				throw new Error('This column is read-only.');
			if (!title.trim() || title.length > 250)
				throw new Error('Enter a document title up to 250 characters.');
			if (existing && (!member.ids.includes(existing.id) || !validEditTimestamp(existing.revision)))
				throw new Error('Reopen this document before editing.');
			const target = resourceTables.document;
			const patch = { title: title.trim(), body };
			if (existing) {
				const saved = await this.database.request('write', {
					table: target,
					patch: { ...patch, id: existing.id },
					expectedUpdatedAt: existing.revision
				});
				return { id: String(saved.id), revision: String(saved.updated_at) };
			}
			const draftKey = JSON.stringify([table, row, member.field, draft]);
			const id = await this.createResource(target, 'draft_key', draftKey, patch);
			await this.setMembership(table, row, column, id, true);
			return { id };
		});
	}

	/** Rewrites an ordered Note Files or Files list in a new order; membership stays as it is. */
	reorderResources(table: string, row: string, column: string, ids: string[]) {
		return this.queue(async () => {
			const member = this.resourceMember(table, row, column);
			if (member.readOnly) throw new Error('This column is read-only.');
			if (
				new Set(ids).size !== member.ids.length ||
				ids.length !== member.ids.length ||
				ids.some((id) => !member.ids.includes(id))
			)
				throw new Error('This list changed. Try again.');
			await this.persist(table, row, { id: row, [member.field]: ids });
		});
	}

	resourceMembership(table: string, row: string, column: string, id: string, link: boolean) {
		return this.queue(() => {
			if (this.resourceMember(table, row, column).kind === 'document')
				throw new Error('Manage notes from the row they belong to.');
			return this.setMembership(table, row, column, id, link);
		});
	}

	async availableResources(table: string, row: string, column: string, search: string) {
		const member = this.resourceMember(table, row, column);
		if (member.kind !== 'attachment') return [];
		const target = resourceTables.attachment;
		const term = search.trim();
		const records = await this.database.request('rows', {
			view: {
				table: target,
				columns: ['id', 'title'],
				filters: term ? [{ column: 'title', op: 'contains', value: term }] : [],
				limit: 40
			}
		});
		return records.filter((record) => !member.ids.includes(String(record.id)));
	}

	uploadResource(
		table: string,
		row: string,
		column: string,
		file: File,
		id = crypto.randomUUID().replaceAll('-', '')
	) {
		return this.queue(async () => {
			const member = this.resourceMember(table, row, column);
			const connection = this.connection();
			if (member.kind !== 'attachment' || member.readOnly)
				throw new Error('This column is read-only.');
			if (!connection) throw new Error('Connect to Soma to upload files.');
			const key = await transferFile(connection, id, file);
			if (this.connection() !== connection)
				throw new Error('The hub connection changed during the upload.');
			const stored = await this.createResource(resourceTables.attachment, 'file_key', key, {
				title: file.name,
				size: file.size
			});
			await this.setMembership(table, row, column, stored, true);
		});
	}

	saveMarkdownResource(
		table: string,
		row: string,
		column: string,
		id: string,
		revision: string,
		body: string,
		draft: string
	) {
		return this.queue(async () => {
			const member = this.resourceMember(table, row, column);
			if (member.kind !== 'attachment' || member.readOnly)
				throw new Error('This column is read-only.');
			const target = resourceTables.attachment;
			const record = await this.getResource(table, row, column, id);
			if (typeof record.title !== 'string' || !/\.(md|markdown)$/i.test(record.title))
				throw new Error('This file is not a Markdown attachment.');
			if (!validEditTimestamp(revision) || revision !== record.updated_at)
				throw new Error('The file changed. Reopen it before saving.');
			const { writable, reason } = await this.database.request('writeability', { table: target });
			if (!writable) throw new Error(reason?.message || 'Files are read-only.');
			const connection = this.connection();
			if (!connection) throw new Error('Connect to Soma to save this file.');
			const file = new File([body], record.title, { type: 'text/markdown' });
			const key = await transferFile(connection, draft, file);
			if (this.connection() !== connection)
				throw new Error('The hub connection changed during the upload.');
			await this.database.request('write', {
				table: target,
				patch: { id, file_key: key, size: file.size },
				expectedUpdatedAt: revision
			});
		});
	}

	async downloadResource(table: string, row: string, column: string, id: string) {
		const connection = this.connection();
		if (!connection) throw new Error('Connect to Soma to download files.');
		const record = await this.getResource(table, row, column, id);
		if (
			this.resourceMember(table, row, column).kind !== 'attachment' ||
			this.connection() !== connection
		)
			throw new Error('This file is no longer available.');
		return {
			name: String(record.title),
			blob: await readFile(connection, record.file_key, record.size)
		};
	}

	async search(text: string) {
		const [{ catalog }, rows] = await Promise.all([
			this.database.request('snapshot'),
			this.database.request('search', { text, limit: 30 })
		]);
		const names = new Map(catalog.tables.map((table) => [String(table.id), titleOf(table)]));
		const local = rows.map((row) => ({
			tableId: row.table,
			id: row.id,
			name: row.label,
			tableTitle: names.get(row.table) ?? row.table
		}));
		const seen = new Set(local.map((row) => row.tableId + '/' + row.id));
		return [
			...local,
			...(await this.searchHub(text, catalog)).filter(
				(row) => !seen.has(row.tableId + '/' + row.id)
			)
		];
	}

	/** Display-column matches from windowed tables' hub rows; nothing when the hub is unreachable.
	 * shortcut: the dialog waits for the hub (30 s timeout); stream results if that feels slow. */
	private async searchHub(text: string, catalog: WorkspaceSnapshot['catalog']) {
		const connection = this.connection();
		if (!connection || text.trim().length < 2) return [];
		const status = await this.database.request('status').catch(() => null);
		const found = await Promise.all(
			(status?.windowedTables ?? []).map(async ({ table }) => {
				const entry = catalog.tables.find((t) => t.id === table);
				const display = typeof entry?.display === 'string' ? entry.display : null;
				if (!entry || !display) return [];
				try {
					const page = await this.database.request('fetchWindowRows', {
						...connection,
						table,
						filter: { column: display, op: 'contains', value: text.trim() },
						limit: 10
					});
					if (!page.ids.length) return [];
					const rows = await this.database.request('rows', {
						view: {
							table,
							groups: [
								{
									match: 'any',
									filters: page.ids.map((value) => ({ column: 'id', op: 'eq', value }))
								}
							],
							limit: page.ids.length
						}
					});
					return rows.map((row) => ({
						tableId: table,
						id: String(row.id),
						name: String(row[display] ?? ''),
						tableTitle: titleOf(entry)
					}));
				} catch {
					this.hubUnreachable = true;
					return [];
				}
			})
		);
		return found.flat();
	}

	async write(table: string, values: Row) {
		const columns = this.columnsByTable.get(table);
		if (!columns) throw new Error('Open this table before editing.');
		const patch: Row = {};
		for (const [id, value] of Object.entries(values)) {
			if (id === 'id') continue;
			const entry = columns.find(({ column }) => column.id === id);
			if (!entry?.property || entry.column.readOnly) throw new Error('This column is read-only.');
			if (resourceType(entry.property) === 'document')
				throw new Error('Edit Note Files from their editor.');
			patch[entry.property.col] = value;
		}
		const id = values.id;
		if (typeof id === 'string') {
			if (Object.keys(patch).length)
				await this.queue(() => this.persist(table, id, { ...patch, id }));
			return;
		}
		return this.queue(async () => {
			const saved = await this.database.request('write', { table, patch });
			this.revisions.get(table)?.set(String(saved.id), saved);
			return shapeRow(saved, columns);
		});
	}

	runAction(
		table: string,
		viewId: string,
		expectedViewUpdatedAt: string,
		actionId: string,
		rowId: string
	) {
		return this.queue(async () => {
			const columns = this.columnsByTable.get(table);
			const records = this.revisions.get(table);
			const expectedUpdatedAt = records?.get(rowId)?.updated_at;
			if (
				!columns ||
				!records ||
				typeof expectedUpdatedAt !== 'string' ||
				!validEditTimestamp(expectedUpdatedAt)
			)
				throw new Error('Refresh the table before running this action.');
			const args: RunRowActionArgs = {
				viewId,
				actionId,
				rowId,
				expectedUpdatedAt,
				expectedViewUpdatedAt
			};
			const saved = await this.database.request('runRowAction', args);
			records.set(rowId, saved);
			return shapeRow(saved, columns);
		});
	}

	undoSavedChange() {
		return this.queue(async () => {
			const { action } = await this.database.request('undoStatus', {});
			if (!action) return null;
			await this.database.request('undo', { receiptId: action.receiptId });
			return action;
		});
	}

	duplicateRow(table: string, id: string) {
		return this.queue(async () => {
			const columns = this.columnsByTable.get(table);
			if (!columns) throw new Error('Open the table before duplicating a row.');
			const [source] = await this.database.request('rows', {
				view: { table, filters: [{ column: 'id', op: 'eq', value: id }], limit: 1 }
			});
			if (!source) throw new Error('This row is no longer available.');
			const properties = columns.flatMap(({ property }) => (property ? [property] : []));
			await this.database.request('write', { table, patch: duplicateFields(properties, source) });
		});
	}

	async trash(table: string, id: string) {
		await this.queue(() => this.persist(table, id, { id, deleted_at: true }));
	}

	private queue<T>(write: () => Promise<T>) {
		const next = this.writes.then(write);
		this.writes = next.then(
			() => {},
			() => {}
		);
		return next;
	}

	private async persist(table: string, id: string, patch: Row) {
		const records = this.revisions.get(table);
		if (!records) throw new Error('Open this table before editing.');
		const before = records.get(id);
		const revision = before?.updated_at;
		if (typeof revision !== 'string' || !validEditTimestamp(revision))
			throw new Error('Refresh the table before editing this record.');
		const saved = await this.database.request('write', {
			table,
			patch,
			expectedUpdatedAt: revision
		});
		(this.revisions.get(table) ?? records).set(id, saved);
		const title = this.columnsByTable.get(table)?.[0].property?.col;
		this.referenceTitles[referenceKey(table, id)] = saved.deleted_at
			? null
			: displayName(saved, title);
	}
}

import {
	allowed,
	calendarPolicy,
	displayName,
	validEditTimestamp,
	type Property,
	type RunRowActionArgs,
	type SavedViewDefinition,
	type Row
} from 'iris-core/client';
import { calendarContext } from './calendar-context';
import type { WorkspaceDatabase } from './database';

type Column = {
	id: string;
	label: string;
	type: string;
	width: number;
	description?: string;
	readOnly: boolean;
};
type Entry = { column: Column; property: Property | null };
type Table = { id: string; title: string };
type ActionColumn = {
	id: string;
	actionId: string;
	label: string;
	type: 'button';
	width: number;
	index: number;
};
type CutoutView = {
	id?: string;
	name: string;
	type: string;
	revision?: string;
	actionColumns?: ActionColumn[];
	groupBy?: string;
	dateField?: string;
};
type Patch = Row & { id: string };
type NewProperty = { name: string; type: string; options?: string };
const creatableTypes = new Set([
	'text',
	'markdown',
	'number',
	'int',
	'bool',
	'date',
	'datetime',
	'url',
	'email',
	'phone',
	'select',
	'multi_select'
]);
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

function entries(properties: Property[], display: string | undefined, writable: boolean): Entry[] {
	const displayProperty = properties.find((property) => property.col === display) ?? null;
	const title: Entry = {
		column: {
			id: 'name',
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
					property.col !== display && !systemColumns.has(property.col) && !property.deprecated
			)
			.map((property) => {
				const type = property.type ?? 'text';
				return {
					property,
					column: {
						id: property.col === 'name' ? 'property:name' : property.col,
						label: property.label || property.col,
						type,
						width: 145,
						description: property.description ?? undefined,
						readOnly: !writable || Boolean(property.immutable || property.derived_by)
					}
				};
			})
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
	private lastTable = '';
	private writes: Promise<void> = Promise.resolve();

	constructor(private readonly database: Pick<WorkspaceDatabase, 'request'>) {}

	async load(tableId?: string, viewName?: string, offset = 0) {
		const { catalog } = await this.database.request('snapshot');
		const tables: Table[] = catalog.tables.map((table) => ({
			id: String(table.id),
			title: titleOf(table)
		}));
		const table =
			catalog.tables.find((entry) => entry.id === (tableId || this.lastTable)) ??
			catalog.tables.find((entry) => !entry.readOnly) ??
			catalog.tables[0];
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
				readOnly: true,
				more: false
			};
		}
		const id = String(table.id);
		const [permissions, viewList, defaultView] = await Promise.all([
			this.database.request('writeability', { table: id }),
			this.database.request('listViews', { table: id }),
			this.database.request('getViewDefault', { table: id })
		]);
		const display = typeof table.display === 'string' ? table.display : undefined;
		const columns = entries(
			catalog.properties.filter((property) => property.tbl === id),
			display,
			permissions.writable
		);
		const usable = viewList.views.filter(
			(view) => view.view && view.definition && !view.unavailable
		);
		const view =
			usable.find((item) => item.id === viewName || item.name === viewName) ??
			usable.find((item) => item.id === defaultView.viewId) ??
			usable[0];
		const views: CutoutView[] = usable.map((item) => {
			const presentation = item.definition?.presentation;
			const revision = item.updated_at;
			const definition = item.definition;
			const actionable =
				permissions.writable &&
				definition &&
				typeof revision === 'string' &&
				validEditTimestamp(revision);
			const keyFor = (column?: string) =>
				columns.find((entry) => entry.property?.col === column)?.column.id;
			return {
				id: item.id,
				revision: revision ?? undefined,
				actionColumns: actionable ? actionColumns(definition, columns.length) : [],
				name: item.name,
				type: presentation?.kind ?? 'table',
				groupBy: keyFor(presentation?.groupColumn),
				dateField: keyFor(presentation?.dateColumn)
			};
		});
		if (!views.length) views.push({ name: 'All pages', type: 'table' });
		const { columns: _projection, ...query } = view?.view ?? { table: id };
		const policy = view?.definition ? calendarPolicy(view.definition) : null;
		const calendar = policy
			? calendarContext(policy.timeZone, undefined, policy.dayStartMinutes)
			: query.calendar;
		const [rows, optionPairs] = await Promise.all([
			this.database.request('rows', {
				view: { ...query, calendar, table: id, limit: 201, offset }
			}),
			Promise.all(
				columns
					.filter(
						({ property }) => property?.type === 'select' || property?.type === 'multi_select'
					)
					.map(async ({ column, property }) => {
						if (!property) return [column.id, []] as const;
						const labels = property.options_sql
							? await this.database
									.request('options', { table: id, column: property.col })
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
			)
		]);
		this.lastTable = id;
		this.columnsByTable.set(id, columns);
		const page = rows.slice(0, 200);
		const canonical = offset
			? (this.revisions.get(id) ?? new Map<string, Row>())
			: new Map<string, Row>();
		for (const row of page) canonical.set(String(row.id), row);
		this.revisions.set(id, canonical);
		return {
			tables,
			table: id,
			title: titleOf(table),
			columns: columns.map(({ column }) => column),
			rows: page.map((row) => shapeRow(row, columns)),
			options: Object.fromEntries(optionPairs),
			views,
			activeView: view?.name ?? views[0].name,
			readOnly: !permissions.writable,
			more: rows.length > page.length
		};
	}

	async addProperty(table: string, input: NewProperty) {
		const name = input.name.trim();
		if (!name || name.length > 100) throw new Error('Enter a property name up to 100 characters.');
		if (!creatableTypes.has(input.type)) throw new Error('Choose a supported property type.');
		const { catalog } = await this.database.request('snapshot');
		const target = catalog.tables.find((item) => item.id === table);
		if (!target || target.readOnly) throw new Error('This table is read-only.');
		const properties = catalog.properties.filter((property) => property.tbl === table);
		if (
			properties.some(
				(property) =>
					!property.deprecated &&
					(property.label || property.col).toLocaleLowerCase() === name.toLocaleLowerCase()
			)
		)
			throw new Error('A property with this name already exists.');
		const slug = name
			.normalize('NFKD')
			.replace(/\p{Mark}/gu, '')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '_')
			.replace(/^_+|_+$/g, '')
			.slice(0, 40);
		// The physical ID must be stable and independent of both its label and
		// any uncatalogued column that may already use the same human name.
		const column =
			'p_' + (slug || 'column') + '_' + crypto.randomUUID().replaceAll('-', '').slice(0, 12);
		const sort = properties.reduce((last, property) => Math.max(last, property.sort ?? 0), 0) + 1;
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
				type: input.type,
				sort,
				...(choiceType ? { options: choices.map((v, index) => ({ v, sort: index })) } : {})
			}
		});
		return column;
	}

	async loadRecord(table: string, id: string) {
		const columns = this.columnsByTable.get(table);
		if (!columns) throw new Error('Open this table first.');
		const [row] = await this.database.request('rows', {
			view: { table, filters: [{ column: 'id', op: 'eq', value: id }], limit: 1 }
		});
		if (!row) throw new Error('This record is unavailable.');
		this.revisions.get(table)?.set(id, row);
		return shapeRow(row, columns);
	}

	async search(text: string) {
		const [{ catalog }, rows] = await Promise.all([
			this.database.request('snapshot'),
			this.database.request('search', { text, limit: 30 })
		]);
		const names = new Map(catalog.tables.map((table) => [String(table.id), titleOf(table)]));
		return rows.map((row) => ({
			tableId: row.table,
			id: row.id,
			name: row.label,
			tableTitle: names.get(row.table) ?? row.table
		}));
	}

	async write(table: string, values: Patch) {
		const columns = this.columnsByTable.get(table);
		if (!columns || !values.id) throw new Error('Open this table before editing.');
		const patch: Row = { id: values.id };
		for (const [id, value] of Object.entries(values)) {
			if (id === 'id') continue;
			const entry = columns.find(({ column }) => column.id === id);
			if (!entry?.property || entry.column.readOnly) throw new Error('This property is read-only.');
			patch[entry.property.col] = value;
		}
		if (Object.keys(patch).length > 1)
			await this.queue(() => this.persist(table, values.id, patch, true));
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

	async trash(table: string, id: string) {
		await this.queue(() => this.persist(table, id, { id, deleted_at: true }, false));
	}

	private queue<T>(write: () => Promise<T>) {
		const next = this.writes.then(write);
		this.writes = next.then(
			() => {},
			() => {}
		);
		return next;
	}

	private async persist(table: string, id: string, patch: Row, mayCreate: boolean) {
		const records = this.revisions.get(table);
		if (!records) throw new Error('Open this table before editing.');
		const before = records.get(id);
		if (!before) {
			const [existing] = await this.database.request('rows', {
				view: { table, filters: [{ column: 'id', op: 'eq', value: id }], limit: 1 }
			});
			if (existing || !mayCreate) throw new Error('Refresh the table before editing this record.');
		}
		const revision = before?.updated_at;
		if (before && (typeof revision !== 'string' || !validEditTimestamp(revision))) {
			throw new Error('Refresh the table before editing this record.');
		}
		const saved = await this.database.request('write', {
			table,
			patch,
			...(typeof revision === 'string' ? { expectedUpdatedAt: revision } : {})
		});
		records.set(id, saved);
	}
}

import type { GroupKey, Row, TableGrouping, View, ViewGroup } from 'iris-core/client';
import type { WorkspaceDatabase } from './database';

/** Which groups are open and how much of each is loaded, by the JSON text of a group's path. */
export type GroupState = {
	/** Null opens the first group, as a view looks before anyone has touched it. */
	open: string[] | null;
	limits?: Record<string, number>;
	search?: string;
};
export type GroupItem =
	| { kind: 'group'; path: string; depth: number; open: boolean; group: ViewGroup }
	| { kind: 'row'; id: string; depth: number }
	| { kind: 'more'; path: string; depth: number; loaded: number; left: number };
export type GroupedPage = { items: GroupItem[]; rows: Row[]; rowCount: number };

const firstGroups = 200;
const firstRows = 100;
/** The core returns at most this many groups or rows at once. */
const batch = 1000;

/** The same grouping with its column names translated, for the grid's own column ids. */
export function mapGroupingColumns(
	grouping: TableGrouping,
	name: (column: string) => string
): TableGrouping {
	return {
		...grouping,
		levels: grouping.levels.map((level) => ({
			...level,
			...(level.column === undefined ? {} : { column: name(level.column) }),
			...(level.order?.total === undefined
				? {}
				: { order: { ...level.order, total: name(level.order.total) } })
		})),
		...(grouping.totals
			? { totals: grouping.totals.map((total) => ({ ...total, column: name(total.column) })) }
			: {})
	};
}

/** Read the groups of a view, and what is inside the open ones, in the order they show. */
export async function readGroups(
	database: Pick<WorkspaceDatabase, 'request'>,
	view: View,
	grouping: TableGrouping,
	state: GroupState,
	calendar: { timeZone?: string; dayStartMinutes?: number }
): Promise<GroupedPage> {
	const items: GroupItem[] = [];
	const rows: Row[] = [];
	const open = new Set(state.open);
	async function read(path: GroupKey[]) {
		const key = JSON.stringify(path);
		const leaf = path.length === grouping.levels.length;
		const wanted = state.limits?.[key] ?? (leaf ? firstRows : firstGroups);
		const page = { groups: [] as ViewGroup[], rows: [] as Row[], groupCount: 0, rowCount: 0 };
		for (;;) {
			const loaded = page.groups.length + page.rows.length;
			const limit = Math.min(batch, wanted - loaded);
			if (limit < 1) break;
			const next = await database.request('groupedRows', {
				view: { ...view, limit, offset: loaded },
				grouping,
				path,
				...calendar
			});
			page.groups.push(...next.groups);
			page.rows.push(...next.rows.map(({ record }) => record));
			if (!loaded) Object.assign(page, { groupCount: next.groupCount, rowCount: next.rowCount });
			if (next.groups.length + next.rows.length < limit) break;
		}
		return page;
	}
	async function show(path: GroupKey[], count: number) {
		const depth = path.length;
		const page = await read(path);
		for (const row of page.rows) {
			rows.push(row);
			items.push({ kind: 'row', id: String(row.id), depth });
		}
		for (const [index, group] of page.groups.entries()) {
			const inner = [...path, group.key];
			const key = JSON.stringify(inner);
			const opened = state.open === null ? index === 0 : open.has(key);
			items.push({ kind: 'group', path: key, depth, open: opened, group });
			if (opened) await show(inner, group.count);
		}
		const loaded = page.groups.length + page.rows.length;
		const left = (page.groups.length ? page.groupCount : count) - loaded;
		if (loaded && left > 0)
			items.push({ kind: 'more', path: JSON.stringify(path), depth, loaded, left });
		return page.rowCount;
	}
	return { items, rows, rowCount: await show([], 0) };
}

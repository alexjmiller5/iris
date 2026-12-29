import type { GroupKey, TableGrouping } from 'iris-core/client';
import { describe, expect, it } from 'vitest';
import type { WorkspaceDatabase } from './database';
import { mapGroupingColumns, readGroups, type GroupState } from './grouped-rows';

const months = { '2026-03-01': 150, '2026-02-01': 2 } as Record<string, number>;
const grouping: TableGrouping = {
	levels: [{ column: 'due', bucket: 'month' }],
	totals: [{ column: 'title', show: 'list' }]
};

/** Answers `groupedRows` for one level of months, a page at a time. */
function database(counts = months) {
	const calls: { path: GroupKey[]; limit: number; offset: number; timeZone?: string }[] = [];
	const request = async (_method: string, args: unknown) => {
		const { view, path, timeZone } = args as {
			view: { limit: number; offset: number };
			path: GroupKey[];
			timeZone?: string;
		};
		const { limit, offset } = view;
		calls.push({ path, limit, offset, timeZone });
		const page = <T>(all: T[]) => all.slice(offset, offset + limit);
		const keys = Object.keys(counts);
		const rowCount = Object.values(counts).reduce((sum, count) => sum + count, 0);
		if (!path.length)
			return {
				groups: page(keys.map((key) => ({ key, count: counts[key], totals: [] }))),
				groupCount: keys.length,
				rowCount,
				rows: []
			};
		const key = String(path[0]);
		const rows = Array.from({ length: counts[key]! }, (_, i) => ({
			record: { id: `${key}-${i}` }
		}));
		return { groups: [], groupCount: 0, rowCount: 0, rows: page(rows) };
	};
	return { calls, database: { request } as unknown as Pick<WorkspaceDatabase, 'request'> };
}
const read = (state: GroupState, counts?: Record<string, number>) => {
	const { calls, database: db } = database(counts);
	return readGroups(db, { table: 'widgets' }, grouping, state, { timeZone: 'UTC' }).then(
		(page) => ({ ...page, calls })
	);
};
const march = JSON.stringify(['2026-03-01']);
const february = JSON.stringify(['2026-02-01']);

describe('grouped rows', () => {
	it('opens the first group until someone opens or closes one', async () => {
		const { items, rows, rowCount } = await read({ open: null });
		expect(items.filter((item) => item.kind === 'group')).toMatchObject([
			{ path: march, open: true },
			{ path: february, open: false }
		]);
		expect(rows).toHaveLength(100);
		expect(rowCount).toBe(152);
		expect((await read({ open: [] })).rows).toEqual([]);
	});
	it('puts rows under their group and says how many are left', async () => {
		const { items } = await read({ open: [march, february] });
		expect(items[1]).toEqual({ kind: 'row', id: '2026-03-01-0', depth: 1 });
		expect(items[101]).toEqual({ kind: 'more', path: march, depth: 1, loaded: 100, left: 50 });
		expect(items.slice(102).map(({ kind }) => kind)).toEqual(['group', 'row', 'row']);
	});
	it('loads as much of a group as was asked for', async () => {
		const { items, rows } = await read({ open: [march], limits: { [march]: 200 } });
		expect(rows).toHaveLength(150);
		expect(items.some(({ kind }) => kind === 'more')).toBe(false);
	});
	it('reads past the most rows the core returns at once', async () => {
		const { rows, calls } = await read(
			{ open: [march], limits: { [march]: 1600 } },
			{ '2026-03-01': 2000 }
		);
		expect(new Set(rows.map(({ id }) => id)).size).toBe(1600);
		expect(calls.slice(1).map(({ limit, offset }) => [limit, offset])).toEqual([
			[1000, 0],
			[600, 1000]
		]);
		expect(calls.every(({ timeZone }) => timeZone === 'UTC')).toBe(true);
	});
	it('says how many groups are left', async () => {
		const many = Object.fromEntries(Array.from({ length: 230 }, (_, i) => ['m' + i, 1]));
		const { items } = await read({ open: [] }, many);
		expect(items.at(-1)).toEqual({ kind: 'more', path: '[]', depth: 0, loaded: 200, left: 30 });
	});
	it('translates every column a grouping names', () => {
		expect(
			mapGroupingColumns(
				{
					levels: [
						{ column: 'title', order: { total: 'steps', direction: 'desc' } },
						{ sql: 'steps > 5' }
					],
					totals: [{ column: 'steps', show: 'sum' }]
				},
				(column) => (column === 'title' ? 'name' : column + '!')
			)
		).toEqual({
			levels: [
				{ column: 'name', order: { total: 'steps!', direction: 'desc' } },
				{ sql: 'steps > 5' }
			],
			totals: [{ column: 'steps!', show: 'sum' }]
		});
	});
});

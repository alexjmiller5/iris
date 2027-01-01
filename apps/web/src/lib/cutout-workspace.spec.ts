import { compileView, type View } from 'iris-core/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CutoutWorkspace } from './cutout-workspace';
import type { WorkspaceDatabase } from './database';
import type { WorkspaceSnapshot } from './database-contract';

const revision = '2026-02-01T12:00:00.000Z';
const viewRevision = '2026-02-01T10:00:00.000Z';

function fixture(
	relative = false,
	writable = true,
	writtenRevision = revision,
	viewOrder?: string[],
	defaultView: string | null = null
) {
	const groups = relative
		? [{ match: 'all', filters: [{ column: 'due', op: 'eq', relative: 'today' }] }]
		: undefined;
	const calls: [string, unknown][] = [];
	const request = async (method: string, args: unknown) => {
		calls.push([method, args]);
		switch (method) {
			case 'snapshot':
				return {
					catalog: {
						tables: [
							{ id: 'widgets', label: 'Widgets', display: 'title' },
							{ id: 'report', readOnly: true, sqlView: true },
							{ id: 'retired', deprecated: 1 },
							...(viewOrder ? [{ id: 'iris_preferences' }] : [])
						],
						properties: [
							{ tbl: 'widgets', col: 'title', type: 'text', label: 'Title' },
							{ tbl: 'widgets', col: 'name', type: 'text', label: 'Other name' },
							{ tbl: 'widgets', col: 'computed', type: 'text', derived_by: 'sql' },
							{ tbl: 'widgets', col: 'due', type: 'date' },
							{ tbl: 'widgets', col: 'steps', type: 'multi_ref', ref_table: 'widgets', ordered: 1 },
							{ tbl: 'widgets', col: 'links', type: 'multi_ref', ref_table: 'widgets' },
							...(viewOrder
								? ['key', 'scope', 'value'].map((col) => ({
										tbl: 'iris_preferences',
										col,
										type: 'text'
									}))
								: [])
						]
					},
					status: { skippedTables: [] }
				};
			case 'listViews':
				return {
					views: [
						{
							id: 'saved',
							tbl: 'widgets',
							name: 'Ready',
							updated_at: viewRevision,
							view: {
								table: 'widgets',
								columns: ['title'],
								filters: [{ column: 'title', op: 'not_empty' }],
								groups
							},
							definition: {
								version: 2,
								presentation: { kind: 'table' },
								actions: [{ id: 'finish', label: 'Done!', values: { name: 'Finished' } }],
								layout: [
									{ kind: 'column', id: 'title' },
									{ kind: 'action', id: 'finish', width: 90 }
								],
								...(relative ? { groups, timeZone: 'America/New_York', dayStartMinutes: 240 } : {})
							}
						},
						...(viewOrder
							? [
									{
										id: 'alternate',
										name: 'Undated',
										view: { table: 'widgets', filters: [{ column: 'due', op: 'empty' }] },
										definition: { version: 2 }
									}
								]
							: [])
					]
				};
			case 'getViewDefault':
				return { viewId: defaultView, updated_at: defaultView && viewRevision };
			case 'setViewDefault':
				return {};
			case 'rows':
				if ((args as { view: View }).view.table === 'iris_preferences')
					return [{ key: 'iris.workspace.view-order.widgets', value: JSON.stringify(viewOrder) }];
				if (relative)
					compileView((args as { view: View }).view, [
						{ tbl: 'widgets', col: 'title', type: 'text' },
						{ tbl: 'widgets', col: 'due', type: 'date' }
					]);
				return [{ id: 'opaque-id', title: 'Real row', name: 'Other value', updated_at: revision }];
			case 'writeability':
				return { writable };
			case 'runRowAction':
				return { id: 'opaque-id', title: 'Real row', name: 'Finished', updated_at: revision };
			case 'write':
				return { id: 'opaque-id', title: 'Updated', updated_at: writtenRevision };
			default:
				throw new Error(method);
		}
	};
	return {
		calls,
		request,
		workspace: new CutoutWorkspace({ request } as Pick<WorkspaceDatabase, 'request'>)
	};
}

describe('replacement workspace database adapter', () => {
	it('leaves a deleted table out of the table list', async () => {
		const { workspace } = fixture();
		const loaded = await workspace.load('widgets');
		expect(loaded.tables.map((table) => table.id)).toEqual(['report', 'widgets']);
	});

	it('lists tables by title, whatever order their ids come in', async () => {
		const { workspace } = fixture();
		const { tables } = await workspace.load('widgets');
		expect(tables.map(({ title }: { title: string }) => title)).toEqual(['Report', 'Widgets']);
	});

	it('reuses the catalog across loads until a database change, but always queries rows', async () => {
		const { calls, workspace } = fixture();
		await workspace.load('widgets');
		await workspace.load('widgets', 'saved');
		expect(calls.filter(([method]) => method === 'snapshot')).toHaveLength(1);
		expect(calls.filter(([method]) => method === 'rows')).toHaveLength(2);
		workspace.invalidateCatalog();
		await workspace.load('widgets');
		expect(calls.filter(([method]) => method === 'snapshot')).toHaveLength(2);
	});
	it('opens the first table from the catalog read while opening, until a database change', async () => {
		const { calls, request, workspace } = fixture();
		const { catalog } = (await request('snapshot', {})) as unknown as WorkspaceSnapshot;
		calls.length = 0;
		workspace.useCatalog(catalog);
		await workspace.load('widgets');
		expect(calls.filter(([method]) => method === 'snapshot')).toHaveLength(0);
		workspace.invalidateCatalog();
		await workspace.load('widgets');
		expect(calls.filter(([method]) => method === 'snapshot')).toHaveLength(1);
	});
	it('counts the local rows of the table it opens and no other', async () => {
		const { calls, workspace } = fixture();
		await workspace.load('widgets');
		expect(calls.filter(([method]) => method === 'status')).toEqual([
			['status', { table: 'widgets' }]
		]);
	});
	it('opens a table on its default view ahead of the tab order', async () => {
		const { workspace } = fixture(false, true, revision, ['saved', 'alternate'], 'alternate');
		const loaded = await workspace.load('widgets');
		expect(loaded).toMatchObject({ activeView: 'Undated', defaultView: 'alternate' });
		expect((await workspace.load('widgets', 'saved')).activeView).toBe('Ready');
	});
	it('falls back to the first tab when the default view is gone', async () => {
		const { workspace } = fixture(false, true, revision, ['alternate', 'saved'], 'deleted');
		const loaded = await workspace.load('widgets');
		expect(loaded.activeView).toBe('Undated');
		expect(loaded).toHaveProperty('defaultView', undefined);
	});
	it.each([
		['alternate', viewRevision],
		[null, null]
	])('replaces a default view of %s at its stored revision', async (stored, expected) => {
		const { calls, workspace } = fixture(false, true, revision, ['saved'], stored);
		await workspace.setDefaultView('widgets', 'saved');
		expect(calls.at(-1)).toEqual([
			'setViewDefault',
			{ table: 'widgets', viewId: 'saved', expectedUpdatedAt: expected }
		]);
	});
	it('reads every row of a calendar, so an older month is never silently empty', async () => {
		const { request } = fixture();
		const rows = Array.from({ length: 450 }, (_, i) => ({
			id: 'row-' + i,
			title: 'Row ' + i,
			due: '2020-01-01',
			updated_at: revision
		}));
		const database = {
			request: async (method: string, args: unknown) => {
				if (method === 'listViews')
					return {
						views: [
							{
								id: 'saved',
								name: 'Schedule',
								updated_at: viewRevision,
								view: { table: 'widgets' },
								definition: { version: 2, presentation: { kind: 'calendar', dateColumn: 'due' } }
							}
						]
					};
				if (method !== 'rows') return request(method, args);
				const { view, maximum } = args as { view: View; maximum?: number };
				const offset = view.offset ?? 0;
				return rows.slice(offset, offset + Math.min(view.limit ?? 200, maximum ?? 200));
			}
		} as Pick<WorkspaceDatabase, 'request'>;
		const loaded = await new CutoutWorkspace(database).load('widgets', 'saved');
		expect(loaded.rows).toHaveLength(450);
	});
	it('names what a calendar entry shows from the saved columns', async () => {
		const { request } = fixture();
		const definition = {
			version: 2,
			columns: ['steps', 'title', 'missing'],
			presentation: { kind: 'calendar', dateColumn: 'due' }
		};
		const database = {
			request: async (method: string, args: unknown) =>
				method === 'listViews'
					? { views: [{ id: 'saved', name: 'S', view: { table: 'widgets' }, definition }] }
					: request(method, args)
		} as Pick<WorkspaceDatabase, 'request'>;
		const loaded = await new CutoutWorkspace(database).load('widgets', 'saved');
		expect(loaded.views[0]).toMatchObject({ entryFields: ['steps', 'name'] });
	});
	it('leaves a chart unsplit on a table that names no display column', async () => {
		const { request } = fixture();
		const definition = {
			version: 2,
			presentation: { kind: 'chart', xColumn: 'due', bucket: 'month', measure: 'count' }
		};
		const database = {
			request: async (method: string, args: unknown) => {
				if (method === 'listViews')
					return { views: [{ id: 'saved', name: 'S', view: { table: 'widgets' }, definition }] };
				const result = await request(method, args);
				if (method !== 'snapshot') return result;
				const { catalog } = result as { catalog: { tables: object[] } };
				const tables = catalog.tables.map((table) => ({ ...table, display: null }));
				return { ...(result as object), catalog: { ...catalog, tables } };
			}
		} as Pick<WorkspaceDatabase, 'request'>;
		const [view] = (await new CutoutWorkspace(database).load('widgets', 'saved')).views;
		expect(view).toHaveProperty('chart.x', 'due');
		expect(view).toHaveProperty('chart.series', undefined);
	});
	it('charts a partly downloaded table from what the hub added up, and says so without it', async () => {
		const { calls, request } = fixture();
		const presentation = { kind: 'chart', xColumn: 'due', bucket: 'month', measure: 'count' };
		let kept: { key: string; rows: object[] } | undefined;
		const database = {
			request: async (method: string, args: unknown) => {
				if (method === 'status')
					return { windowedTables: [{ table: 'widgets', local: 1, total: 9 }] };
				if (method === 'listViews')
					return {
						views: [
							{
								id: 'saved',
								name: 'S',
								view: { table: 'widgets' },
								definition: { version: 2, presentation }
							}
						]
					};
				if (method === 'hubTotals') return kept?.rows ?? null;
				if (method === 'storeHubTotals') {
					kept = args as typeof kept;
					return { changed: true };
				}
				return request(method, args);
			}
		} as Pick<WorkspaceDatabase, 'request'>;
		const offline = await new CutoutWorkspace(database).load('widgets', 'saved');
		expect(offline).toMatchObject({ rows: [], window: { unreachable: true } });
		vi.useFakeTimers();
		const fetched = vi.fn(async (...request: [string, RequestInit]) => {
			expect(request[0]).toBe('https://hub.example/v1/rows/totals');
			return Response.json({ rows: [{ due: '2026-01-01', _rows: 9 }] });
		});
		vi.stubGlobal('fetch', fetched);
		try {
			const workspace = new CutoutWorkspace(database, () => ({
				endpoint: 'https://hub.example',
				token: 'fixture-token'
			}));
			await workspace.load('widgets', 'saved');
			await vi.advanceTimersByTimeAsync(0);
			expect(fetched).toHaveBeenCalledTimes(1);
			const loaded = await workspace.load('widgets', 'saved');
			expect(loaded.rows).toMatchObject([{ due: '2026-01-01', _rows: 9 }]);
			expect(loaded).toHaveProperty('window', undefined);
			expect(calls.some(([method]) => method === 'fetchWindowRows')).toBe(false);
		} finally {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		}
	});
	describe('a SQL view this device can only compute in part', () => {
		const connection = { endpoint: 'https://hub.example', token: 'fixture-token' };
		function partial(state: { needed: boolean; stored: boolean }, connected = true) {
			const { calls, request } = fixture();
			const database = {
				request: async (method: string, args: unknown) => {
					if (method === 'hubView') return state;
					if (method === 'listViews') return { views: [] };
					if (method === 'storeHubView') {
						calls.push([method, args]);
						return { changed: false };
					}
					return request(method, args);
				}
			} as Pick<WorkspaceDatabase, 'request'>;
			const workspace = new CutoutWorkspace(database, () => (connected ? connection : null));
			const stored = () => calls.filter(([method]) => method === 'storeHubView');
			return { workspace, stored };
		}
		afterEach(() => {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		});
		it('keeps the rows the hub computed, once per burst of loads and once after it', async () => {
			vi.useFakeTimers();
			const fetched = vi.fn(async () => Response.json({ report: [{ id: 'old' }] }));
			vi.stubGlobal('fetch', fetched);
			const { workspace, stored } = partial({ needed: true, stored: false });
			await workspace.load('report');
			await workspace.load('report');
			await vi.advanceTimersByTimeAsync(0);
			expect(fetched).toHaveBeenCalledTimes(1);
			expect(stored()).toEqual([['storeHubView', { table: 'report', rows: [{ id: 'old' }] }]]);
			await workspace.load('report');
			await workspace.load('report');
			await vi.advanceTimersByTimeAsync(9_000);
			expect(fetched).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(60_000);
			expect(fetched).toHaveBeenCalledTimes(2);
		});
		it('says rows are missing when the hub cannot be reached and none are kept', async () => {
			const offline = partial({ needed: true, stored: false }, false);
			expect(await offline.workspace.load('report')).toMatchObject({
				window: { unreachable: true }
			});
			const kept = partial({ needed: true, stored: true }, false);
			expect(await kept.workspace.load('report')).toHaveProperty('window', undefined);
		});
		it('never asks the hub for a view this device computes in full', async () => {
			vi.useFakeTimers();
			const fetched = vi.fn();
			vi.stubGlobal('fetch', fetched);
			const { workspace } = partial({ needed: false, stored: false });
			await workspace.load('report');
			await vi.advanceTimersByTimeAsync(60_000);
			expect(fetched).not.toHaveBeenCalled();
		});
	});
	describe('grouped tables', () => {
		const grouping = {
			levels: [{ column: 'title', order: { total: 'due', direction: 'desc' as const } }],
			totals: [{ column: 'due', show: 'max' as const }]
		};
		function grouped(failure?: string) {
			const { calls, request } = fixture();
			const database = {
				request: async (method: string, args: unknown) => {
					if (method === 'listViews')
						return {
							views: [
								{
									id: 'saved',
									name: 'By title',
									updated_at: viewRevision,
									view: {
										table: 'widgets',
										filters: [{ column: 'title', op: 'not_empty' }],
										groups: [{ match: 'any', filters: [{ column: 'due', op: 'empty' }] }]
									},
									definition: { version: 2, presentation: { kind: 'table', grouping } }
								}
							]
						};
					if (method === 'groupedRows') {
						calls.push([method, args]);
						if (failure) throw new Error(failure);
						return (args as { path: unknown[] }).path.length
							? {
									groups: [],
									groupCount: 0,
									rowCount: 0,
									rows: [{ record: { id: 'inside', title: 'Inside', updated_at: revision } }]
								}
							: {
									groups: [{ key: 'Inside', count: 1, totals: [] }],
									groupCount: 1,
									rowCount: 1,
									rows: []
								};
					}
					if (method === 'saveView') {
						calls.push([method, args]);
						return { id: 'saved', name: 'By title', updated_at: revision, view: {} };
					}
					return request(method, args);
				}
			} as Pick<WorkspaceDatabase, 'request'>;
			const sent = (name: string) =>
				calls.filter(([method]) => method === name).map(([, args]) => args);
			return { sent, workspace: new CutoutWorkspace(database) };
		}

		it('loads the groups with the rows of the open ones, under the grid column ids', async () => {
			const { sent, workspace } = grouped();
			const loaded = await workspace.load('widgets', 'saved');
			expect('groups' in loaded && loaded.groups).toMatchObject({
				rowCount: 1,
				items: [
					{ kind: 'group', open: true },
					{ kind: 'row', id: 'inside' }
				]
			});
			expect(loaded.rows).toMatchObject([{ id: 'inside', name: 'Inside' }]);
			expect(loaded.views[0]).toMatchObject({
				grouping: { levels: [{ column: 'name', order: { total: 'due' } }] }
			});
			expect(sent('rows')).toEqual([]);
		});
		it('searches in the query, beside the saved filters', async () => {
			const { sent, workspace } = grouped();
			await workspace.load('widgets', 'saved', 0, 0, [], () => ({ open: [], search: ' real ' }));
			expect(sent('groupedRows')).toMatchObject([
				{
					view: {
						filters: [{ column: 'title', op: 'not_empty' }],
						groups: [
							{ match: 'any', filters: [{ column: 'due', op: 'empty' }] },
							{
								match: 'any',
								filters: expect.arrayContaining([
									{ column: 'title', op: 'contains', value: 'real' }
								])
							}
						]
					}
				}
			]);
		});
		it('shows the rows ungrouped with the reason when a grouping no longer runs', async () => {
			const { workspace } = grouped('no such column: gone');
			const loaded = await workspace.load('widgets', 'saved');
			expect(loaded).toHaveProperty('groupError', 'no such column: gone');
			expect(loaded).not.toHaveProperty('groups');
			expect(loaded.rows).toMatchObject([{ id: 'opaque-id' }]);
		});
		it('runs every level before it saves, and saves nothing that fails', async () => {
			const levels = [{ column: 'name' }, { sql: 'steps > 5' }];
			const good = grouped();
			await good.workspace.load('widgets', 'saved', 0, 0, [], () => ({ open: [] }));
			const before = good.sent('groupedRows').length;
			await good.workspace.saveViewGrouping('widgets', 'saved', viewRevision, { levels });
			expect(good.sent('groupedRows').slice(before)).toMatchObject([
				{ path: [], grouping: { levels: [{ column: 'title' }, { sql: 'steps > 5' }] } },
				{ path: [null] }
			]);
			expect(JSON.stringify(good.sent('saveView'))).toContain(
				'"grouping":{"levels":[{"column":"title"},{"sql":"steps > 5"}]}'
			);
			const bad = grouped('near "&"');
			await bad.workspace.load('widgets', 'saved');
			await expect(
				bad.workspace.saveViewGrouping('widgets', 'saved', viewRevision, { levels })
			).rejects.toThrow('near "&"');
			expect(bad.sent('saveView')).toEqual([]);
		});
		it('stops grouping without running anything', async () => {
			const { sent, workspace } = grouped();
			await workspace.load('widgets', 'saved');
			const before = sent('groupedRows').length;
			await workspace.saveViewGrouping('widgets', 'saved', viewRevision, null);
			expect(sent('groupedRows')).toHaveLength(before);
			expect(sent('saveView')).toHaveLength(1);
			expect(JSON.stringify(sent('saveView'))).not.toContain('grouping');
		});
	});
	it('queries the first ordered view on table entry and preserves an explicit view', async () => {
		const { calls, workspace } = fixture(false, true, revision, ['removed', 'alternate', 'saved']);
		const queried = () =>
			calls
				.map(([, args]) => args as { view?: View } | undefined)
				.filter((args) => args?.view?.table === 'widgets')
				.at(-1);
		expect((await workspace.load('widgets')).activeView).toBe('Undated');
		expect(queried()).toMatchObject({
			view: { table: 'widgets', filters: [{ column: 'due', op: 'empty' }] }
		});
		expect((await workspace.load('widgets', 'saved')).activeView).toBe('Ready');
		expect(queried()).toMatchObject({
			view: { table: 'widgets', filters: [{ column: 'title', op: 'not_empty' }] }
		});
	});
	it('outlines a table it has not opened yet without a database request', async () => {
		const { calls, workspace } = fixture();
		expect(workspace.outline('widgets')).toBeNull();
		await workspace.load('report');
		await vi.waitFor(() => expect(calls).toContainEqual(['listViews', {}]));
		await new Promise((resolve) => setTimeout(resolve));
		const before = calls.length;
		const outline = workspace.outline('widgets');
		expect(calls).toHaveLength(before);
		expect(outline).toMatchObject({
			table: 'widgets',
			title: 'Widgets',
			activeView: 'Ready',
			rows: [],
			downloading: true
		});
		const loaded = await workspace.load('widgets');
		expect(outline?.columns.map(({ id }) => id)).toEqual(loaded.columns.map(({ id }) => id));
		expect(outline?.views).toEqual(loaded.views);
		expect(workspace.outline('missing')).toBeNull();
	});
	it('reads the actual saved view and maps the display and colliding properties independently', async () => {
		const { calls, workspace } = fixture();
		const loaded = await workspace.load('widgets', 'saved');
		expect(loaded.activeView).toBe('Ready');
		expect(loaded.tables.find((table) => table.id === 'report')).toMatchObject({
			readOnly: true,
			sqlView: true
		});
		expect(loaded.columns.find((column) => column.id === 'computed')).toMatchObject({
			readOnly: true,
			derived: true
		});
		expect(loaded.columns.find((column) => column.id === 'name')?.readOnly).toBe(false);
		expect(loaded.columns.find((column) => column.id === 'steps')?.ordered).toBe(true);
		expect(loaded.columns.find((column) => column.id === 'links')).not.toHaveProperty('ordered');
		expect(loaded.rows[0]).toMatchObject({
			id: 'opaque-id',
			name: 'Real row',
			'property:name': 'Other value'
		});
		expect(calls.find(([method]) => method === 'rows')?.[1]).toMatchObject({
			view: { table: 'widgets', filters: [{ column: 'title', op: 'not_empty' }] }
		});
		expect(calls.find(([method]) => method === 'rows')?.[1]).not.toHaveProperty('view.columns');
	});

	it('renders saved actions at their layout position and sends the selected revisions', async () => {
		const { calls, workspace } = fixture();
		const loaded = await workspace.load('widgets');
		expect(loaded.views[0].actionColumns).toEqual([
			{
				id: 'action:finish',
				actionId: 'finish',
				label: 'Done!',
				type: 'button',
				width: 90,
				index: 1
			}
		]);
		await expect(
			workspace.runAction('widgets', 'saved', viewRevision, 'finish', 'opaque-id')
		).resolves.toMatchObject({ 'property:name': 'Finished' });
		expect(calls).toContainEqual([
			'runRowAction',
			{
				viewId: 'saved',
				actionId: 'finish',
				rowId: 'opaque-id',
				expectedUpdatedAt: revision,
				expectedViewUpdatedAt: viewRevision
			}
		]);
	});

	it('omits mutation buttons from read-only tables', async () => {
		const { workspace } = fixture(false, false);
		const { views } = await workspace.load('widgets');
		expect(views[0].actionColumns).toEqual([]);
	});

	it('uses the saved time zone and day boundary for a default view with relative groups', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-02-01T08:30:00.000Z'));
		try {
			const { calls, workspace } = fixture(true);
			await workspace.load('widgets');
			expect(calls.find(([method]) => method === 'rows')?.[1]).toMatchObject({
				view: {
					groups: [{ filters: [{ column: 'due', relative: 'today' }] }],
					calendar: {
						today: '2026-01-31',
						start: '2026-01-31T09:00:00.000Z',
						end: '2026-02-01T09:00:00.000Z'
					}
				}
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps a confirmed edit when a table read returns an older revision', async () => {
		const written = '2026-02-01T12:01:00.000Z';
		const { calls, workspace } = fixture(false, true, written);
		await workspace.load('widgets');
		await workspace.write('widgets', { id: 'opaque-id', name: 'Updated' });
		const refreshed = await workspace.load('widgets');
		expect(refreshed.rows[0].name).toBe('Updated');
		await workspace.write('widgets', { id: 'opaque-id', name: 'Updated again' });
		expect(calls.filter(([method]) => method === 'write').at(-1)?.[1]).toMatchObject({
			expectedUpdatedAt: written
		});
	});

	it('keeps an open record editable after its table reloads without that row', async () => {
		const { calls, request } = fixture();
		const row = { id: 'elsewhere', title: 'Outside the view', updated_at: revision };
		const workspace = new CutoutWorkspace({
			request: async (method: string, args: unknown) => {
				const filters = (args as { view?: View } | undefined)?.view?.filters;
				if (method === 'mentionLabels') return [];
				if (method === 'pinWindowRow') return {};
				if (method === 'rows' && filters?.some(({ value }) => value === row.id)) return [row];
				return request(method, args);
			}
		} as Pick<WorkspaceDatabase, 'request'>);
		await workspace.load('widgets');
		await workspace.loadRecord('widgets', row.id);
		await workspace.load('widgets');
		await workspace.write('widgets', { id: row.id, name: 'Updated' });
		expect(calls.find(([method]) => method === 'write')?.[1]).toMatchObject({
			patch: { id: row.id },
			expectedUpdatedAt: revision
		});
	});

	describe('built-in columns', () => {
		const builtIn = ['created_at', 'updated_at', 'id'];
		const withViews = (views: unknown[]) => {
			const { calls, request } = fixture();
			return {
				calls,
				workspace: new CutoutWorkspace({
					request: async (method: string, args: unknown) => {
						if (method === 'listViews') return { views };
						if (method === 'saveView') calls.push([method, args]);
						if (method === 'saveView') return { id: 'new', updated_at: viewRevision };
						return request(method, args);
					}
				} as Pick<WorkspaceDatabase, 'request'>)
			};
		};

		it('ends a table with read-only Created, Last edited and ID, but not a SQL view', async () => {
			const { workspace } = fixture();
			const loaded = await workspace.load('widgets');
			expect(loaded.columns.slice(-3)).toMatchObject([
				{ id: 'created_at', source: 'created_at', label: 'Created', type: 'datetime' },
				{ id: 'updated_at', source: 'updated_at', label: 'Last edited', type: 'datetime' },
				{ id: 'id', source: 'id', label: 'ID', type: 'id' }
			]);
			for (const column of loaded.columns.slice(-3)) {
				expect(column).toMatchObject({ system: true, readOnly: true });
				expect(column).not.toHaveProperty('initial');
			}
			expect(loaded.rows[0]).toMatchObject({ id: 'opaque-id', updated_at: revision });
			await expect(
				workspace.write('widgets', { id: 'opaque-id', created_at: revision })
			).rejects.toThrow('read-only');
			const report = await workspace.load('report');
			expect(report.columns.map(({ id }) => id)).toEqual(['name']);
		});

		it('names the first view of a table in title case, as Soma may require of view names', async () => {
			const { calls, workspace } = withViews([]);
			expect((await workspace.load('widgets')).views).toMatchObject([{ name: 'All Rows' }]);
			await workspace.saveViewSorts('widgets', undefined, undefined, []);
			expect(calls.find(([method]) => method === 'saveView')?.[1]).toMatchObject({
				name: 'All Rows'
			});
		});

		it('adds a read-only Added by only where the core offers one', async () => {
			const { request } = fixture();
			const added = { tbl: 'widgets', col: 'added_by', label: 'Added by', type: 'text' };
			const load = (property: object) =>
				new CutoutWorkspace({
					request: async (method: string, args: unknown) => {
						const result = await request(method, args);
						if (method === 'snapshot') (result as Snapshot).catalog.properties.push(property);
						return result;
					}
				} as Pick<WorkspaceDatabase, 'request'>).load('widgets');
			type Snapshot = { catalog: { properties: object[] } };
			const { columns } = await load({ ...added, immutable: 1, source_ref: 'added-by/v1' });
			expect(columns.slice(-4).map(({ id }) => id)).toEqual(['added_by', ...builtIn]);
			expect(columns.at(-4)).toMatchObject({ label: 'Added by', system: true, readOnly: true });
			const own = (await load(added)).columns.filter(({ id }) => id === 'added_by');
			expect(own).toMatchObject([{ readOnly: false }]);
			expect(own[0].system).toBeUndefined();
		});

		it('shows them on a linked page', async () => {
			const { workspace } = fixture();
			const linked = await workspace.loadReference('widgets', 'opaque-id');
			expect(linked.columns.slice(-3).map(({ id }) => id)).toEqual(builtIn);
		});

		it('names the ones a saved view lists as columns, and labels its sorts', async () => {
			const { workspace } = withViews([
				{
					id: 'v',
					name: 'V',
					updated_at: viewRevision,
					view: { table: 'widgets', columns: ['title', 'created_at'] },
					definition: {
						version: 2,
						columns: ['title', 'created_at'],
						sort: [{ column: 'updated_at', direction: 'desc' }]
					}
				}
			]);
			const [view] = (await workspace.load('widgets')).views;
			expect(view.shownSystem).toEqual(['created_at']);
			expect(view.savedSorts).toMatchObject([{ label: 'Last edited', field: 'updated_at' }]);
		});

		it('creates a calendar on Created', async () => {
			const { calls, workspace } = withViews([]);
			await workspace.load('widgets');
			await workspace.createView('widgets', { name: 'C', kind: 'calendar', field: 'created_at' });
			expect(calls.at(-1)?.[1]).toMatchObject({
				definition: { presentation: { kind: 'calendar', dateColumn: 'created_at' } }
			});
		});

		it('reads a day in a timed filter as the whole local day, without changing the view', async () => {
			const day = (op: string) => ({ column: 'created_at', op, value: '2026-03-08' });
			// New York loses an hour that day.
			const [start, end] = ['2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z'];
			const filters = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'].map(day);
			const { calls, workspace } = withViews([
				{
					id: 'v',
					name: 'V',
					updated_at: viewRevision,
					view: {
						table: 'widgets',
						filters: [...filters, { column: 'due', op: 'eq', value: '2026-03-08' }],
						groups: [
							{ match: 'any', filters: [day('lte')] },
							{ match: 'any', filters: [day('eq')] },
							{
								match: 'all',
								filters: [],
								groups: [
									{ match: 'all', filters: [], groups: [{ match: 'any', filters: [day('eq')] }] }
								]
							}
						]
					},
					definition: { version: 2, timeZone: 'America/New_York', filters }
				}
			]);
			const loaded = await workspace.load('widgets');
			expect(loaded.views[0].savedFilters?.[0]).toMatchObject(day('eq'));
			const { view } = calls.find(([method]) => method === 'rows')![1] as { view: View };
			const { sql, params } = compileView(view, [{ tbl: 'widgets', col: 'due', type: 'date' }]);
			expect(sql).toBeTruthy();
			expect(params.slice(0, -2).filter((value) => value !== '')).toEqual(
				expect.arrayContaining([start, end, '2026-03-08'])
			);
			expect(view.filters).toEqual([
				{ column: 'created_at', op: 'gte', value: start },
				{ column: 'created_at', op: 'lt', value: end },
				{ column: 'created_at', op: 'gte', value: end },
				{ column: 'created_at', op: 'gte', value: start },
				{ column: 'created_at', op: 'lt', value: start },
				{ column: 'created_at', op: 'lt', value: end },
				{ column: 'due', op: 'eq', value: '2026-03-08' }
			]);
			expect(view.groups).toEqual([
				{ match: 'any', filters: [{ column: 'created_at', op: 'lt', value: end }] },
				{
					match: 'any',
					filters: [],
					groups: [
						{
							match: 'all',
							filters: [
								{ column: 'created_at', op: 'gte', value: start },
								{ column: 'created_at', op: 'lt', value: end }
							]
						}
					]
				},
				// Too deep to nest again: the core would refuse the whole view.
				{
					match: 'all',
					filters: [],
					groups: [{ match: 'all', filters: [], groups: [{ match: 'any', filters: [day('eq')] }] }]
				},
				{
					match: 'any',
					filters: [
						{ column: 'created_at', op: 'lt', value: start },
						{ column: 'created_at', op: 'gte', value: end },
						{ column: 'created_at', op: 'empty' }
					]
				}
			]);
		});
	});

	it('sends an optimistic canonical patch and refuses writes to derived properties', async () => {
		const { calls, workspace } = fixture();
		await workspace.load();
		await workspace.write('widgets', { id: 'opaque-id', name: 'Updated' });
		expect(calls.find(([method]) => method === 'write')?.[1]).toEqual({
			table: 'widgets',
			patch: { id: 'opaque-id', title: 'Updated' },
			expectedUpdatedAt: revision
		});
		await expect(
			workspace.write('widgets', { id: 'opaque-id', computed: 'fake' })
		).rejects.toThrow();
	});
});

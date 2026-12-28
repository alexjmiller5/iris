import { compileView, type View } from 'iris-core/client';
import { describe, expect, it, vi } from 'vitest';
import { CutoutWorkspace } from './cutout-workspace';
import type { WorkspaceDatabase } from './database';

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
		expect(loaded.tables.map((table) => table.id)).toEqual(['widgets', 'report']);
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
	it('queries the first ordered view on table entry and preserves an explicit view', async () => {
		const { calls, workspace } = fixture(false, true, revision, ['removed', 'alternate', 'saved']);
		expect((await workspace.load('widgets')).activeView).toBe('Undated');
		expect(calls.filter(([method]) => method === 'rows').at(-1)?.[1]).toMatchObject({
			view: { table: 'widgets', filters: [{ column: 'due', op: 'empty' }] }
		});
		expect((await workspace.load('widgets', 'saved')).activeView).toBe('Ready');
		expect(calls.filter(([method]) => method === 'rows').at(-1)?.[1]).toMatchObject({
			view: { table: 'widgets', filters: [{ column: 'title', op: 'not_empty' }] }
		});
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
				const filters = (args as { view?: View })?.view?.filters;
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

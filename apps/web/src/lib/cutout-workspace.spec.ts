import { describe, expect, it } from 'vitest';
import { CutoutWorkspace } from './cutout-workspace';
import type { WorkspaceDatabase } from './database';

const revision = '2026-02-01T12:00:00.000Z';

function fixture() {
	const calls: [string, unknown][] = [];
	const request = async (method: string, args: unknown) => {
		calls.push([method, args]);
		switch (method) {
			case 'snapshot':
				return {
					catalog: {
						tables: [{ id: 'widgets', label: 'Widgets', display: 'title' }],
						properties: [
							{ tbl: 'widgets', col: 'title', type: 'text', label: 'Title' },
							{ tbl: 'widgets', col: 'name', type: 'text', label: 'Other name' },
							{ tbl: 'widgets', col: 'computed', type: 'text', derived_by: 'sql' }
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
							view: {
								table: 'widgets',
								columns: ['title'],
								filters: [{ column: 'title', op: 'not_empty' }]
							},
							definition: { presentation: { kind: 'table' } }
						}
					]
				};
			case 'getViewDefault':
				return { viewId: 'saved' };
			case 'rows':
				return [{ id: 'opaque-id', title: 'Real row', name: 'Other value', updated_at: revision }];
			case 'writeability':
				return { writable: true };
			case 'write':
				return { id: 'opaque-id', title: 'Updated', updated_at: revision };
			default:
				throw new Error(method);
		}
	};
	return {
		calls,
		workspace: new CutoutWorkspace({ request } as Pick<WorkspaceDatabase, 'request'>)
	};
}

describe('replacement workspace database adapter', () => {
	it('reads the actual saved view and maps the display and colliding properties independently', async () => {
		const { calls, workspace } = fixture();
		const loaded = await workspace.load('widgets', 'saved');
		expect(loaded.activeView).toBe('Ready');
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

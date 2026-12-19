import { describe, expect, it } from 'vitest';
import { CutoutWorkspace } from './cutout-workspace';
import type { WorkspaceDatabase } from './database';

function workspace() {
	const calls: [string, unknown][] = [];
	const request = async (method: string, args: unknown) => {
		calls.push([method, args]);
		if (method === 'snapshot')
			return {
				catalog: {
					tables: [
						{ id: 'events', display: 'name' },
						{ id: 'artists', display: 'name' },
						{
							id: 'event_artists',
							kind: 'link',
							ends: '["event_id","artist_id"]',
							label: 'Lineup'
						},
						{ id: 'plain' }
					],
					properties: [
						{ tbl: 'event_artists', col: 'event_id', type: 'ref', ref_table: 'events' },
						{ tbl: 'event_artists', col: 'artist_id', type: 'ref', ref_table: 'artists' },
						{ tbl: 'event_artists', col: 'role', type: 'text', label: 'Role', sort: 2 },
						{ tbl: 'event_artists', col: 'set_at', type: 'date', sort: 1 },
						{ tbl: 'event_artists', col: 'old', type: 'text', deprecated: 1 },
						{ tbl: 'plain', col: 'event_id', type: 'ref', ref_table: 'events' }
					],
					rules: []
				}
			};
		if (method === 'rows')
			return [{ id: 'l1', event_id: 'e1', artist_id: 'a1', role: 'headliner', set_at: null }];
		if (method === 'mentionLabels')
			return [{ table: 'artists', id: 'a1', label: 'Band', trashed: false }];
		throw new Error(method);
	};
	return {
		calls,
		cutout: new CutoutWorkspace({ request } as unknown as Pick<WorkspaceDatabase, 'request'>)
	};
}

describe('link tables on an end record', () => {
	it('lists the link rows with the far end and the link fields', async () => {
		const { cutout, calls } = workspace();
		expect(await cutout.linkGroups('events', 'e1')).toEqual([
			{
				table: 'event_artists',
				title: 'Lineup',
				farTable: 'artists',
				rows: [
					{
						id: 'l1',
						far: 'a1',
						farTitle: 'Band',
						fields: [
							{ label: 'set_at', value: '' },
							{ label: 'Role', value: 'headliner' }
						]
					}
				]
			}
		]);
		expect(calls).toContainEqual([
			'rows',
			{
				view: {
					table: 'event_artists',
					filters: [{ column: 'event_id', op: 'eq', value: 'e1' }],
					limit: 100
				}
			}
		]);
	});

	it('reads the other direction from the far end and nothing for unrelated tables', async () => {
		const { cutout } = workspace();
		expect((await cutout.linkGroups('artists', 'a1')).map((g) => g.farTable)).toEqual(['events']);
		expect(await cutout.linkGroups('plain', 'p1')).toEqual([]);
	});
});

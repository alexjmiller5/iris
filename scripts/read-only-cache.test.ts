import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import type { SqlDriver, Value } from '../packages/core/index';
import {
	readCachedRows,
	readCachedView,
	readCacheStatus,
	refreshReadOnlyCache,
	type ReadOnlySource
} from '../apps/web/src/lib/read-only-cache';

const endpoint = 'https://hub.example.test';
const mark = '2026-01-01T00:00:00.000Z';
const nextMark = '2026-01-02T00:00:00.000Z';
const source: ReadOnlySource = {
	endpoint,
	token: 'test-token',
	profile: { id: 'fixture-reader', scopes: ['tables:read:widgets'] },
	tables: { widgets: ['title'] }
};
function fixture() {
	const sqlite = new Database(':memory:');
	const driver: SqlDriver = {
		all: async (sql, params = []) => sqlite.query(sql).all(...params) as never[],
		run: async (sql, params = []) => sqlite.query(sql).run(...params).changes,
		async transaction(body) {
			sqlite.exec('BEGIN');
			try {
				const result = await body();
				sqlite.exec('COMMIT');
				return result;
			} catch (error) {
				sqlite.exec('ROLLBACK');
				throw error;
			}
		}
	};
	return { sqlite, driver };
}
function hub(
	rows: Record<string, Value>[],
	{
		at = mark,
		n = rows.length,
		allowedScopes = source.profile.scopes,
		changed = [] as string[]
	} = {}
) {
	return (async (url, init) => {
		const path = new URL(String(url)).pathname;
		changed.push(path);
		expect(init?.redirect).toBe('error');
		switch (path) {
			case '/v1/session':
				return Response.json({
					valid: true,
					scopes: allowedScopes,
					name: 'reader',
					token_type: 'device',
					capabilities: { row_api: 'v1', replica_sync: false, schema: 'none' },
					enrollmentProfile: { id: source.profile.id, revision: 'a'.repeat(64) }
				});
			case '/v1/cursor':
				return Response.json({
					tables: { widgets: at },
					at_mark: { widgets: n },
					pull_batch: { items: 1, rows: 50 }
				});
			case '/v1/rows/pull':
				return Response.json({ batch: [{ rows, next_cursor: null }] });
			default:
				throw new Error(path);
		}
	}) as typeof fetch;
}
const row = (id: string, title: string, hub_at = mark, deleted_at: Value = null) => ({
	id, title, hub_at, deleted_at
});

test('a cold pull persists rows and a quiet refresh only checks session and cursor', async () => {
	const { driver, sqlite } = fixture();
	const changed: string[] = [];
	await refreshReadOnlyCache(driver, source, hub([row('r1', 'One'), row('r2', 'Two')], { changed }));
	const first = await readCachedRows(driver, 'widgets', 1);
	expect(first.rows.map((r) => r.id)).toEqual(['r1']);
	expect(first.next).toBe('r1');
	expect((await readCachedRows(driver, 'widgets', 1, first.next!)).rows.map((r) => r.id)).toEqual(['r2']);
	expect((await readCacheStatus(driver))?.tables).toEqual(['widgets']);
	await refreshReadOnlyCache(driver, source, hub([], { n: 2, changed }));
	expect(changed).toEqual(['/v1/session','/v1/cursor','/v1/rows/pull','/v1/session','/v1/cursor']);
	sqlite.close();
});

test('delta upserts, tombstones and failed commits retain the previous checkpoint', async () => {
	const { driver, sqlite } = fixture();
	await refreshReadOnlyCache(driver, source, hub([row('r1', 'One'), row('r2', 'Two')]));
	const prior = await readCacheStatus(driver);
	const originalRun = driver.run;
	driver.run = async (sql, params) => {
		if (sql.includes('UPDATE _iris_read_cache')) throw new Error('disk full');
		return originalRun(sql, params);
	};
	const updates = hub([row('r1', '', nextMark, nextMark), row('r2', 'Updated', nextMark)], { at: nextMark });
	await expect(refreshReadOnlyCache(driver, source, updates)).rejects.toThrow('disk full');
	expect(await readCacheStatus(driver)).toEqual(prior);
	expect((await readCachedRows(driver, 'widgets', 50)).rows.map((r) => r.title)).toEqual(['One', 'Two']);
	driver.run = originalRun;
	await refreshReadOnlyCache(driver, source, updates);
	expect((await readCachedRows(driver, 'widgets', 50)).rows.map((r) => r.title)).toEqual(['Updated']);
	sqlite.close();
});

test('unapproved grants and tables fail before row transport', async () => {
	const { driver, sqlite } = fixture();
	const changed: string[] = [];
	await expect(refreshReadOnlyCache(driver, source, hub([], { allowedScopes: ['full'], changed }))).rejects.toThrow();
	expect(changed).toEqual(['/v1/session']);
	await expect(refreshReadOnlyCache(driver, { ...source, tables: { other: ['title'] } }, hub([], { changed }))).rejects.toThrow();
	expect(changed).toEqual(['/v1/session', '/v1/session']);
	expect(await readCacheStatus(driver)).toBeNull();
	sqlite.close();
});

test('cached rows use canonical empty conditions and four-field sorting', async () => {
	const { driver, sqlite } = fixture();
	const projection = { ...source, tables: { widgets: ['title', 'stage', 'rank', 'detail'] } };
	await refreshReadOnlyCache(driver, projection, hub([
		{ ...row('r1', 'Second'), stage: 'open', rank: 4, detail: '' },
		{ ...row('r2', 'First'), stage: 'open', rank: 4, detail: '' },
		{ ...row('r3', 'Excluded'), stage: 'open', rank: 6, detail: 'filled' }
	]));
	const records = await readCachedView(driver, {
		table: 'widgets', columns: ['id', 'title'],
		filters: [{ column: 'detail', op: 'empty' }],
		sort: [
			{ column: 'stage', direction: 'asc' },
			{ column: 'rank', direction: 'desc' },
			{ column: 'detail', direction: 'desc' },
			{ column: 'title', direction: 'asc' }
		]
	}, [
		{ col: 'title', type: 'text' }, { col: 'stage', type: 'text' },
		{ col: 'rank', type: 'number' }, { col: 'detail', type: 'text' }
	]);
	expect(records.map((r) => r.id)).toEqual(['r2', 'r1']);
	await expect(readCachedView(driver, { table: 'other' }, [])).rejects.toThrow('not downloaded');
	await expect(readCachedView(driver, { table: 'widgets', search: 'First' }, [])).rejects.toThrow('index');
	sqlite.close();
});

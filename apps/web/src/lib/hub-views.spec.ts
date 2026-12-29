import { DatabaseSync } from 'node:sqlite';
import { compileView, initCore, type SqlDriver, type Value } from 'iris-core/client';
import { expect, test } from 'vitest';
import { hubViewState, readHubViews, storeHubView } from './hub-views';

async function fixture() {
	const file = new DatabaseSync(':memory:');
	const db: SqlDriver = {
		all: async (sql, params: Value[] = []) => file.prepare(sql).all(...params) as never,
		run: async (sql, params: Value[] = []) =>
			params.length ? Number(file.prepare(sql).run(...params).changes) : (file.exec(sql), 0),
		transaction: (body) => body(),
		readDependencies: async () => ({ tables: ['items'] })
	};
	await initCore(db);
	file.exec(`CREATE TABLE items(id TEXT PRIMARY KEY, title TEXT, done_on TEXT, deleted_at TEXT);
		INSERT INTO items VALUES ('new','New','2026-02-01',NULL);
		CREATE VIEW done AS SELECT id, title, done_on, deleted_at FROM items`);
	const query = compileView({ table: 'done', filters: [{ column: 'title', op: 'not_empty' }] }, [
		{ tbl: 'done', col: 'title', type: 'text' },
		{ tbl: 'done', col: 'done_on', type: 'date' }
	]);
	const titles = async () =>
		(await readHubViews(db).all(query.sql, query.params)).map(({ title }) => title);
	const windowed = () => file.exec("INSERT INTO _core_window(tbl,budget) VALUES ('items',1)");
	return { db, file, titles, windowed };
}
const hubRows = [
	{ id: 'new', title: 'New', done_on: '2026-02-01', deleted_at: null },
	{ id: 'old', title: "Old's", done_on: '2020-02-01', deleted_at: null },
	{ id: 'blank', title: null, done_on: '2020-02-01', deleted_at: null }
];

test('a view over a windowed table reads the rows the hub computed, through its own filters', async () => {
	const { db, titles, windowed } = await fixture();
	expect(await hubViewState(db, 'done')).toEqual({ needed: false, stored: false });
	windowed();
	expect(await hubViewState(db, 'done')).toEqual({ needed: true, stored: false });
	expect(await titles()).toEqual(['New']);
	expect(await storeHubView(db, 'done', hubRows)).toEqual({ changed: true });
	expect(await storeHubView(db, 'done', hubRows)).toEqual({ changed: false });
	expect(await hubViewState(db, 'done')).toEqual({ needed: true, stored: true });
	expect(await titles()).toEqual(['New', "Old's"]);
	expect(await storeHubView(db, 'done', hubRows.slice(0, 1))).toEqual({ changed: true });
	expect(await titles()).toEqual(['New']);
});

test('kept hub rows go away once this device holds the whole table', async () => {
	const { db, file, titles, windowed } = await fixture();
	windowed();
	await storeHubView(db, 'done', hubRows);
	file.exec('DELETE FROM _core_window');
	expect(await hubViewState(db, 'done')).toEqual({ needed: false, stored: false });
	expect(await titles()).toEqual(['New']);
});

test('a malformed hub answer keeps the rows already here', async () => {
	const { db } = await fixture();
	await expect(storeHubView(db, 'done', undefined as never)).rejects.toThrow('Invalid hub view');
	await expect(storeHubView(db, 'done', [{ title: 'x' }])).rejects.toThrow('Invalid hub view');
});

import { qident, syncStatus, type Row, type SqlDriver } from 'iris-core/client';

/** Full rows of SQL views as the hub computed them. Plumbing only: never synced, never logged. */
const STORE = '_iris_hub_views';

async function storedView(db: SqlDriver, view: string) {
	if (!(await db.all('SELECT 1 FROM main.sqlite_master WHERE name=?', [STORE])).length)
		return false;
	return (await db.all(`SELECT 1 FROM ${STORE} WHERE name=?`, [view])).length > 0;
}

/** Runs the core's view queries over the stored hub rows of a view that has them. */
export function readHubViews(db: SqlDriver): SqlDriver {
	return {
		...db,
		async all(sql, params) {
			const source = /FROM "([a-z][a-z0-9_]*)" AS "_view_row"/.exec(sql);
			if (!source || !(await storedView(db, source[1]))) return db.all(sql, params);
			const columns = (await db.all(`PRAGMA main.table_info(${qident(source[1])})`)).map(
				({ name }) => `json_extract(value,'$.${qident(String(name))}') AS ${qident(String(name))}`
			);
			const rows = `FROM (SELECT ${columns.join(',')} FROM json_each((SELECT rows FROM ${STORE} WHERE name='${source[1]}'))) AS "_view_row"`;
			return db.all(
				sql.replace(source[0], () => rows),
				params
			);
		}
	};
}

/** Whether this device lacks rows the view reads, so only the hub can compute all of it.
 * Stored rows of a view this device can compute again are dropped. */
export async function hubViewState(db: SqlDriver, view: string) {
	const stored = await storedView(db, view);
	const reads = await db.readDependencies?.([{ sql: `SELECT * FROM main.${qident(view)}` }], {
		ownedTempTables: []
	});
	if (!reads) return { needed: stored, stored };
	const { skippedTables, windowedTables = [] } = await syncStatus(db);
	const partial = new Set([...skippedTables, ...windowedTables.map(({ table }) => table)]);
	const needed = reads.tables.some((table) => partial.has(table));
	if (stored && !needed) await db.run(`DELETE FROM ${STORE} WHERE name=?`, [view]);
	return { needed, stored: stored && needed };
}

/** The totals the hub last added up for a chart of a table this device holds in part. */
export async function hubTotals(db: SqlDriver, view: string, key: string): Promise<Row[] | null> {
	const name = 'totals:' + view;
	if (!(await storedView(db, name))) return null;
	const [stored] = await db.all(`SELECT rows FROM ${STORE} WHERE name=?`, [name]);
	const totals = JSON.parse(String(stored.rows)) as { key: string; rows: Row[] };
	return totals.key === key ? totals.rows : null;
}

export async function storeHubTotals(db: SqlDriver, view: string, key: string, rows: Row[]) {
	if (!Array.isArray(rows)) throw new Error('Invalid hub totals response.');
	return store(db, 'totals:' + view, JSON.stringify({ key, rows }));
}

export async function storeHubView(db: SqlDriver, view: string, rows: Row[]) {
	if (!Array.isArray(rows) || rows.some((row) => typeof row?.id !== 'string'))
		throw new Error('Invalid hub view response.');
	return store(db, view, JSON.stringify(rows));
}

async function store(db: SqlDriver, name: string, text: string) {
	await db.run(`CREATE TABLE IF NOT EXISTS ${STORE} (name TEXT PRIMARY KEY, rows TEXT NOT NULL)`);
	const changed = await db.run(
		`INSERT INTO ${STORE}(name,rows) VALUES (?,?)
		ON CONFLICT(name) DO UPDATE SET rows=excluded.rows WHERE rows IS NOT excluded.rows`,
		[name, text]
	);
	return { changed: changed > 0 };
}

import {
	compileView,
	createHttpHub,
	qident,
	validateDeviceSession,
	type EnrollmentProfileExpectation,
	type Property,
	type Row,
	type SqlDriver,
	type Value,
	type View
} from 'iris-core/client';
import { pullTables, type PullState } from '../../../../vendor/soma/table-pull.js';
import { sessionRequest, type HubConnection } from './device-enrollment';

export interface ReadOnlySource extends HubConnection {
	profile: EnrollmentProfileExpectation;
	tables: Record<string, string[]>;
}

export interface ReadOnlyCacheStatus {
	tables: string[];
	refreshedAt: string;
}

interface CacheManifest {
	identity: string;
	tables: Record<string, string[]>;
	checkpoint: PullState;
	refreshedAt: string;
}

const metadata = '_iris_read_cache';
const namePattern = /^[a-z][a-z0-9_]*$/;
const fixedColumns = ['id', 'hub_at', 'deleted_at'];

async function readManifest(db: SqlDriver): Promise<CacheManifest | null> {
	const present = await db.all('SELECT name FROM main.sqlite_master WHERE type = ? AND name = ?', [
		'table',
		metadata
	]);
	if (!present.length) return null;
	const [saved] = await db.all(`SELECT manifest FROM ${metadata} WHERE id = 1`);
	return saved ? JSON.parse(String(saved.manifest)) : null;
}

export async function readCacheStatus(db: SqlDriver): Promise<ReadOnlyCacheStatus | null> {
	const manifest = await readManifest(db);
	return manifest
		? { tables: Object.keys(manifest.tables), refreshedAt: manifest.refreshedAt }
		: null;
}

export async function readCachedRows(
	db: SqlDriver,
	table: string,
	limit: number,
	after?: string
): Promise<{ rows: Row[]; next: string | null }> {
	const manifest = await readManifest(db);
	if (!manifest || !Object.hasOwn(manifest.tables, table))
		throw new Error('That table is not downloaded.');
	if (!Number.isInteger(limit) || limit < 1 || limit > 200)
		throw new Error('Read between 1 and 200 cached rows at a time.');
	const predicate = after === undefined ? '' : 'WHERE id > ? ';
	const params = after === undefined ? [limit + 1] : [after, limit + 1];
	const rows = await db.all(
		`SELECT * FROM ${qident(table)} ${predicate}ORDER BY id LIMIT ?`,
		params
	);
	const next = rows.length > limit ? String(rows[limit - 1].id) : null;
	return { rows: rows.slice(0, limit), next };
}

export async function readCachedView(
	db: SqlDriver,
	view: View,
	properties: Property[]
): Promise<Row[]> {
	const manifest = await readManifest(db);
	if (!manifest || !Object.hasOwn(manifest.tables, view.table))
		throw new Error('That table is not downloaded.');
	if (view.search) throw new Error('This cache does not have a text-search index.');
	const columns = manifest.tables[view.table];
	const catalog = properties.filter((property) => columns.includes(property.col));
	const { sql, params } = compileView({ ...view, columns: view.columns ?? columns }, catalog);
	return db.all(sql, params);
}

function sqliteValue(value: unknown): Value {
	if (value === null || typeof value === 'string') return value;
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	if (typeof value === 'boolean') return Number(value);
	throw new Error('Unexpected value in scoped Soma row.');
}

export async function refreshReadOnlyCache(
	db: SqlDriver,
	source: ReadOnlySource,
	send: typeof fetch = fetch
): Promise<ReadOnlyCacheStatus> {
	const endpoint = createHttpHub(source.endpoint, source.token, send).endpoint;
	const scopes = [...source.profile.scopes].sort();
	if (
		!scopes.length ||
		scopes.some(
			(scope) => !/^(tables:read|catalog:read):[a-z][a-z0-9_]*(?::[a-z][a-z0-9_]*)?$/.test(scope)
		)
	) {
		throw new Error('An exact read-only Soma profile is required.');
	}
	const tables = Object.fromEntries(
		Object.entries(source.tables)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([table, columns]) => [table, [...new Set([...fixedColumns, ...columns])].sort()])
	);
	if (!Object.keys(tables).length) throw new Error('Select at least one table.');

	const reply = await sessionRequest(
		{ endpoint, token: source.token },
		'GET',
		AbortSignal.timeout(15_000),
		send
	);
	if (reply.status !== 200) throw new Error('Soma did not accept this read credential.');
	const session = validateDeviceSession(reply.data, { id: source.profile.id, scopes });
	for (const [table, columns] of Object.entries(tables)) {
		if (
			!namePattern.test(table) ||
			table.startsWith('sqlite_') ||
			columns.some((col) => !namePattern.test(col))
		)
			throw new Error('The cache selection contains an invalid name.');
		if (
			!scopes.includes(`tables:read:${table}`) &&
			columns.some((col) => !scopes.includes(`tables:read:${table}:${col}`))
		)
			throw new Error('The Soma profile does not allow this table selection.');
	}

	const identity = JSON.stringify([endpoint, session.enrollmentProfile, tables]);
	const prior = await readManifest(db);
	if (prior && prior.identity !== identity)
		throw new Error('Use a fresh cache for a different Soma profile or table selection.');
	const result = await pullTables({
		endpoint,
		token: source.token,
		tables,
		state: prior?.checkpoint,
		fetch: (url, init) =>
			send(url, {
				...init,
				redirect: 'error',
				credentials: 'omit',
				cache: 'no-store',
				signal: AbortSignal.timeout(30_000)
			})
	});
	const refreshedAt = new Date().toISOString();
	await db.transaction(async () => {
		await db.run(
			`CREATE TABLE IF NOT EXISTS ${metadata} (id INTEGER PRIMARY KEY, manifest TEXT NOT NULL)`
		);
		if (!prior) {
			await db.run(`INSERT INTO ${metadata} (id, manifest) VALUES (1, '')`);
			for (const [table, columns] of Object.entries(tables)) {
				const schema = columns.map((col) =>
					col === 'id' ? 'id TEXT PRIMARY KEY NOT NULL' : qident(col)
				);
				await db.run(`CREATE TABLE ${qident(table)} (${schema.join(', ')}) WITHOUT ROWID`);
			}
		}
		for (const [table, columns] of Object.entries(tables)) {
			const changes = result.changes[table];
			const dest = qident(table);
			if (changes.full) await db.run(`DELETE FROM ${dest}`);
			else for (const id of changes.deleted) await db.run(`DELETE FROM ${dest} WHERE id = ?`, [id]);
			const insert = `INSERT OR REPLACE INTO ${dest} (${columns.map(qident).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
			for (const row of changes.rows) {
				await db.run(
					insert,
					columns.map((column) => sqliteValue(row[column]))
				);
			}
		}
		const manifest: CacheManifest = { identity, tables, checkpoint: result.state, refreshedAt };
		await db.run(`UPDATE ${metadata} SET manifest = ? WHERE id = 1`, [JSON.stringify(manifest)]);
	});
	return { tables: Object.keys(tables), refreshedAt };
}

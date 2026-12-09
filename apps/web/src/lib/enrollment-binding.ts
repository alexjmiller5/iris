import type { SqlDriver } from 'iris-core/client';

/** Host preflight before showing approval or sending session credentials.
 * Sync remains authoritative and rechecks both bindings before its own HTTP.
 */
export async function enrollmentEndpoint(
	db: Pick<SqlDriver, 'all'>,
	endpoint: string
): Promise<string> {
	if ((await hubBindings(db)).some((value) => value !== endpoint))
		throw Error('hub changed; use a fresh replica');
	return endpoint;
}

async function hubBindings(db: Pick<SqlDriver, 'all'>) {
	const rows = await db.all(
		"SELECT value FROM main._core_state WHERE key='hub' UNION ALL SELECT value FROM main._sync_state WHERE key='hub_url'"
	);
	return rows.map(({ value }) => value).filter((value) => value != null && value !== '');
}

export async function boundEnrollmentEndpoint(db: Pick<SqlDriver, 'all'>): Promise<string | null> {
	const bindings = await hubBindings(db);
	const endpoint = bindings[0];
	return typeof endpoint === 'string' && bindings.every((value) => value === endpoint)
		? endpoint
		: null;
}

import type { HubConnection } from './device-enrollment';
import type { SyncProgress, SyncStatus } from 'iris-core/client';

const route = '/api/soma-session';

export async function browserSession(
	method: 'PUT' | 'POST' | 'DELETE',
	connection?: HubConnection
): Promise<{ connection?: HubConnection; expires: number } | null> {
	const response = await fetch(route, {
		method,
		cache: 'no-store',
		credentials: 'same-origin',
		redirect: 'error',
		signal: AbortSignal.timeout(8_000),
		...(connection && {
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(connection)
		})
	});
	if (response.status === 204) return null;
	if (!response.ok) throw new Error('Remembered sign-in is unavailable.');
	const data = (await response.json()) as {
		connection?: Partial<HubConnection>;
		expires?: number;
	} | null;
	const expires = data?.expires;
	if (typeof expires !== 'number' || !Number.isSafeInteger(expires) || expires <= Date.now())
		throw new Error('Invalid saved session.');
	if (method !== 'POST') return { expires };
	const endpoint = data?.connection?.endpoint;
	const token = data?.connection?.token;
	if (typeof endpoint !== 'string' || typeof token !== 'string')
		throw new Error('Invalid saved session.');
	return { expires, connection: { endpoint, token } };
}

export type SyncActivity = { activity: string; table?: string | null } & Partial<
	Pick<SyncProgress, 'tablesDone' | 'tablesTotal' | 'rowsReceived'>
>;

export function workspaceSyncIndicator({
	connected,
	bound,
	online,
	syncing,
	merging,
	progress,
	error,
	snapshot,
	tableTitle
}: {
	connected: boolean;
	bound: boolean;
	online: boolean;
	syncing: boolean;
	/** This round fetches the merged result of edits the last one sent. */
	merging?: boolean;
	progress?: SyncActivity;
	error: string;
	snapshot?: SyncStatus;
	/** The table's title once the catalog is loaded. */
	tableTitle?: (table: string) => string | undefined;
}) {
	const rejected = snapshot?.rejected ?? 0;
	const pending = Math.max(0, (snapshot?.pendingUiEdits ?? 0) - rejected);
	const count = pending === 1 ? '1 change' : pending + ' changes';
	const saved = pending ? count + ' saved on this device.' : '';
	if (!online)
		return {
			tone: 'offline',
			label: 'Offline',
			detail: saved || 'Sync resumes when you’re back online.'
		};
	if (!connected)
		return bound
			? {
					tone: 'reconnect',
					label: 'Reconnect to Soma',
					detail: saved || 'Reconnect to resume syncing.'
				}
			: {
					tone: 'connect',
					label: 'Connect to a hub',
					detail: 'Connect Iris to Soma to sync this workspace.'
				};
	if (rejected) {
		const review = rejected === 1 ? '1 edit needs review.' : rejected + ' edits need review.';
		return {
			tone: 'review',
			label: 'Review edits',
			detail: review + (pending ? ' ' + count + ' queued.' : '')
		};
	}
	// Asking the hub whether anything changed is not a sync: show one once something moves.
	const quiet =
		snapshot?.lastSuccessfulSync &&
		!pending &&
		!merging &&
		!error &&
		!progress?.rowsReceived &&
		progress?.tablesDone === progress?.tablesTotal;
	if (syncing && !quiet) {
		const { activity, table, tablesDone, tablesTotal, rowsReceived } = progress ?? {};
		const name =
			(table && tableTitle?.(table)) ||
			table?.replaceAll('_', ' ').replace(/^./, (initial) => initial.toUpperCase());
		const label = name ? activity + ' ' + name : activity;
		if (tablesDone === undefined || tablesTotal === undefined || rowsReceived === undefined)
			return { tone: 'syncing', label: 'Syncing…', detail: label ?? 'Checking Soma for updates.' };
		const checked = `${tablesDone} of ${tablesTotal} ${tablesTotal === 1 ? 'table' : 'tables'} checked`;
		const rows = rowsReceived.toLocaleString('en-US') + (rowsReceived === 1 ? ' row' : ' rows');
		return {
			tone: 'syncing',
			label: label ?? 'Syncing…',
			detail: checked + '\n' + rows + ' received this sync'
		};
	}
	if (error)
		return { tone: 'error', label: 'Sync issue', detail: saved || 'Iris couldn’t sync with Soma.' };
	if (pending) return { tone: 'queued', label: count + ' queued', detail: saved };
	return { tone: 'clean', label: 'Up to date', detail: 'All changes are synced to Soma.' };
}

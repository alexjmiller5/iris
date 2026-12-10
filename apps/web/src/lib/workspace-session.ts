import type { HubConnection } from './device-enrollment';
import type { SyncStatus } from 'iris-core/client';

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

export function workspaceSyncIndicator({
	connected,
	bound,
	online,
	syncing,
	error,
	snapshot
}: {
	connected: boolean;
	bound: boolean;
	online: boolean;
	syncing: boolean;
	error: string;
	snapshot?: SyncStatus;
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
	if (syncing)
		return {
			tone: 'syncing',
			label: 'Syncing…',
			detail: pending ? 'Sending ' + count + '.' : 'Checking Soma for updates.'
		};
	if (error)
		return { tone: 'error', label: 'Sync issue', detail: saved || 'Iris couldn’t sync with Soma.' };
	if (pending) return { tone: 'queued', label: count + ' queued', detail: saved };
	return { tone: 'clean', label: 'Up to date', detail: 'All changes are synced to Soma.' };
}

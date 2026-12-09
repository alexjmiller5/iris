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

export function workspaceSyncIndicator(
	connected: boolean,
	online: boolean,
	syncing: boolean,
	error: string,
	snapshot?: SyncStatus
) {
	const pending = snapshot?.pendingUiEdits ?? 0;
	const rejected = snapshot?.rejected ?? 0;
	if (rejected)
		return {
			tone: 'error',
			label: rejected + (rejected === 1 ? ' edit rejected' : ' edits rejected')
		};
	if (online && connected && syncing) return { tone: 'syncing', label: 'Syncing…' };
	if (pending)
		return {
			tone: error && online ? 'error' : 'queued',
			label: pending + (pending === 1 ? ' change queued' : ' changes queued')
		};
	if (!online) return { tone: 'offline', label: 'Offline' };
	if (!connected) return { tone: 'offline', label: 'Sync paused' };
	if (error) return { tone: 'error', label: 'Sync issue' };
	return { tone: 'clean', label: 'Up to date' };
}

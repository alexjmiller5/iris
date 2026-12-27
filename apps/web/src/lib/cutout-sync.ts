import type { WorkspaceDatabase } from './database';
import type { HubConnection } from './device-enrollment';
import { ChangeSocket, leadership, SyncScheduler } from './sync-status';

/** Recent rows a huge table keeps on this device: phones hold fewer than Macs. */
export const WINDOW_ROWS = { phone: 5_000, desktop: 20_000 };
function deviceWindowRows() {
	const phone =
		typeof matchMedia === 'function' &&
		matchMedia('(pointer: coarse) and (max-width: 820px)').matches;
	return phone ? WINDOW_ROWS.phone : WINDOW_ROWS.desktop;
}
/** Logs that change far more often than anyone reads them: after the first download
 * they sync only while open. */
export const onDemandTables = ['history', 'provenance'];
const count = (value: unknown, fallback: number) =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;

export function replicaSettings(preference?: {
	maxRows?: number;
	windowRows?: number;
	tables?: object;
}) {
	try {
		const { maxRows, tables } = preference ?? {};
		return {
			windowRows: count(preference?.windowRows, deviceWindowRows()),
			onDemand: onDemandTables,
			maxRows:
				typeof maxRows === 'number' && Number.isSafeInteger(maxRows) && maxRows >= 0
					? maxRows
					: 50_000,
			tables: Object.fromEntries(
				Object.entries(tables ?? {}).filter(
					(entry): entry is [string, boolean] => typeof entry[1] === 'boolean'
				)
			)
		};
	} catch {
		return {
			maxRows: 50_000,
			windowRows: deviceWindowRows(),
			onDemand: onDemandTables,
			tables: {}
		};
	}
}

/** Run the same wake socket and single-visible-tab policy as the local replica. */
export function runReplicaSync(
	database: WorkspaceDatabase,
	connection: HubConnection,
	report: (error: string, syncing: boolean) => void,
	preferences: () => ReturnType<typeof replicaSettings> = replicaSettings
) {
	let leader = false;
	let error = '';
	const online = () => leader && navigator.onLine && document.visibilityState === 'visible';
	const scheduler = new SyncScheduler(
		{
			ready: online,
			async run() {
				try {
					const result = await database.request('sync', { ...connection, ...preferences() });
					error = '';
					// The cursor predates our push. Fetch the authoritative merged rows
					// promptly even when the connection's change signal is down.
					if (result.pushed) scheduler.wake();
				} catch (cause) {
					error = cause instanceof Error ? cause.message : String(cause);
					throw cause;
				}
			}
		},
		() => report(error, scheduler.syncing)
	);
	const socket = new ChangeSocket(connection.endpoint, connection.token, {
		wake: () => scheduler.wake(),
		state: (state) => scheduler.cadence(state === 'reconnecting' ? 2000 : 60_000)
	});
	const lead = leadership(navigator.locks, 'iris:sync-leader:workspace', (on) => {
		leader = on;
		socket.want(online());
		if (on) scheduler.wake();
	});
	const wake = () => {
		lead.want(document.visibilityState === 'visible');
		socket.want(online());
		scheduler.wake();
	};
	const changed = (event: Event) => {
		if ((event as CustomEvent).detail !== 'sync') scheduler.wrote();
	};
	database.addEventListener('change', changed);
	document.addEventListener('visibilitychange', wake);
	window.addEventListener('online', wake);
	window.addEventListener('offline', wake);
	window.addEventListener('focus', wake);
	wake();
	function stop() {
		scheduler.stop();
		socket.want(false);
		lead.want(false);
		database.removeEventListener('change', changed);
		document.removeEventListener('visibilitychange', wake);
		window.removeEventListener('online', wake);
		window.removeEventListener('offline', wake);
		window.removeEventListener('focus', wake);
	}
	return { stop, retry: () => scheduler.wake() };
}

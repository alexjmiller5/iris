import { expect, it } from 'vitest';
import { workspaceSyncIndicator } from './workspace-session';

const connected = { connected: true, bound: true, online: true, syncing: false, error: '' };
const snapshot = { lastSuccessfulSync: null, pendingUiEdits: 3, rejected: 1, skippedTables: [] };

it('shows offline and reconnect while retaining the count of locally saved changes', () => {
	expect(workspaceSyncIndicator({ ...connected, online: false, snapshot })).toMatchObject({
		tone: 'offline',
		label: 'Offline',
		detail: '2 changes saved on this device.'
	});
	expect(workspaceSyncIndicator({ ...connected, connected: false, snapshot })).toMatchObject({
		tone: 'reconnect',
		label: 'Reconnect to Soma',
		detail: '2 changes saved on this device.'
	});
});

it('keeps rejected edits visible during sync and avoids counting them as queued', () => {
	expect(workspaceSyncIndicator({ ...connected, syncing: true, snapshot })).toMatchObject({
		tone: 'review',
		label: 'Review edits',
		detail: '1 edit needs review. 2 changes queued.'
	});
	expect(
		workspaceSyncIndicator({
			...connected,
			snapshot: { ...snapshot, pendingUiEdits: 1, rejected: 0 }
		})
	).toMatchObject({ tone: 'queued', label: '1 change queued' });
});

it('distinguishes setup, progress, retry, and clean states', () => {
	expect(workspaceSyncIndicator({ ...connected, connected: false, bound: false })).toMatchObject({
		tone: 'connect',
		label: 'Connect to a hub'
	});
	expect(workspaceSyncIndicator({ ...connected, syncing: true }).tone).toBe('syncing');
	expect(workspaceSyncIndicator({ ...connected, error: 'hub HTTP 503' }).tone).toBe('error');
	expect(workspaceSyncIndicator(connected).label).toBe('Up to date');
});

it('stays up to date while it only asks the hub whether anything changed', () => {
	const synced = {
		...snapshot,
		lastSuccessfulSync: '2026-01-01T00:00:00.000Z',
		rejected: 0,
		pendingUiEdits: 0
	};
	const checking = { ...connected, syncing: true, snapshot: synced };
	const quiet = { activity: 'Finishing sync', tablesDone: 12, tablesTotal: 12, rowsReceived: 0 };
	expect(workspaceSyncIndicator(checking).tone).toBe('clean');
	expect(workspaceSyncIndicator({ ...checking, progress: quiet }).tone).toBe('clean');
	for (const busy of [
		{ progress: { ...quiet, tablesDone: 11 } },
		{ progress: { ...quiet, rowsReceived: 1 } },
		{ error: 'hub HTTP 503' },
		{ merging: true },
		{ snapshot: { ...synced, pendingUiEdits: 1 } },
		{ snapshot: { ...synced, lastSuccessfulSync: null } }
	])
		expect(workspaceSyncIndicator({ ...checking, ...busy }).tone).toBe('syncing');
});

it('shows the current operation and round totals only during active sync', () => {
	const progress = {
		activity: 'Receiving',
		table: 'project_notes',
		tablesDone: 8,
		tablesTotal: 12,
		rowsReceived: 1240
	};
	const active = { ...connected, syncing: true, progress };
	expect(workspaceSyncIndicator(active)).toEqual({
		tone: 'syncing',
		label: 'Receiving Project notes',
		detail: '8 of 12 tables checked\n1,240 rows received this sync'
	});
	expect(
		workspaceSyncIndicator({
			...active,
			progress: { ...progress, activity: 'Sending', rowsReceived: 1 }
		})
	).toMatchObject({
		label: 'Sending Project notes',
		detail: '8 of 12 tables checked\n1 row received this sync'
	});
	const tableTitle = (id: string) => (id === 'project_notes' ? 'Notes on Projects' : undefined);
	expect(workspaceSyncIndicator({ ...active, tableTitle }).label).toBe(
		'Receiving Notes on Projects'
	);
	expect(workspaceSyncIndicator({ ...active, syncing: false }).label).toBe('Up to date');
	expect(workspaceSyncIndicator({ ...active, online: false }).tone).toBe('offline');
	expect(workspaceSyncIndicator({ ...active, snapshot }).tone).toBe('review');
	expect(
		workspaceSyncIndicator({ ...active, progress: { activity: 'Checking schema' } }).detail
	).toBe('Checking schema');
});

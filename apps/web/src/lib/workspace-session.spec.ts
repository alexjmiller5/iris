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

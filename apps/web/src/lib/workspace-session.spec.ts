import { expect, it } from 'vitest';
import { workspaceSyncIndicator } from './workspace-session';

it('keeps rejected edits out of the sync count without claiming they are up to date', () => {
	const snapshot = { lastSuccessfulSync: null, pendingUiEdits: 1, rejected: 1, skippedTables: [] };
	expect(workspaceSyncIndicator(true, true, false, '', snapshot).label).toBe('Sync paused');
	expect(
		workspaceSyncIndicator(true, true, false, '', { ...snapshot, pendingUiEdits: 2 }).label
	).toBe('1 change queued');
});

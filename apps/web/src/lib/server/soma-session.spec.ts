import { describe, expect, it } from 'vitest';
import { openSession, sealSession, sessionID } from './soma-session';

describe('Soma session records', () => {
	it('can be resumed with only the right cookie and while unexpired', async () => {
		const key = 'ab'.repeat(32);
		const connection = { endpoint: 'https://hub.example.test', token: 'fixture-device-token' };
		const stored = await sealSession(key, connection, 1000);
		expect(JSON.stringify(stored)).not.toContain(connection.token);
		expect(await sessionID(key)).not.toBe(key);
		expect(await openSession(key, stored, 1001)).toEqual(connection);
		expect(await openSession('cd'.repeat(32), stored, 1001)).toBeNull();
		expect(await openSession(key, stored, stored.expires)).toBeNull();
		expect(await openSession(key, { ...stored, expires: stored.expires + 1000 }, 1001)).toBeNull();
	});
});

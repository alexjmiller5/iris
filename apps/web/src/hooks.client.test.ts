import { expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ dev: false }));

it('registers a classic service worker, which is fetched with the Access cookie', async () => {
	const register = vi.fn();
	vi.stubGlobal('navigator', { serviceWorker: { register } });
	await import('./hooks.client.ts');
	expect(register.mock.calls).toEqual([['/service-worker.js']]);
	vi.unstubAllGlobals();
});

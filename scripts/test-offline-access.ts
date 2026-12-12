import { chromium, expect } from '@playwright/test';

// A disposable gate stands in for the Access cookie required by the deployed shell.
const upstream = new URL(process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19621');
if (upstream.hostname !== '127.0.0.1') throw new Error('Use a loopback production build.');
const gate = Bun.serve({
	hostname: '127.0.0.1',
	port: 0,
	async fetch(request) {
		const url = new URL(request.url);
		if (url.pathname === '/sign-in') return new Response('Sign in', { status: 401 });
		if (!request.headers.get('Cookie')?.split(/;\s*/).includes('fixture-access=granted'))
			return Response.redirect(new URL('/sign-in', url), 302);
		const source = new URL(upstream);
		source.pathname = url.pathname;
		source.search = url.search;
		const response = await fetch(source, {
			method: request.method,
			headers: { 'Accept-Encoding': 'identity' },
			redirect: 'manual',
			tls: { rejectUnauthorized: false }
		});
		const headers = new Headers(response.headers);
		for (const name of ['content-encoding', 'content-length', 'transfer-encoding']) headers.delete(name);
		return new Response(await response.arrayBuffer(), { status: response.status, headers });
	}
});
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const context = await browser.newContext();
	await context.addCookies([{ name: 'fixture-access', value: 'granted', url: gate.url.origin }]);
	const page = await context.newPage();
	await page.goto(new URL('/workspace', gate.url).href, { waitUntil: 'domcontentloaded' });
	await expect(page.locator('.iris-workspace')).toHaveAttribute('data-ready', 'true');
	await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', null, {
		timeout: 10_000
	});
	expect(await page.evaluate(async () => {
		const cache = (await caches.keys()).find((key) => key.startsWith('iris-workspace:'))!;
		return (await (await caches.open(cache)).keys()).some((key) => new URL(key.url).pathname.startsWith('/api/'));
	})).toBe(false);
	await page.close();
	await context.setOffline(true);
	const offline = await context.newPage();
	const response = await offline.goto(new URL('/workspace?table=fixture', gate.url).href);
	expect(response?.fromServiceWorker()).toBe(true);
	await expect(offline.locator('.iris-workspace')).toHaveAttribute('data-ready', 'true');
	console.log('A cookie-protected Iris shell reopened offline without caching any API responses.');
} finally {
	await browser.close();
	gate.stop(true);
}

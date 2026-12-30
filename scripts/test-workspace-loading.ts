import { chromium, expect } from '@playwright/test';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
if (new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Use the disposable local workspace.');
type StartupControls = {
	releaseOpen?: () => void;
	releaseSnapshot?: () => void;
	restoreDuringLoading?: boolean;
};
const controls = () => (window as Window & { irisTestStartup: StartupControls }).irisTestStartup;
const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});
try {
	const page = await browser.newPage({ ignoreHTTPSErrors: true });
	await page.clock.install();
	await page.addInitScript(() => {
		const controls: StartupControls = {};
		Object.assign(window, { irisTestStartup: controls });
		void navigator.locks.request(
			'iris:dispatch:iris',
			() => new Promise<void>((resolve) => (controls.releaseOpen = resolve))
		);
		const postMessage = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (...args) {
			if (args[0]?.method === 'snapshot' && !controls.releaseSnapshot) {
				controls.releaseSnapshot = () => Reflect.apply(postMessage, this, args);
				return;
			}
			Reflect.apply(postMessage, this, args);
		};
		const fetch = window.fetch;
		window.fetch = (input, init) => {
			if (input === '/api/soma-session' && init?.method === 'POST')
				controls.restoreDuringLoading =
					controls.restoreDuringLoading || !document.querySelector('.iris-workspace[data-loaded]');
			return fetch(input, init);
		};
	});
	await page.route('**/api/soma-session', (route) => route.fulfill({ status: 204 }));
	let releaseFirstScript!: () => void;
	const firstScriptGate = new Promise<void>((resolve) => {
		releaseFirstScript = resolve;
	});
	await page.route('**/workspace-ui/appearance.js*', async (route) => {
		await firstScriptGate;
		await route.continue();
	});
	let appRequested = false;
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/workspace-ui/app.js') appRequested = true;
	});
	try {
		await page.goto(origin + '/workspace', { waitUntil: 'domcontentloaded' });
		const skeleton = page.locator('#workspace-startup');
		await expect(skeleton).toBeVisible();
		await expect(skeleton.locator('span').first()).toBeVisible();
		await expect(page.getByText(/^Loading workspace/)).toHaveCount(0);
		await expect.poll(() => appRequested, { timeout: 10000 }).toBe(true);
		await expect(page.locator('.iris-workspace')).not.toHaveAttribute('data-ready', 'true');
		await page.clock.fastForward(12000);
		await expect(page.getByRole('button', { name: 'Reload workspace' })).toBeVisible();
	} finally {
		releaseFirstScript();
		await (await page.evaluateHandle(controls)).evaluate((state) => state.releaseOpen?.());
	}
	const startup = await page.evaluateHandle(controls);
	await expect.poll(() => startup.evaluate((state) => Boolean(state.releaseSnapshot))).toBe(true);
	await expect(page.locator('#workspace-startup')).toBeVisible();
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await startup.evaluate((state) => state.releaseSnapshot?.());
	await expect.poll(() => startup.evaluate((state) => state.restoreDuringLoading)).toBe(false);
	await expect(page.getByRole('button', { name: 'Connect to a hub', exact: true })).toBeVisible();
	await expect(page.locator('#workspace-startup')).toBeHidden();
	const workspace = page.getByRole('button', { name: 'Workspace menu', exact: true });
	await expect(workspace).toHaveText('');
	const logo = workspace.locator('img');
	await expect(logo).toHaveAttribute('src', '/favicon.svg');
	await expect
		.poll(() => logo.evaluate((image: HTMLImageElement) => image.naturalWidth))
		.toBeGreaterThan(0);
	await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
	await workspace.press('Enter');
	await expect(page.getByRole('button', { name: 'Connect to Soma', exact: true })).toBeVisible();

	await expect(page.getByRole('button', { name: 'Reload workspace' })).toBeHidden();
} finally {
	await browser.close();
}

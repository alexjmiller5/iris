import { chromium, expect } from '@playwright/test';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
if (new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Use the disposable local workspace.');
const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});
try {
	const page = await browser.newPage({ ignoreHTTPSErrors: true });
	await page.clock.install();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route('**/workspace-ui/app.js*', async (route) => {
		await gate;
		await route.continue();
	});
	try {
		await page.goto(origin + '/workspace', { waitUntil: 'domcontentloaded' });
		const skeleton = page.locator('#workspace-loading');
		await expect(skeleton).toBeVisible();
		await expect(skeleton.locator('span').first()).toBeVisible();
		await expect(page.getByText(/^Loading workspace/)).toHaveCount(0);
		await page.clock.fastForward(12000);
		await expect(page.getByRole('button', { name: 'Reload workspace' })).toBeVisible();
	} finally {
		release();
	}
	await expect(page.getByRole('button', { name: 'Connect to a hub', exact: true })).toBeVisible();
	await expect(page.locator('#workspace-loading')).toBeHidden();
	const workspace = page.getByRole('button', { name: 'Workspace menu', exact: true });
	await expect(workspace).toHaveText('');
	const logo = workspace.locator('img');
	await expect(logo).toHaveAttribute('src', '/favicon.svg');
	await expect
		.poll(() => logo.evaluate((image: HTMLImageElement) => image.naturalWidth))
		.toBeGreaterThan(0);
	await workspace.press('Enter');
	await expect(page.getByRole('button', { name: 'Connect to Soma', exact: true })).toBeVisible();

	await expect(page.getByRole('button', { name: 'Reload workspace' })).toBeHidden();
} finally {
	await browser.close();
}

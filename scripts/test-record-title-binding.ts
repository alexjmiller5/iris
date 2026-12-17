import { chromium, expect } from '@playwright/test';

/** Going Back from one open page to another must never write the first title onto the second. */
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME });
try {
	const page = await browser.newPage();
	const origin = process.env.IRIS_TEST_ORIGIN ?? 'http://127.0.0.1:19628';
	await page.goto(origin + '/workspace');
	await page.waitForFunction(
		() =>
			typeof openLocalTable === 'function' &&
			document.querySelector('#database')?.getAttribute('aria-busy') === 'false'
	);
	await page.evaluate(async () => {
		window.writes = [];
		Object.assign(window.irisWorkspaceBackend, {
			load: async () => ({
				table: 'pages',
				title: 'Pages',
				tables: [{ id: 'pages', title: 'Pages' }],
				columns: [{ id: 'name', label: 'Name', type: 'text' }],
				rows: [
					{ id: 'a', name: 'First page' },
					{ id: 'b', name: 'Second page' }
				],
				options: {},
				views: [{ id: 'all', name: 'All', type: 'table' }],
				activeView: 'All',
				readOnly: false,
				more: false
			}),
			resolveRecordLink: async () => ({ destination: null }),
			recordSyncIssues: async () => [],
			write: async (_table, patch) => void window.writes.push(patch)
		});
		await openLocalTable('pages');
		openRow('a');
		openRow('b');
	});
	const title = page.locator('#peek .record-title');
	await expect(title).toHaveValue('Second page');
	await expect(title).toBeFocused();
	await page.goBack();
	await expect(title).toHaveValue('First page');
	await page.locator('#peek [data-action=close-peek]').click();
	await expect(page.locator('#peek')).toBeHidden();
	expect(await page.evaluate(() => window.writes)).toEqual([]);
	console.log('Back between open pages keeps both titles.');
} finally {
	await browser.close();
}

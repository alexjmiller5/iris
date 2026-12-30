import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME });
try {
	const page = await browser.newPage({ ignoreHTTPSErrors: true });
	const origin = process.env.IRIS_TEST_ORIGIN ?? 'http://127.0.0.1:19628';
	await page.goto(origin + '/workspace');
	await page.waitForFunction(
		() =>
			typeof openLocalTable === 'function' &&
			document.querySelector('#database')?.getAttribute('aria-busy') === 'false'
	);
	await page.evaluate(async () => {
		const tables = [
			{ id: 'input', title: 'Input' },
			{ id: 'report', title: 'Totals', sqlView: true, readOnly: true, sources: ['input'] }
		];
		window.irisWorkspaceBackend.load = async (id) => ({
			table: id,
			title: tables.find((t) => t.id === id)!.title,
			tables,
			columns: [
				{ id: 'name', label: 'Name', type: 'text' },
				{
					id: 'total',
					label: 'Total',
					type: 'number',
					readOnly: true,
					derived: true,
					description: 'Total amount'
				}
			],
			rows: [],
			options: {},
			views: [{ id: 'all', name: 'All', type: 'table' }],
			activeView: 'All',
			readOnly: id === 'report',
			more: false
		});
		await openLocalTable('input');
	});
	const mark = '[data-hint-label="Read only"]';
	const view = '[data-hint-label="SQL view"]';
	await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
	await expect(page.locator('#sidebar ' + mark)).toHaveCount(1);
	await expect(page.locator('#private-pages [data-table]')).toHaveText(['Input']);
	await expect(page.locator('#calculated-pages [data-table]')).toHaveText(['Totals']);
	await expect(page.locator('#calculated-pages ' + view + ' svg[data-icon=table-shortcut]')).toHaveCount(1);
	const calculated = page.getByRole('button', { name: 'Calculated', exact: true });
	await calculated.click();
	await expect(page.locator('#calculated-pages')).toBeHidden();
	await calculated.click();
	await expect(page.locator('#calculated-pages')).toBeVisible();
	await expect(page.locator('th ' + mark)).toHaveCount(1);
	await expect(page.locator('th [data-column-info]')).toHaveCount(1);
	const tip = page.locator('#column-tooltip');
	for (const appearance of ['dark', 'light']) {
		await page.evaluate((theme) => {
			document.documentElement.dataset.appearance = theme;
		}, appearance);
		await page.locator('th ' + mark).hover();
		await expect(tip).toContainText('calculated');
		await page.locator('th [data-column-info]').hover();
		await expect(tip).toContainText('Total amount');
		await page.mouse.move(1, 1);
		await expect(tip).toBeHidden();
	}
	await page.locator('#sidebar [data-table=report]').first().click();
	for (const selector of ['#heading', '#workspace-tabs', '#toolbar .tabs']) {
		await expect(page.locator(selector + ' ' + mark + ' svg[data-icon=pencil-off]')).toHaveCount(1);
	}
	await expect(page.locator('th ' + mark)).toHaveCount(0);
	for (const selector of ['#heading', '#workspace-tabs'])
		await expect(page.locator(selector + ' ' + view)).toHaveCount(1);
	await page.locator('#heading ' + view).hover();
	await expect(tip).toContainText('It holds no data of its own. It reads Input.');
	const links = page.getByRole('button', { name: 'Linked tables' });
	const menu = page.locator('#menu');
	await links.hover();
	await expect(tip).toContainText('Reads from Input.');
	await links.click();
	await expect(links).toHaveAttribute('aria-expanded', 'true');
	await expect(menu).toContainText('Reads from');
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	await expect(links).toHaveAttribute('aria-expanded', 'false');
	await links.click();
	await menu.getByRole('button', { name: 'Input' }).click();
	await expect(page.locator('#heading h1')).toHaveText('Input');
	await expect(page.locator('#heading ' + view)).toHaveCount(0);
	await links.click();
	await expect(menu).toContainText('Used by');
	await menu.getByRole('button', { name: 'Totals' }).click();
	await expect(page.locator('#heading h1')).toHaveText('Totals');
	await page.setViewportSize({ width: 390, height: 720 });
	await page.locator('#heading ' + mark).hover();
	await expect(tip).toContainText('SQL view');
	await expect(tip).toBeInViewport({ ratio: 1 });
} finally {
	await browser.close();
}

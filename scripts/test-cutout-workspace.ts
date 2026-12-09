import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

const origin = 'http://127.0.0.1:19614';
const source = process.argv[2];
if (!source) throw new Error('Provide a Soma checkout for the isolated Worker fixture.');
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views']);
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN scheduled_on TEXT');
hub.db.db.exec(`INSERT INTO catalog_properties (id,tbl,col,label,sort,type)
	VALUES ('widgets.scheduled_on','widgets','scheduled_on','Scheduled on',5,'date');
	UPDATE widgets SET scheduled_on='2027-02-03' WHERE id='fixture-record';
	UPDATE widgets SET scheduled_on='Undated' WHERE id='legacy-record';`);
hub.db.db.exec(`UPDATE catalog_properties
	SET options_sql = 'SELECT ''Dynamic'' AS value UNION ALL SELECT ''Completed'''
	WHERE id = 'widgets.status'`);
hub.db.db.query('INSERT INTO views (id,name,tbl,definition) VALUES (?,?,?,?)').run(
	'fixture-view', 'Ready', 'widgets', JSON.stringify({
		version: 2,
		filters: [{ column: 'status', op: 'eq', value: 'Dynamic' }],
		actions: [{ id: 'complete', label: 'Done!', values: { status: 'Completed' } }],
		layout: [{ kind: 'action', id: 'complete' }, { kind: 'column', id: 'title' }]
	})
);
const cdp = process.env.IRIS_TEST_CDP;
const browser = cdp
	? await chromium.connectOverCDP(cdp)
	: await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
const page = cdp
	? browser.contexts().flatMap((context) => context.pages()).find((page) => new URL(page.url()).origin === origin)
	: await browser.newPage();
if (!page) throw new Error('Open the isolated cutout-smoke page before running through CDP.');
const tab = await page.context().newCDPSession(page);
const setOffline = (offline: boolean) => tab.send('Network.emulateNetworkConditions', {
	offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1
});
try {
	await tab.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.goto(origin);
	await expect(page).toHaveURL(/\/workspace/);
	const connect = page.getByRole('button', { name: 'Connect to a hub', exact: true });
	await expect(connect).toBeVisible();
	await expect(page.locator('.iris-workspace #sidebar')).toBeVisible();
	await expect(page.getByText('Refresh the brand guidelines', { exact: true })).toHaveCount(0);
	await connect.click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	const link = await approval.getAttribute('href');
	if (!link) throw new Error('Approval link missing.');
	expect((await hub.approve(link)).status).toBe(200);
	await page.getByRole('button', { name: 'Widgets', exact: true }).click();
	const row = page.locator('[data-record="fixture-record"]');
	await expect(row).toContainText('Fixture record', { timeout: 45_000 });
	await expect(row.locator('td[data-col="scheduled_on"]')).toHaveText('Feb 3, 2027');
	await expect(page.locator('[data-record="legacy-record"] td[data-col="scheduled_on"]')).toHaveText('Undated');
	const headers = page.locator('#database thead th[data-col]');
	await expect(headers.nth(0)).toHaveText('Done!');
	await expect(headers.nth(1)).toHaveText('Title');
	await expect(headers.filter({ hasText: 'Quantity' }).locator('svg')).toHaveAttribute('data-icon', 'hash');
	await expect(headers.filter({ hasText: 'Tags' }).locator('svg')).toHaveAttribute('data-icon', 'tags');
	const secondRow = page.locator('[data-record="second-record"]');
	await secondRow.getByRole('button', { name: 'Done!', exact: true }).press('Enter');
	await expect(secondRow).toHaveCount(0);
	await expect.poll(() =>
		(hub.db.db.query("SELECT status FROM widgets WHERE id='second-record'").get() as { status: string }).status,
		{ timeout: 20_000 }
	).toBe('Completed');
	const offsets = await row.evaluate((element) =>
		[...element.querySelectorAll<HTMLTableCellElement>('td[data-col]')].map((cell) => {
			const header = element.closest('table')?.querySelector(
				'th[data-col="' + CSS.escape(cell.dataset.col ?? '') + '"]'
			);
			return Math.abs((header?.getBoundingClientRect().left ?? -1000) - cell.getBoundingClientRect().left);
		})
	);
	expect(offsets.length).toBeGreaterThan(1);
	expect(Math.max(...offsets)).toBeLessThan(2);

	if (process.env.IRIS_CUTOUT_SCREENSHOT) await page.screenshot({ path: process.env.IRIS_CUTOUT_SCREENSHOT });
	await setOffline(true);
	expect(await page.evaluate(() => navigator.onLine)).toBe(false);
	const title = row.locator('td[data-col="name"]').getByText('Fixture record', { exact: true });
	await title.click();
	const input = page.locator('input.cell-input');
	await input.fill('Edited in the connected cutout');
	await input.press('Enter');
	await expect(row).toContainText('Edited in the connected cutout');
	const titleOnHub = () => (hub.db.db.query("SELECT title FROM widgets WHERE id='fixture-record'").get() as {
		title: string;
	}).title;
	expect(titleOnHub()).toBe('Fixture record');
	await setOffline(false);
	await expect.poll(titleOnHub, { timeout: 20_000 }).toBe('Edited in the connected cutout');
	await page.reload();
	await expect(row).toContainText('Edited in the connected cutout', { timeout: 20_000 });
	expect(errors).toEqual([]);
	console.log('Iris cutout opened at the normal route, enrolled against Soma, edited offline, synced on reconnect and reopened its replica.');
} finally {
	await setOffline(false);
	await tab.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
	await tab.detach();
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

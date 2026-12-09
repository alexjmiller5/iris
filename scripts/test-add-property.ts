import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { logDDL } from './workspace-regression-hub';

const origin = 'http://127.0.0.1:19617';
const source = process.argv[2];
if (!source) throw new Error('Provide a Soma checkout to run the isolated Worker fixture.');
const hub = await enrollmentHub(source, origin);
logDDL(hub.db, `CREATE TABLE catalog_log (
	id TEXT PRIMARY KEY, tbl TEXT, row_id TEXT, action TEXT, payload TEXT,
	created_at TEXT, updated_at TEXT, deleted_at TEXT, hub_at TEXT
)`);
const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});
try {
	const page = await browser.newPage();
	await page.goto(origin + '/workspace');
	await page.getByRole('button', { name: 'Connect to a hub', exact: true }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	await expect(page.locator('[data-record="fixture-record"]')).toBeVisible({ timeout: 45_000 });
	const add = page.getByRole('button', { name: 'Add property', exact: true });
	await expect(add).toBeEnabled();
	await add.click();
	const panel = page.getByRole('dialog', { name: 'Add property' });
	await expect(panel.getByLabel('Name', { exact: true })).toBeFocused();
	await panel.getByLabel('Name', { exact: true }).fill('Review effort');
	await panel.getByLabel('Type', { exact: true }).selectOption('number');
	await panel.getByRole('button', { name: 'Add column' }).click();
	await expect(page.getByRole('button', { name: 'Review effort column' })).toBeVisible();
	const getProperty = () => hub.db.db.query(
		"SELECT col,type FROM catalog_properties WHERE tbl='widgets' AND label='Review effort'"
	).get() as {col:string;type:string} | null;
	await expect.poll(getProperty, { timeout: 20_000 }).toMatchObject({ type: 'number' });
	const property = getProperty()!;
	expect(hub.db.db.query('SELECT name,type FROM pragma_table_info(?) WHERE name=?').get('widgets', property.col))
		.toMatchObject({ name: property.col, type: 'REAL' });
	const row = page.locator('[data-record="fixture-record"]');
	await row.getByRole('button', { name: 'Review effort for Fixture record' }).click();
	await page.locator('input.cell-input').fill('12.5');
	await page.locator('input.cell-input').press('Enter');
	await expect.poll(() => hub.db.db.query('SELECT "' + property.col + '" AS value FROM widgets WHERE id=?').get('fixture-record'), { timeout: 20_000 }).toEqual({value: 12.5});
	await add.click();
	await page.keyboard.press('Escape');
	await expect(panel).not.toBeVisible();
	await add.click();
	await panel.getByLabel('Name', { exact: true }).fill('review effort');
	await panel.getByRole('button', { name: 'Add column' }).click();
	await expect(panel.getByRole('alert')).toHaveText('A property with this name already exists.');
	await panel.getByLabel('Name', { exact: true }).fill('Review stage');
	await panel.getByLabel('Type', { exact: true }).selectOption('select');
	await panel.getByRole('button', { name: 'Add column' }).click();
	await expect(panel.getByRole('alert')).toHaveText('Enter at least one option.');
	await panel.getByLabel('Options', { exact: true }).fill('Queued\nReleased');
	await panel.getByRole('button', { name: 'Add column' }).click();
	await expect(page.getByRole('button', { name: 'Review stage column' })).toBeVisible();
	await expect.poll(() => hub.db.db.query(
		"SELECT options FROM catalog_properties WHERE tbl='widgets' AND label='Review stage'"
	).get(), { timeout: 20_000 }).toEqual({ options: JSON.stringify([{v:'Queued',sort:0},{v:'Released',sort:1}]) });
	await page.reload();
	await expect(page.getByRole('button', { name: 'Review effort column' })).toBeVisible();
	await expect(row).toContainText('12.5');
	await expect(page.locator('#database th[data-col]').last()).toHaveText('Review stage');
	console.log('Add property creates a synced Soma column and its catalog entry. Values survive reload.');
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

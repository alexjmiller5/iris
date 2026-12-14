import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { logDDL } from './workspace-regression-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'http://127.0.0.1:19628';
const source = process.argv[2];
if (!source || new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Provide a Soma checkout and use the disposable loopback workspace.');
const hub = await enrollmentHub(source, origin);
logDDL(hub.db, `CREATE TABLE projects_fixture (
	id TEXT PRIMARY KEY NOT NULL, title TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, hub_at TEXT
)`);
hub.db.db.exec(`
	INSERT INTO catalog_tables(id,kind,display) VALUES ('projects_fixture','table','title');
	INSERT INTO catalog_properties(id,tbl,col,type) VALUES
		('projects_fixture.title','projects_fixture','title','text');
`);

const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const page = await browser.newPage({ ignoreHTTPSErrors: true });
	await page.goto(origin + '/workspace');
	await page.locator('#workspace-sync').click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	const sidebar = page.getByRole('complementary', { name: 'Workspace' });
	const widgets = sidebar.getByRole('button', { name: 'Widgets', exact: true });
	const projects = sidebar.getByRole('button', { name: 'Projects fixture', exact: true });
	await widgets.click({ timeout: 45_000 });
	const tabs = page.getByRole('tablist', { name: 'Workspace tabs' });
	const heading = page.locator('#heading h1');
	const active = () => tabs.getByRole('tab', { selected: true });

	await expect(active(), 'opening the table names the initial tab').toHaveText('Widgets');
	await page.keyboard.press('Meta+t');
	await expect(tabs.getByRole('tab')).toHaveCount(2);
	await expect(page.locator('#workspace-search')).toBeVisible();
	await page.keyboard.press('Escape');
	await projects.click();
	await expect(active(), 'the second tab follows table navigation').toHaveText('Projects fixture');

	await page.keyboard.press('Meta+Shift+BracketRight');
	await expect(active(), 'cycling right wraps to the first tab').toHaveText('Widgets');
	await expect(heading).toHaveText('Widgets');
	await page.keyboard.press('Meta+Shift+BracketLeft');
	await expect(heading).toHaveText('Projects fixture');

	await page.keyboard.press('Meta+BracketLeft');
	await expect(active(), 'Back follows the second tab’s own history').toHaveText('Widgets');
	await expect(heading).toHaveText('Widgets');
	await page.keyboard.press('Meta+BracketRight');
	await expect(heading).toHaveText('Projects fixture');

	await page.getByRole('button', { name: 'Close tab: Projects fixture', exact: true }).click();
	await expect(tabs.getByRole('tab')).toHaveCount(1);
	await expect(heading).toHaveText('Widgets');
	await page.keyboard.press('Meta+Shift+t');
	await expect(tabs.getByRole('tab')).toHaveCount(2);
	await expect(heading).toHaveText('Projects fixture');
	await page.keyboard.press('Meta+BracketLeft');
	await expect(heading).toHaveText('Widgets');
	await page.keyboard.press('Meta+BracketRight');
	await expect(heading).toHaveText('Projects fixture');

	await tabs.getByRole('tab', { name: 'Widgets', exact: true }).click();
	await expect(heading).toHaveText('Widgets');
	await page.getByRole('button', { name: 'Close tab: Projects fixture', exact: true }).click();
	await page.getByRole('button', { name: 'Page menu', exact: true }).click();
	await page.getByRole('button', { name: 'Reopen closed tab', exact: true }).click();
	await expect(heading).toHaveText('Projects fixture');

	console.log('Workspace tabs keep independent destinations and restore the closed tab with its history.');
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

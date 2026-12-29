import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'http://127.0.0.1:19628';
const source = process.argv[2];
if (!source || new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Provide a Soma checkout and use the disposable loopback workspace.');

const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views']);
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN due_date TEXT');
hub.db.db.exec(`
	INSERT INTO catalog_properties(id,tbl,col,type)
	VALUES ('widgets.due_date','widgets','due_date','date');
	WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<60)
	INSERT INTO widgets(id,title,due_date) SELECT 'w'||n,'Widget '||n,'2000-01-01' FROM nums;
	INSERT INTO views(id,name,tbl,definition) VALUES
		('due-widgets','Due','widgets','{"version":2,"filters":[{"column":"due_date","op":"lte","relative":"today"}],"timeZone":"America/New_York"}'),
		('all-widgets','Everything','widgets','{"version":2}');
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

	await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click({ timeout: 45_000 });
	await page.getByRole('complementary', { name: 'Workspace' })
		.getByRole('button', { name: 'Widgets', exact: true }).click({ timeout: 45_000 });
	const viewTabs = page.getByRole('tablist', { name: 'Database views' });
	const due = viewTabs.getByRole('tab', { name: 'Due', exact: true });
	await due.click();
	await expect(due).toHaveAttribute('aria-selected', 'true');
	const grid = page.locator('#database');
	await expect(grid.locator('[data-record]')).toHaveCount(60);

	for (const width of [1280, 800, 390]) {
		await page.setViewportSize({ width, height: 800 });
		const gap = await grid.evaluate(el => {
			const main = el.closest('main')!;
			return main.getBoundingClientRect().left + main.clientWidth - el.getBoundingClientRect().right;
		});
		// A wide table runs past the pane, which scrolls it.
		expect(gap, `Table right edge at ${width}px`).toBeLessThan(1);
	}
	await page.setViewportSize({ width: 1280, height: 800 });

	await grid.getByRole('button', { name: 'New page' }).click();
	const input = grid.getByRole('textbox', { name: 'New page title' });
	await input.fill('Inline fixture');
	await page.locator('#iris-workspace-main').evaluate(el => { el.scrollTop = el.scrollHeight; });
	const position = () => page.locator('#iris-workspace-main').evaluate(el => el.scrollTop);
	const before = await position();
	expect(before).toBeGreaterThan(500);
	await input.press('Enter');
	const created = grid.getByRole('row').filter({ hasText: 'Inline fixture' });
	await expect(created).toBeVisible();
	expect(await position()).toBe(before);
	const rowId = (await created.getAttribute('data-record'))!;

	async function refresh() {
		await page.evaluate(() => window.irisWorkspaceRefresh());
		await expect(grid).toHaveAttribute('aria-busy', 'false');
	}
	await refresh();
	expect(await position()).toBe(before);
	await expect(created, 'The saved row stays visible through a refresh before it has a due date').toBeVisible();

	await page.evaluate(({ rowId }) => window.irisWorkspaceBackend.write('widgets', { id: rowId, due_date: '2026-01-01' }), { rowId });
	await refresh();
	await expect(created).toHaveCount(1);
	expect(await position()).toBe(before);
	await page.evaluate(({ rowId }) => window.irisWorkspaceBackend.write('widgets', { id: rowId, due_date: null }), { rowId });
	await refresh();
	await expect(created, 'Once the row joined the saved view it follows the filter normally').toHaveCount(0);
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

// A grouped table: grouped by month from the Group menu, with totals over every
// row, groups that open and stay open, a second level, own SQL and search.
//   cd apps/web && bunx wrangler dev --local --local-protocol https --port 19623
//   IRIS_CHROME=/path/to/chrome bun scripts/test-grouped-table.ts <soma-checkout>
// IRIS_TEST_SHOTS=<dir> keeps light, dark and phone screenshots.
const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
const source = process.argv[2];
if (!source || new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Provide a Soma checkout and use the disposable loopback workspace.');
const shots = process.env.IRIS_TEST_SHOTS;
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views', 'view-defaults']);
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN made TEXT');
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN kind TEXT');
// 450 dated rows over three months, so one group holds more than a page, and one undated row.
hub.db.db.exec(`INSERT INTO catalog_properties(id,tbl,col,label,sort,type,options)
	VALUES ('widgets.made','widgets','made','Made',5,'date',NULL),
	('widgets.kind','widgets','kind','Kind',6,'select','[{"v":"Small"},{"v":"Large"}]');
	INSERT INTO views(id,tbl,name,definition) VALUES ('all','widgets','All','{"version":2}');
	DELETE FROM widgets;
	WITH RECURSIVE sample(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sample WHERE n<450)
	INSERT INTO widgets(id,title,quantity,made,kind) SELECT printf('sample-%04d',n),printf('Sample %04d',n),2,
		CASE WHEN n<=100 THEN '2026-01-15' WHEN n<=300 THEN '2026-02-15' ELSE '2026-04-15' END,
		CASE WHEN n%2 THEN 'Small' ELSE 'Large' END FROM sample;
	INSERT INTO widgets(id,title,quantity) VALUES ('undated','Undated sample',5)`);

const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});
try {
	const page = await browser.newPage({
		viewport: { width: 1280, height: 900 },
		ignoreHTTPSErrors: true,
		timezoneId: 'America/New_York'
	});
	const failures: string[] = [];
	// The local server's certificate keeps the service worker out.
	page.on('pageerror', ({ message }) => {
		if (!message.includes('ServiceWorker')) failures.push(message);
	});
	await page.goto(origin + '/workspace');
	await page.locator('#workspace-sync').click();
	await page
		.locator('#workspace-sync-panel')
		.getByRole('button', { name: 'Connect to a hub' })
		.click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	await page
		.getByRole('button', { name: 'Expand sidebar', exact: true })
		.click({ timeout: 45_000 });
	await page
		.getByRole('complementary', { name: 'Workspace' })
		.getByRole('button', { name: 'Widgets', exact: true })
		.click();
	const rows = page.locator('#database tr[data-record]');
	await expect(rows.first()).toBeVisible({ timeout: 45_000 });

	const menu = page.locator('#menu');
	const options = page.locator('#toolbar [data-action=group]');
	const groups = page.locator('#database .group-row');
	const group = (name: string) => groups.filter({ hasText: name });
	const definition = () =>
		JSON.parse(
			(
				hub.db.db.query("SELECT definition FROM views WHERE id='all'").get() as {
					definition: string;
				}
			).definition
		).presentation?.grouping;
	const choose = async (...names: (string | RegExp)[]) => {
		for (const name of names)
			await menu.getByRole('button', { name, exact: typeof name === 'string' }).click();
	};

	await options.click();
	await choose(/^Choose a column or SQL/, 'Made');
	await expect(groups).toHaveCount(4);
	// The newest group starts open; its rows push the other groups down.
	const toggle = (name: string) => group(name).locator('.group-toggle');
	await expect(toggle('April 2026')).toHaveAttribute('aria-expanded', 'true');
	await page.keyboard.press('Escape');
	await toggle('April 2026').click();
	await expect(rows).toHaveCount(0);
	await expect(groups.locator('.group-label')).toHaveText([
		'April 2026',
		'February 2026',
		'January 2026',
		'No value'
	]);
	await options.click();
	await choose(/^Made by month/);
	await expect(menu.getByRole('button', { name: 'Month', exact: true })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	await choose('Group by', /^Add a total/, 'Quantity', 'Sum');
	await expect(group('February 2026').locator('[data-col]', { hasText: '400' })).toBeVisible();
	await choose(/^Add a total/, 'Title', 'List of values');
	await expect(group('January 2026')).toContainText('Sample 0001');
	await expect.poll(definition, { timeout: 20_000 }).toEqual({
		levels: [{ column: 'made', bucket: 'month', order: { direction: 'desc' } }],
		totals: [
			{ column: 'quantity', show: 'sum' },
			{ column: 'title', show: 'list' }
		]
	});
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	await expect(page.locator('#database .count')).toHaveText('Count 451');
	console.log('PASS: grouping by month saves, totals cover every row');

	// Groups open one by one and stay open.
	await group('February 2026').locator('.group-toggle').click();
	await expect(rows.first()).toContainText('Sample');
	await expect(group('February 2026').locator('.group-toggle')).toBeFocused();
	expect(await rows.count()).toBe(100);
	await page.locator('#database .group-more').scrollIntoViewIfNeeded();
	await expect(rows).toHaveCount(200, { timeout: 20_000 });
	await expect(page.locator('#database .group-more')).toHaveCount(0);
	await page.reload();
	await expect(group('February 2026').locator('.group-toggle')).toHaveAttribute(
		'aria-expanded',
		'true',
		{ timeout: 30_000 }
	);
	await expect(group('April 2026').locator('.group-toggle')).toHaveAttribute(
		'aria-expanded',
		'false'
	);
	await expect(page.locator('#database tr[data-record] .group-value').first()).toHaveText(
		'Feb 15, 2026'
	);
	console.log('PASS: groups open, load the rest on scroll and stay open after a reload');

	// Rows in a group are the real rows: editing one moves the total.
	const quantity = rows.first().locator('[data-field=quantity]');
	await quantity.click();
	await page.locator('#database .cell-input').fill('12');
	await page.keyboard.press('Enter');
	await expect(group('February 2026')).toContainText('410', {
		timeout: 20_000
	});
	console.log('PASS: editing a row in a group updates its total');

	// Search narrows rows and totals together.
	await page.locator('#toolbar [data-action=search]').click();
	await page.locator('#query').fill('Sample 0001');
	await expect(groups).toHaveCount(1);
	await expect(group('January 2026').locator('.group-count')).toHaveText('1');
	await page.locator('#query').fill('');
	await expect(groups).toHaveCount(4);

	// A second level, then a mistake in SQL, which changes nothing that was saved.
	await options.click();
	await choose(/^Group inside each group/, 'Kind', 'Group inside');
	const inner = page.locator('#database .group-row').filter({ hasText: 'Large' });
	await expect(inner.locator('.group-count')).toHaveText('100');
	await expect.poll(() => definition()?.levels.length, { timeout: 20_000 }).toBe(2);
	await choose(/^Kind/, /^Column/, /^Your own SQL/);
	const sql = menu.locator('.group-sql');
	await sql.fill('quantity > (select 1)');
	await menu.getByRole('button', { name: 'Use this SQL' }).click();
	await expect(menu.getByRole('alert')).toBeVisible();
	await expect(menu.getByRole('alert')).toContainText('select');
	if (shots) await page.screenshot({ path: `${shots}/grouped-sql-error.png` });
	expect(definition().levels[1]).toMatchObject({ column: 'kind' });
	await sql.fill('');
	await menu.getByRole('button', { name: /^quantity$/i }).click();
	await expect(sql).toHaveValue('quantity');
	await sql.fill("case when quantity > 10 then 'Big' else 'Usual' end");
	await menu.getByLabel('Heading').fill('Size');
	await sql.press('Control+Enter');
	await expect(menu.getByRole('button', { name: 'Remove this level' })).toBeVisible();
	await expect
		.poll(() => definition()?.levels[1], { timeout: 20_000 })
		.toMatchObject({
			label: 'Size',
			sql: "case when quantity > 10 then 'Big' else 'Usual' end"
		});
	await page.keyboard.press('Escape');
	await expect(page.locator('#database .group-row').filter({ hasText: 'Big' })).toHaveCount(1);
	console.log('PASS: a second level, own SQL, and a mistake that saves nothing');

	if (shots) {
		await options.click();
		await page.waitForTimeout(300);
		await page.screenshot({ path: `${shots}/grouped-menu-light.png` });
		await page.keyboard.press('Escape');
		await page.screenshot({ path: `${shots}/grouped-light.png` });
		await page.emulateMedia({ colorScheme: 'dark' });
		await options.click();
		await page.waitForTimeout(300);
		await page.screenshot({ path: `${shots}/grouped-menu-dark.png` });
		await page.keyboard.press('Escape');
	}
	await page.setViewportSize({ width: 390, height: 844 });
	await page.reload();
	await expect(groups.first()).toBeVisible({ timeout: 30_000 });
	await group('February 2026').locator('.group-toggle').click();
	await expect(group('February 2026').locator('.group-toggle')).toHaveAttribute(
		'aria-expanded',
		'false'
	);
	await group('February 2026').locator('.group-toggle').click();
	await expect(group('Usual').first()).toBeVisible();
	await group('Usual').first().locator('.group-toggle').click();
	await expect(rows.first()).toBeVisible();
	if (shots) {
		await page.screenshot({ path: `${shots}/grouped-phone-dark.png` });
		await page.emulateMedia({ colorScheme: 'light' });
		await options.click();
		await page.waitForTimeout(300);
		await page.screenshot({ path: `${shots}/grouped-phone-menu.png` });
		await page.keyboard.press('Escape');
		await page.screenshot({ path: `${shots}/grouped-phone-light.png` });
	}
	await page.setViewportSize({ width: 1280, height: 900 });

	await options.click();
	await choose('Stop grouping');
	await expect(groups).toHaveCount(0);
	await expect(rows.first()).toBeVisible();
	await expect.poll(definition, { timeout: 20_000 }).toBeUndefined();
	expect(failures).toEqual([]);
	console.log('PASS: the phone layout works and grouping stops cleanly');
} finally {
	await browser.close().catch(() => {});
	hub.server.stop(true);
}

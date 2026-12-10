import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
const source = process.argv[2];
if (!source) throw new Error('Provide a Soma checkout for the isolated fixture.');
const hub = await enrollmentHub(source, origin);
hub.db.db.exec(`
	UPDATE catalog_properties SET description='A synthetic property description.' WHERE id='widgets.body';
	WITH RECURSIVE sample(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sample WHERE n<1005)
	INSERT INTO widgets(id,title) SELECT printf('sample-%04d',n),printf('Sample %04d',n) FROM sample;
`);
hub.db.db.query(`INSERT INTO catalog_rules(id,scope,tbl,kind,text,sql,enforce)
	VALUES ('fixture-quantity','table','widgets','invariant',?,?,1)`)
	.run('Quantity must be zero or more.', 'SELECT id FROM changed WHERE quantity<0');
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true, colorScheme: 'dark' });
	await page.goto(origin + '/workspace');
	await page.getByRole('button', { name: 'Connect to a hub', exact: true }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	const rows = page.locator('#database tbody tr[data-record]');
	const footer = page.locator('#database .footer-new');
	const count = page.locator('#database .count');
	const main = page.locator('#iris-workspace-main');
	await expect(rows.first()).toBeVisible({ timeout: 45_000 });
	expect(await rows.count()).toBe(500);
	await expect(footer).toHaveCount(0);
	await expect(count).toHaveCount(0);

	const header = page.getByRole('button', { name: 'Body column', exact: true });
	const info = header.locator('[data-column-info]');
	const tip = page.locator('#column-tooltip');
	await info.hover();
	await expect(tip).toBeVisible();
	await header.locator('.column-label').hover();
	await expect(tip).toBeHidden();
	await info.hover();
	await expect(tip).toBeVisible();
	await page.getByRole('heading', { name: 'Widgets', exact: true }).hover();
	await expect(tip).toBeHidden();

	async function approachBottom() {
		return main.evaluate((element) => {
			element.scrollTop = element.scrollHeight - element.clientHeight - 300;
			return element.scrollTop;
		});
	}
	const favorite = page.getByRole('button', { name: 'Add to favorites', exact: true });
	const unfilled = favorite.locator('svg path');
	await expect(unfilled).toHaveCSS('fill', 'none');
	const gold = 'rgb(234, 196, 110)';
	await expect(unfilled).toHaveCSS('stroke', gold);
	await favorite.click();
	const filled = page.getByRole('button', { name: 'Remove from favorites', exact: true }).locator('svg path');
	await expect(filled).toHaveCSS('stroke', gold);
	await expect(filled).toHaveCSS('fill', gold);
	await filled.click();
	await expect(unfilled).toHaveCSS('fill', 'none');
	await expect(unfilled).toHaveCSS('stroke', gold);

	await rows.first().getByRole('button', { name: 'Quantity for Fixture record', exact: true }).click();
	const quantity = rows.first().getByRole('spinbutton', { name: 'Quantity', exact: true });
	await quantity.fill('-1');
	await quantity.press('Enter');
	await expect(quantity).toHaveAttribute('aria-invalid', 'true');
	await expect(page.locator('#cell-notice')).toContainText('Quantity must be zero or more.');
	await expect(quantity).toHaveValue('-1');
	await quantity.press('Escape');

	const firstScroll = await approachBottom();
	await expect(rows).toHaveCount(1000);
	expect(Math.abs((await main.evaluate((element) => element.scrollTop)) - firstScroll)).toBeLessThan(3);
	await expect(footer).toHaveCount(0);
	await approachBottom();
	await expect(rows).toHaveCount(1008);
	const ids = await rows.evaluateAll((elements) => elements.map((row) => row.getAttribute('data-record')));
	expect(new Set(ids).size).toBe(1008);
	await expect(count).toHaveText('Count 1008');
	await expect(footer).toHaveCount(1);
	await expect(page.getByRole('button', { name: 'Load more', exact: true })).toHaveCount(0);
	console.log('500 initial rows, automatic continuation, final footer, scroll position, and tooltip verified.');
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

// A view that extends a table lends it read-only columns: they show beside the
// table's own, sort before pagination, and refuse edits.
//   cd apps/web && bunx wrangler dev --local --local-protocol https --port 19623
//   IRIS_CHROME=/path/to/chrome bun scripts/test-view-columns.ts <soma-checkout>
const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
const source = process.argv[2];
if (!source || new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Provide a Soma checkout and use the disposable loopback workspace.');
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views', 'view-defaults']);
logDDL(hub.db, 'ALTER TABLE catalog_tables ADD COLUMN extends TEXT');
logDDL(
	hub.db,
	'CREATE VIEW widget_stats AS SELECT id, quantity * 2 AS doubled, deleted_at FROM widgets'
);
hub.db.db.exec(`INSERT INTO catalog_tables(id,kind,extends) VALUES ('widget_stats','table','widgets');
	INSERT INTO catalog_properties(id,tbl,col,label,sort,type)
	VALUES ('widget_stats.doubled','widget_stats','doubled','Doubled',9,'int');
	UPDATE widgets SET quantity=7 WHERE id='fixture-record';
	UPDATE widgets SET quantity=3 WHERE id='second-record';
	UPDATE widgets SET quantity=50 WHERE id='legacy-record'`);

const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const page = await browser.newPage({
		viewport: { width: 1600, height: 900 },
		ignoreHTTPSErrors: true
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

	const cell = (record: string) =>
		page.locator(`#database tr[data-record="${record}"] td[data-col="doubled"]`);
	await expect(cell('fixture-record')).toHaveText('14', { timeout: 45_000 });
	await expect(cell('second-record')).toHaveText('6');
	console.log('PASS: the view column shows beside the table rows');

	await expect(cell('fixture-record').locator('button:enabled')).toHaveCount(0);
	console.log('PASS: the view column is read-only');

	await page.getByRole('button', { name: 'Doubled column', exact: true }).click();
	await page.locator('#menu').getByRole('button', { name: 'Sort descending' }).click();
	const order = () =>
		page
			.locator('#database tr[data-record]')
			.evaluateAll((rows) =>
				rows
					.map((row) => row.getAttribute('data-record'))
					.filter((id) => ['fixture-record', 'second-record', 'legacy-record'].includes(id!))
			);
	await expect.poll(order, { timeout: 20_000 }).toEqual(['legacy-record', 'fixture-record', 'second-record']);
	await page.getByRole('button', { name: 'Doubled column', exact: true }).click();
	await page.locator('#menu').getByRole('button', { name: 'Sort ascending' }).click();
	await expect.poll(order, { timeout: 20_000 }).toEqual(['second-record', 'fixture-record', 'legacy-record']);
	console.log('PASS: the table sorts by the view column');
} finally {
	await browser.close().catch(() => {});
	hub.server.stop(true);
}

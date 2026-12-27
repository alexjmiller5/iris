import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

// A chart saved view: created from the New view dialog, it loads every row of
// the view and draws the chosen measure per bucket.
//   cd apps/web && bunx wrangler dev --local --local-protocol https --port 19623
//   IRIS_CHROME=/path/to/chrome bun scripts/test-chart-view.ts <soma-checkout>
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
// 450 rows over three months: more than one page, so the chart must load the rest.
hub.db.db.exec(`INSERT INTO catalog_properties(id,tbl,col,label,sort,type,options)
	VALUES ('widgets.made','widgets','made','Made',5,'date',NULL),
	('widgets.kind','widgets','kind','Kind',6,'select','[{"v":"Small"},{"v":"Large"}]');
	DELETE FROM widgets;
	WITH RECURSIVE sample(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sample WHERE n<450)
	INSERT INTO widgets(id,title,quantity,made,kind) SELECT printf('sample-%04d',n),printf('Sample %04d',n),2,
		CASE WHEN n<=100 THEN '2026-01-15' WHEN n<=300 THEN '2026-02-15' ELSE '2026-04-15' END,
		CASE WHEN n%2 THEN 'Small' ELSE 'Large' END FROM sample`);

const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const page = await browser.newPage({
		viewport: { width: 1280, height: 900 },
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
	await expect(page.locator('#database tr[data-record]').first()).toBeVisible({ timeout: 45_000 });

	await page.getByRole('button', { name: 'Add a view', exact: true }).click();
	const dialog = page.locator('#add-view-dialog');
	await dialog.getByLabel('Name').fill('Quantity by month');
	await dialog.getByLabel('Layout').selectOption('chart');
	await dialog.getByLabel('Horizontal axis').selectOption({ label: 'Made' });
	await expect(dialog.getByLabel('Group dates by')).toHaveValue('month');
	await expect(dialog.getByLabel('Number property')).toBeHidden();
	await dialog.getByLabel('Show').selectOption('sum');
	await dialog.getByLabel('Number property').selectOption({ label: 'Quantity' });
	await dialog.getByLabel('Split by').selectOption({ label: 'Kind' });
	await dialog.getByRole('button', { name: 'Create view', exact: true }).click();

	const note = page.locator('#database .chart-note');
	await expect(note).toHaveText('Sum of Quantity by Made · Total 900 · 225 per month', { timeout: 30_000 });
	const drawn = () =>
		page.locator('#database canvas').evaluate((canvas) => {
			const pixels = (canvas as HTMLCanvasElement)
				.getContext('2d')!
				.getImageData(0, 0, (canvas as HTMLCanvasElement).width, (canvas as HTMLCanvasElement).height).data;
			let inked = 0;
			for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) inked++;
			return inked;
		});
	await expect.poll(drawn, { timeout: 15_000 }).toBeGreaterThan(5000);
	await expect(page.locator('#database canvas')).toHaveAttribute(
		'aria-label',
		'Sum of Quantity by Made'
	);
	await expect(page.getByRole('tab', { name: 'Quantity by month', exact: true })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	const saved = hub.db.db.query("SELECT definition FROM views WHERE name='Quantity by month'");
	await expect
		.poll(() => JSON.parse((saved.get() as { definition: string } | null)?.definition ?? '{}'), {
			timeout: 20_000
		})
		.toMatchObject({
			presentation: {
				kind: 'chart',
				xColumn: 'made',
				bucket: 'month',
				measure: 'sum',
				valueColumn: 'quantity',
				seriesColumn: 'kind',
				chartKind: 'bar'
			}
		});
	console.log('PASS: a chart view saves its settings, loads every row and draws');

	const presentation = () =>
		JSON.parse((saved.get() as { definition: string } | null)?.definition ?? '{}').presentation;
	const options = page.getByRole('button', { name: 'Chart options', exact: true });
	const menu = page.locator('#menu');
	await expect(page.locator('#toolbar').getByRole('button', { name: 'Sort' })).toHaveCount(0);

	// The range: a preset, a dragged handle, a calendar day.
	await options.click();
	await menu.getByRole('button', { name: /^Range/ }).click();
	await menu.getByRole('button', { name: 'Last 90 days' }).click();
	await expect(note).toContainText('Total 700');
	await expect.poll(presentation, { timeout: 20_000 }).toMatchObject({ range: 'last_90_days' });
	await page.keyboard.press('Escape');
	const start = page.getByRole('slider', { name: 'Start date' });
	const box = (await start.boundingBox())!;
	const track = (await page.locator('.chart-track').boundingBox())!;
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(track.x + track.width * 0.7, track.y + 18, { steps: 6 });
	await page.mouse.up();
	await expect(note).toContainText('Total 300');
	await expect
		.poll(presentation, { timeout: 20_000 })
		.toMatchObject({ rangeStart: expect.stringMatching(/^2026-03/), rangeEnd: '2026-04-15' });
	expect(presentation().range).toBeUndefined();
	await page.locator('[data-chart-day=start]').click();
	await menu.locator('[data-date-field=start]').fill('Feb 1, 2026');
	await menu.locator('[data-date-field=start]').press('Enter');
	await expect(note).toContainText('Total 700');
	await expect.poll(presentation, { timeout: 20_000 }).toMatchObject({ rangeStart: '2026-02-01' });
	await page.keyboard.press('Escape');

	// Hidden values and toggles redraw, stay in the menu and survive a reload.
	await options.click();
	await menu.getByRole('button', { name: /^Visible values/ }).click();
	await menu.getByRole('button', { name: 'Small' }).click();
	await expect(menu.getByRole('button', { name: 'Small' })).toHaveAttribute('aria-pressed', 'false');
	await expect(note).toContainText('Total 350');
	await menu.getByRole('button', { name: 'Visible values' }).click();
	await menu.getByRole('switch', { name: 'Running total' }).click();
	await expect(note).toContainText('Now 350');
	await expect
		.poll(presentation, { timeout: 20_000 })
		.toMatchObject({ hiddenSeries: ['Small'], runningTotal: true });
	await page.reload();
	await expect(note).toContainText('Now 350', { timeout: 30_000 });
	await options.click();
	await menu.getByRole('switch', { name: 'Hide amounts' }).click();
	await expect(note).toContainText('•••');
	await menu.getByRole('switch', { name: 'Hide amounts' }).click();
	await expect(note).toContainText('Now 350');
	await menu.getByRole('switch', { name: 'Running total' }).click();
	await menu.getByRole('button', { name: /^Range/ }).click();
	await menu.getByRole('button', { name: 'All dates' }).click();
	await page.keyboard.press('Escape');
	await page.locator('.chart-key').getByRole('button', { name: 'Small' }).click();
	await expect(note).toHaveText('Sum of Quantity by Made · Total 900 · 225 per month');

	// A filter keeps charting every match while its menu is open.
	await page.locator('#toolbar [data-action=filter]').click();
	await page.locator('#view-filter-properties [data-add-view-property=kind]').click();
	await page
		.locator('#view-options')
		.getByRole('button', { name: /^Value:/ })
		.click();
	await page.getByRole('option', { name: 'Large', exact: true }).click();
	await expect(note).toContainText('Total 450', { timeout: 20_000 });
	await page.keyboard.press('Escape');

	// On a phone, touching a bucket lists its amounts under the chart.
	await page.setViewportSize({ width: 390, height: 844 });
	await page.reload();
	await expect(note).toContainText('Total 450', { timeout: 30_000 });
	const plot = (await page.locator('#database canvas').boundingBox())!;
	await page.mouse.click(plot.x + plot.width * 0.9, plot.y + plot.height * 0.6);
	await expect(page.locator('.chart-detail')).toContainText('Apr 2026');
	await expect(page.locator('.chart-detail')).toContainText('150');
	await page.setViewportSize({ width: 1280, height: 900 });
	console.log('PASS: range, values, toggles, filters and phone detail save to the view');

	if (shots) {
		await page.screenshot({ path: `${shots}/chart-light.png` });
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.reload();
		await expect(note).toContainText('Total 450', { timeout: 30_000 });
		await expect.poll(drawn, { timeout: 15_000 }).toBeGreaterThan(5000);
		await page.screenshot({ path: `${shots}/chart-dark.png` });
		await page.setViewportSize({ width: 390, height: 844 });
		await expect.poll(drawn, { timeout: 15_000 }).toBeGreaterThan(2000);
		await page.screenshot({ path: `${shots}/chart-phone.png` });
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
		).toBe(true);
	}
} finally {
	await browser.close().catch(() => {});
	hub.server.stop(true);
}

import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

// The date picker stays open while Include time is switched on and off, in the
// grid and on the record page, through the save, the redraw and a small scroll
// that follow.
//   cd apps/web && bunx wrangler dev --local --local-protocol https --port 19623
//   IRIS_CHROME=/path/to/chrome bun scripts/test-date-picker-toggle.ts <soma-checkout>
const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
const source = process.argv[2];
if (!source || new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Provide a Soma checkout and use the disposable loopback workspace.');
const hub = await enrollmentHub(source, origin);
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN appointment TEXT');
await installCoreSchemas(hub.db, source, ['saved-views']);
hub.db.db
	.query('INSERT INTO views(id,name,tbl,definition) VALUES (?,?,?,?)')
	.run(
		'due-now',
		'Due now',
		'widgets',
		JSON.stringify({
			version: 2,
			columns: ['title', 'appointment'],
			filters: [{ column: 'appointment', op: 'lte', relative: 'now' }],
			sort: [{ column: 'appointment', direction: 'asc' }],
			wrap: ['title'],
			widths: { title: 140 },
			timeZone: 'America/New_York',
			dayStartMinutes: 180
		})
	);
hub.db.db.exec(`INSERT INTO catalog_properties(id,tbl,col,label,sort,type)
	VALUES ('widgets.appointment','widgets','appointment','Appointment',6,'date_or_datetime');
	UPDATE widgets SET appointment='2026-12-11' WHERE id='fixture-record';
	WITH RECURSIVE sample(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sample WHERE n<200)
	INSERT INTO widgets(id,title,appointment) SELECT printf('sample-%04d',n),printf('Sample %04d with a title long enough to wrap onto several lines in a narrow column',n),CASE WHEN n<100 THEN '2026-12-01' ELSE '2026-12-20' END FROM sample`);
const saved = () =>
	(
		hub.db.db.query("SELECT appointment FROM widgets WHERE id='fixture-record'").get() as {
			appointment: string;
		}
	).appointment;

const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const page = await browser.newPage({
		viewport: { width: 1280, height: 800 },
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

	const includeTime = page.getByRole('switch', { name: 'Include time', exact: true });
	const startTime = page.getByRole('textbox', { name: 'Start time', exact: true });
	async function toggleBothWays(where: string) {
		await expect(includeTime).toHaveAttribute('aria-checked', 'false');
		await includeTime.click();
		await expect.poll(saved, { timeout: 20_000 }).toBe('2026-12-11T09:00');
		// Outlast the redraw and the sync round the save starts.
		await page.waitForTimeout(1500);
		// A few pixels of trackpad drift after the redraw must not dismiss it.
		await page.mouse.move(700, 500);
		await page.mouse.wheel(0, 3);
		await page.waitForTimeout(300);
		await expect(includeTime, where + ': open after switching time on').toBeVisible();
		await expect(includeTime).toHaveAttribute('aria-checked', 'true');
		await expect(startTime).toBeVisible();
		await includeTime.click();
		await expect.poll(saved, { timeout: 20_000 }).toBe('2026-12-11');
		await page.waitForTimeout(1500);
		await page.mouse.wheel(0, 3);
		await page.waitForTimeout(300);
		await expect(includeTime, where + ': open after switching time off').toBeVisible();
		await expect(includeTime).toHaveAttribute('aria-checked', 'false');
		await page.keyboard.press('Escape');
		await expect(includeTime).toHaveCount(0);
		console.log('PASS: ' + where + ' keeps the date picker open across Include time');
	}

	const fixture = page.locator('#database tr[data-record="fixture-record"]');
	const cell = fixture.getByRole('button', {
		name: 'Appointment for Fixture record',
		exact: true
	});
	const main = page.locator('#iris-workspace-main');
	await expect(page.locator('#database tr[data-record]').first()).toBeVisible({ timeout: 45_000 });
	// Wrapped rows above the cell change height as the redraw fills them in.
	for (let i = 0; i < 60 && !(await cell.count()); i++) {
		await main.evaluate((element) => (element.scrollTop += 600));
		await page.waitForTimeout(100);
	}
	await cell.scrollIntoViewIfNeeded();
	await cell.click();
	expect(await main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
	await toggleBothWays('the grid');

	await fixture.locator('.title-cell').hover();
	await fixture.getByRole('button', { name: 'Open Fixture record', exact: true }).click();
	await page.locator('#peek [data-field="appointment"]').click();
	await toggleBothWays('the record page');
} finally {
	await browser.close().catch(() => {});
	hub.server.stop(true);
}

import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

// A calendar over a SQL view whose source table is too large for this device: old entries come
// from the hub. Entries take the color of the listed select and show the linked title, and the
// month and year menus jump to any of them.
//   cd apps/web && bunx wrangler dev --local --local-protocol https --port 19623
//   IRIS_CHROME=/path/to/chrome bun scripts/test-calendar-view.ts <soma-checkout>
// IRIS_TEST_SHOTS=<dir> keeps a light, a dark and a phone screenshot.
const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
const soma = process.argv[2];
if (!soma || new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Provide a Soma checkout and use the disposable loopback workspace.');
const shots = process.env.IRIS_TEST_SHOTS;
const hub = await enrollmentHub(soma, origin);
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	await installCoreSchemas(hub.db, soma, ['saved-views']);
	logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN made TEXT');
	logDDL(
		hub.db,
		`CREATE VIEW made_widgets AS SELECT id, title, made, CASE WHEN quantity = 7 THEN 'Film' ELSE 'Book' END AS medium,
		'fixture-record' AS widget_id, NULL AS deleted_at FROM widgets WHERE made IS NOT NULL AND deleted_at IS NULL`
	);
	logDDL(hub.db, 'CREATE VIEW made_twice AS SELECT * FROM made_widgets WHERE id NOT IN (SELECT value FROM json_each(\'[]\'))');
	hub.db.db.run("INSERT INTO catalog_tables (id,display,purpose) VALUES ('made_twice','title','Fixture view')");
	// Past the 50,000-row download limit: the dated rows are the oldest, so none is in the window.
	hub.db.db.exec(`
		INSERT INTO widgets (id,title,quantity,made,created_at,updated_at,hub_at) VALUES
			('old-film','Old film',7,'2020-06-10','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z'),
			('old-book','Old book',1,'2020-06-10','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z'),
			('new-book','New book',1,'2026-03-10','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z');
		WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50100)
		INSERT INTO widgets (id,title,created_at,updated_at,hub_at)
			SELECT 'filler-' || i, 'Filler ' || i, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM n;
		INSERT INTO catalog_tables (id,display,purpose) VALUES ('made_widgets','title','Fixture view');
		INSERT INTO catalog_properties (id,tbl,col,label,sort,type,options,ref_table) VALUES
			('made_widgets.title','made_widgets','title','Title',0,'text',NULL,NULL),
			('made_widgets.made','made_widgets','made','Made',1,'date',NULL,NULL),
			('made_widgets.medium','made_widgets','medium','Medium',2,'select','[{"v":"Film","color":"blue"},{"v":"Book","color":"orange"}]',NULL),
			('made_widgets.widget_id','made_widgets','widget_id','Widget',3,'ref',NULL,'widgets');
		INSERT INTO views (id,tbl,name,definition) VALUES
			('fixture-calendar','made_widgets','Calendar',
				'{"version":2,"columns":["widget_id","title","medium"],"presentation":{"kind":"calendar","dateColumn":"made"}}'),
			('fixture-plain','made_widgets','Films',
				'{"version":2,"filters":[{"column":"medium","op":"eq","value":"Film"}],"presentation":{"kind":"calendar","dateColumn":"made"}}');
	`);
	const page = await browser.newPage({ ignoreHTTPSErrors: true, timezoneId: 'America/New_York' });
	const failures: string[] = [];
	// The disposable origin's certificate is self-signed, so its service worker cannot register.
	page.on('pageerror', ({ message }) => {
		if (!message.includes('SSL certificate')) failures.push(message);
	});
	await page.clock.setFixedTime(new Date('2026-03-10T17:00:00Z'));
	await page.goto(origin + '/workspace');
	await page.locator('#workspace-sync').click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	const table = page.locator('[data-action=open-table][data-table=made_widgets]').first();
	await table.waitFor({ state: 'attached', timeout: 45_000 });
	// The full table list can sit below the fold of the sidebar.
	await table.evaluate((button: HTMLElement) => button.click());
	const day = (date: string) => page.locator(`[data-calendar-date="${date}"]`);
	const entry = (date: string, text: string) => day(date).locator('.month-entry', { hasText: text });

	await expect(entry('2026-03-10', 'New book')).toBeVisible({ timeout: 45_000 });
	// Each view names what it reads itself, not what the view below it reads.
	const hint = (table: string) =>
		page.locator(`#sidebar [data-table=${table}] [data-hint-label="SQL view"]`).first();
	await expect(hint('made_widgets')).toHaveAttribute('data-hint', /It reads Widgets\.$/);
	await expect(hint('made_twice')).toHaveAttribute('data-hint', /It reads Made widgets\.$/);
	const month = page.getByRole('button', { name: 'Choose month' });
	const year = page.getByRole('button', { name: 'Choose year' });
	await expect(month).toHaveText('March');
	await expect(year).toHaveText('2026');
	await year.click();
	await expect(page.locator('#menu .option')).toHaveText(['2026', '2020']);
	await page.locator('#menu').getByRole('button', { name: '2020' }).click();
	await expect(year).toHaveText('2020');
	await expect(year).toBeFocused();
	await month.click();
	await expect(page.locator('#menu .option')).toHaveCount(12);
	await page.keyboard.press('Escape');
	await expect(page.locator('#menu')).toBeHidden();
	await month.click();
	await page.locator('#menu').getByRole('button', { name: 'June' }).click();
	await expect(month).toHaveText('June');
	await expect(entry('2020-06-10', 'Old film')).toHaveText('Fixture record · Old film');
	await expect(entry('2020-06-10', 'Old film')).toHaveClass(/toned blue/);
	await expect(entry('2020-06-10', 'Old book')).toHaveClass(/toned orange/);
	await expect(page.locator('.month-key .pill')).toHaveText(['Film', 'Book']);
	await page.goBack();
	await expect(month).toHaveText('March');
	await page.goForward();
	await expect(month).toHaveText('June');
	if (shots) {
		await page.screenshot({ path: shots + '/light.png' });
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.screenshot({ path: shots + '/dark.png' });
		await page.setViewportSize({ width: 390, height: 844 });
		await page.screenshot({ path: shots + '/phone.png' });
		await page.emulateMedia({ colorScheme: 'light' });
		await page.setViewportSize({ width: 1280, height: 720 });
	}
	// The saved filter still runs over the hub's rows, and a view listing no columns stays plain.
	await page.getByRole('tab', { name: /^Films/ }).click();
	await expect(entry('2020-06-10', 'Old film')).toHaveText('Old film');
	await expect(entry('2020-06-10', 'Old film')).not.toHaveClass(/toned/);
	await expect(entry('2020-06-10', 'Old book')).toHaveCount(0);
	await expect(page.locator('.month-key')).toHaveCount(0);
	expect(failures).toEqual([]);
	console.log('Calendar month and year menus, entry colors and titles, and hub-computed rows verified.');
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

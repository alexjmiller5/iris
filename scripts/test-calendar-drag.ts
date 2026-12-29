import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
const soma = process.argv[2];
if (!soma || new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Provide a Soma checkout and use the disposable loopback workspace.');
const hub = await enrollmentHub(soma, origin);
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	await installCoreSchemas(hub.db, soma, ['saved-views']);
	logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN starts TEXT');
	logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN ends TEXT');
	hub.db.db.exec(`
		INSERT INTO catalog_properties (id,tbl,col,label,sort,type)
		VALUES ('widgets.starts','widgets','starts','Starts',5,'date_or_datetime'),
			('widgets.ends','widgets','ends','Ends',6,'date_or_datetime');
		UPDATE widgets SET starts='2026-03-07T15:11:42.321Z', ends='2026-03-08T15:00:00.000Z' WHERE id='fixture-record';
		UPDATE widgets SET starts='2026-03-10' WHERE id='second-record';
		INSERT INTO views (id,tbl,name,definition) VALUES ('fixture-calendar','widgets','Schedule',
			'{"version":2,"presentation":{"kind":"calendar","dateColumn":"starts","endDateColumn":"ends"}}');
	`);
	const page = await browser.newPage({ ignoreHTTPSErrors: true, timezoneId: 'America/New_York' });
	await page.clock.setFixedTime(new Date('2026-03-10T17:00:00Z'));
	await page.goto(origin + '/workspace');
	await page.locator('#workspace-sync').click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	const table = page.locator('[data-action=open-table][data-table=widgets]').first();
	await table.waitFor({ state: 'attached', timeout: 45_000 });
	// The full table list can sit below the fold of the sidebar.
	await table.evaluate((button: HTMLElement) => button.click());
	const day = (date: string) => page.locator(`[data-calendar-date="${date}"]`);
	const card = (date: string, title: string) =>
		day(date).getByRole('button', { name: 'Open ' + title, exact: true });
	// A pointer picked up while a sync round redraws the month can lose the drop.
	const settled = async () => {
		await page.waitForTimeout(500);
		await expect(page.locator('#workspace-sync')).toHaveAttribute('data-tone', 'clean', { timeout: 30_000 });
	};
	const dates = (id: string) => hub.db.db.query('SELECT starts,ends FROM widgets WHERE id=?').get(id);
	// Entries show before the first download finishes and can be dragged only after it.
	await expect(card('2026-03-08', 'Fixture record')).toHaveAttribute('draggable', 'true', { timeout: 30_000 });
	await settled();
	await card('2026-03-08', 'Fixture record').dragTo(day('2026-03-09'));
	await expect(card('2026-03-07', 'Fixture record')).toHaveCount(0);
	await expect(card('2026-03-09', 'Fixture record')).toBeVisible();
	await expect.poll(() => dates('fixture-record')).toEqual({
		starts: '2026-03-08T14:11:42.321Z', ends: '2026-03-09T15:00:00.000Z'
	});
	await settled();
	await card('2026-03-10', 'Second record').dragTo(day('2026-03-12'));
	await expect(card('2026-03-12', 'Second record')).toBeVisible();
	await expect.poll(() => dates('second-record')).toEqual({ starts: '2026-03-12', ends: null });
	await page.keyboard.press('Meta+z');
	await expect(card('2026-03-10', 'Second record')).toBeVisible();
	await expect.poll(() => dates('second-record')).toEqual({ starts: '2026-03-10', ends: null });
	await card('2026-03-10', 'Second record').click();
	await expect(page.locator('#peek .record-title')).toHaveValue('Second record');
	console.log('Calendar drag, date range, DST, Soma persistence, undo, and ordinary card opening verified.');
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
const source = process.argv[2];
if (!source) throw new Error('Provide a Soma checkout for the isolated fixture.');
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views', 'sidebar-pins']);
logDDL(
	hub.db,
	`CREATE TABLE view_icons (
	id TEXT PRIMARY KEY, view_id TEXT, icon TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT, hub_at TEXT
)`
);
hub.db.db.exec(`
	INSERT INTO catalog_tables(id,kind,display) VALUES ('view_icons','table','icon');
	INSERT INTO catalog_properties(id,tbl,col,type,ref_table) VALUES
		('view_icons.view_id','view_icons','view_id','ref','views'),
		('view_icons.icon','view_icons','icon','text',NULL);
	INSERT INTO views(id,tbl,name,definition) VALUES ('sample-view','widgets','Fixture list','{"version":2}');
	INSERT INTO view_icons(id,view_id,icon) VALUES ('sample-icon','sample-view','tabler:map-pin');
	INSERT INTO sidebar_pins(id,tbl,position,deleted_at)
	VALUES ('pin:v1:' || lower(hex('view_icons')),'view_icons',0,'2026-01-02T00:00:00.000Z');
`);

logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN due TEXT');
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN appointment TEXT');
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN finish TEXT');
hub.db.db.exec(`INSERT INTO catalog_properties(id,tbl,col,label,sort,type)
	VALUES ('widgets.due','widgets','due','Due date',5,'date'),
 ('widgets.appointment','widgets','appointment','Appointment',6,'date_or_datetime'),
 ('widgets.finish','widgets','finish','Finish date',7,'date');
 UPDATE widgets SET due='2026-12-11',appointment='2026-12-11' WHERE id='fixture-record'`);
hub.db.db.exec(`
	UPDATE catalog_properties SET description='A synthetic property description.' WHERE id='widgets.body';
	WITH RECURSIVE sample(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sample WHERE n<1005)
	INSERT INTO widgets(id,title) SELECT printf('sample-%04d',n),printf('Sample %04d',n) FROM sample;
`);
hub.db.db
	.query(
		`INSERT INTO catalog_rules(id,scope,tbl,kind,text,sql,enforce)
	VALUES ('fixture-quantity','table','widgets','invariant',?,?,1)`
	)
	.run('Quantity must be zero or more.', 'SELECT id FROM changed WHERE quantity<0');
const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});
try {
	const page = await browser.newPage({
		viewport: { width: 1280, height: 800 },
		ignoreHTTPSErrors: true,
		colorScheme: 'dark'
	});
	await page.addInitScript(() => {
		if (sessionStorage.getItem('legacy-pin-fixture')) return;
		sessionStorage.setItem('legacy-pin-fixture', 'true');
		localStorage.setItem('iris.workspace.favorites', '["views","view_icons"]');
	});
	await page.clock.setFixedTime(new Date('2026-12-09T12:00:00Z'));
	await page.goto(origin + '/workspace');
	await page.locator('#workspace-sync').click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
	await page
		.getByRole('complementary', { name: 'Workspace' })
		.getByRole('button', { name: 'Widgets', exact: true })
		.click();
	const rows = page.locator('#database tbody tr[data-record]');
	const footer = page.locator('#database .footer-new');
	const count = page.locator('#database .count');
	const main = page.locator('#iris-workspace-main');
	await expect(rows.first()).toBeVisible({ timeout: 45_000 });
	await expect(rows.first().locator('.title-cell .cell > svg')).toHaveCount(0);
	await expect(rows.first().locator('.title-cell-open')).toHaveCount(1);
	await expect(
		page.getByRole('tab', { name: 'Fixture list', exact: true }).locator('svg')
	).toHaveAttribute('data-icon', 'map-pin');
	const viewIcon = page.getByRole('tab', { name: 'Fixture list', exact: true }).locator('svg');
	async function updateIcon(value: string, rendered: string) {
		const response = await fetch(new URL('/v1/rows/push', hub.server.url), {
			method: 'POST',
			headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
			body: JSON.stringify({
				table: 'view_icons',
				columns: ['id', 'icon', 'updated_at'],
				rows: [{ id: 'sample-icon', icon: value, updated_at: new Date().toISOString() }]
			})
		});
		expect(await response.json()).toMatchObject({ upserted: 1, rejected: [] });
		await expect(viewIcon).toHaveAttribute('data-icon', rendered, { timeout: 20_000 });
	}
	await updateIcon('tabler:clock-exclamation', 'clock-exclamation');
	await updateIcon('tabler:unknown-fixture-icon', 'table');
	await updateIcon('tabler:map-pin', 'map-pin');
	await expect(
		page.getByRole('button', { name: 'Title column', exact: true }).locator('svg')
	).toHaveAttribute('data-icon', 'letter-case');

	const sharedPin = (table: string) =>
		hub.db.db.query('SELECT deleted_at FROM sidebar_pins WHERE tbl=?').get(table);
	await expect.poll(() => sharedPin('views'), { timeout: 20_000 }).toEqual({ deleted_at: null });
	expect(sharedPin('view_icons')).toEqual({ deleted_at: '2026-01-02T00:00:00.000Z' });

	expect(await page.evaluate(() => localStorage.getItem('iris.workspace.favorites'))).toBeNull();

	expect(await rows.count()).toBe(500);
	expect(await rows.locator('.title-cell').count()).toBeLessThan(100);
	// A retrying locator would miss an empty frame before IntersectionObserver runs.
	async function jump(index: number) {
		const ready = await main.evaluate(async (scroller, index) => {
			const records = () => scroller.querySelectorAll('tr[data-record]');
			const scrolled = new Promise<void>((resolve) =>
				scroller.addEventListener('scroll', () => resolve(), { once: true })
			);
			records()[index].scrollIntoView({ block: 'center' });
			await scrolled;
			return Boolean(records()[index]?.querySelector('.title-cell'));
		}, index);
		expect(ready, 'Row ' + index + ' populated during scroll').toBe(true);
	}
	await jump(310);
	await jump(0);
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
	const favorite = page.getByRole('button', {
		name: 'Add to favorites',
		exact: true
	});
	const unfilled = favorite.locator('svg path');
	await expect(unfilled).toHaveCSS('fill', 'none');
	const gold = 'rgb(234, 196, 110)';
	await expect(unfilled).toHaveCSS('stroke', gold);
	await favorite.click();
	const filled = page
		.getByRole('button', { name: 'Remove from favorites', exact: true })
		.locator('svg path');
	await expect(filled).toHaveCSS('stroke', gold);
	await expect(filled).toHaveCSS('fill', gold);
	await expect.poll(() => sharedPin('widgets'), { timeout: 20_000 }).toEqual({ deleted_at: null });

	await filled.click();
	await expect
		.poll(() => sharedPin('widgets'), { timeout: 20_000 })
		.toEqual({ deleted_at: expect.any(String) });

	await expect(unfilled).toHaveCSS('fill', 'none');
	await expect(unfilled).toHaveCSS('stroke', gold);

	await rows
		.first()
		.getByRole('button', { name: 'Quantity for Fixture record', exact: true })
		.click();
	const quantity = rows.first().getByRole('spinbutton', { name: 'Quantity', exact: true });
	await quantity.fill('-1');
	await quantity.press('Enter');
	await expect(quantity).toHaveAttribute('aria-invalid', 'true');
	await expect(page.locator('#cell-notice')).toContainText('Quantity must be zero or more.');
	await expect(quantity).toHaveValue('-1');
	await quantity.press('Escape');

	const firstScroll = await approachBottom();
	await expect(rows).toHaveCount(1000);
	expect(
		Math.abs((await main.evaluate((element) => element.scrollTop)) - firstScroll)
	).toBeLessThan(3);
	await expect(footer).toHaveCount(0);
	await approachBottom();
	await expect(rows).toHaveCount(1008);
	await jump(720);
	await jump(220);
	await jump(470);
	await jump(820);
	expect(await rows.locator('.title-cell').count()).toBeLessThan(150);
	await jump(0);
	const ids = await rows.evaluateAll((elements) =>
		elements.map((row) => row.getAttribute('data-record'))
	);
	expect(new Set(ids).size).toBe(1008);
	await expect(count).toHaveText('Count 1008');
	expect(await main.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
	for (const fraction of [0, 0.5, 1]) {
		await main.evaluate((element, portion) => {
			element.scrollLeft = (element.scrollWidth - element.clientWidth) * portion;
		}, fraction);
		await expect
			.poll(() =>
				count.evaluate((element) => {
					const range = document.createRange();
					range.selectNodeContents(element);
					const pane = document.querySelector('#iris-workspace-main')!.getBoundingClientRect();
					const inset = pane.right - range.getBoundingClientRect().right;
					return inset >= 0 && inset < 32;
				})
			)
			.toBe(true);
	}
	await main.evaluate((element) => {
		element.scrollLeft = 0;
	});
	await expect(footer).toHaveCount(1);
	await expect(page.getByRole('button', { name: 'Load more', exact: true })).toHaveCount(0);
	const fixture = page.locator('#database tr[data-record="fixture-record"]');
	await fixture.scrollIntoViewIfNeeded();
	await fixture.getByRole('button', { name: 'Due date for Fixture record', exact: true }).click();
	await expect(page.getByRole('switch', { name: 'Include time' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	const appointment = fixture.getByRole('button', {
		name: 'Appointment for Fixture record',
		exact: true
	});
	await appointment.click();
	const includeTime = page.getByRole('switch', {
		name: 'Include time',
		exact: true
	});
	await expect(includeTime).toHaveAttribute('aria-checked', 'false');
	await includeTime.click();
	const time = page.getByRole('textbox', { name: 'Start time', exact: true });
	await time.fill('2:15 PM');
	await time.press('Enter');
	await expect
		.poll(
			() => hub.db.db.query("SELECT appointment FROM widgets WHERE id='fixture-record'").get(),
			{ timeout: 20_000 }
		)
		.toEqual({ appointment: '2026-12-11T14:15' });
	await page.keyboard.press('Escape');

	const addView = page.getByRole('button', { name: 'Add a view', exact: true });
	await expect(addView).toBeEnabled();
	await expect(page.locator('#top .left')).not.toContainText('Private');
	await expect(page.locator('#top .left .slash')).toHaveCount(0);
	await expect(page.locator('#top [data-action="home"]')).toHaveCount(0);
	await expect(page.getByRole('tablist', { name: 'Workspace tabs' }).getByRole('tab', { name: 'Widgets' })).toBeVisible();

	const creator = page.getByRole('dialog', { name: 'New view', exact: true });
	async function openCreator(name: string) {
		await addView.click();
		const input = creator.getByLabel('Name', { exact: true });
		await expect(input).toBeFocused();
		await input.fill(name);
	}
	const layout = creator.getByLabel('Layout', { exact: true });
	const saveView = creator.getByRole('button', {
		name: 'Create view',
		exact: true
	});
	await openCreator('Review board');
	await layout.selectOption('board');
	await expect(creator.getByLabel('Group by', { exact: true })).toHaveValue('status');
	await saveView.click();
	const board = page.getByRole('tab', { name: 'Review board', exact: true });
	await expect(board).toHaveAttribute('aria-selected', 'true');
	await expect(page.locator('#database .board')).toBeVisible();
	await expect
		.poll(
			() =>
				hub.db.db
					.query(
						"SELECT json_extract(definition, '$.presentation.groupColumn') AS field FROM views WHERE tbl='widgets' AND name='Review board'"
					)
					.get(),
			{ timeout: 20_000 }
		)
		.toEqual({ field: 'status' });

	await openCreator('review board');
	await saveView.click();
	await expect(creator.getByRole('alert')).toContainText('already named');
	await expect(creator).toBeVisible();
	await creator.getByLabel('Name', { exact: true }).fill('Schedule');
	await layout.selectOption('calendar');
	await creator.getByLabel('Date property', { exact: true }).selectOption('due');
	await creator.getByLabel('End date property', { exact: true }).selectOption('finish');
	await saveView.click();
	const calendar = page.getByRole('tab', { name: 'Schedule', exact: true });
	await expect(calendar).toHaveAttribute('aria-selected', 'true');
	await page
		.locator('#database')
		.getByRole('button', { name: 'Open Fixture record', exact: true })
		.click();
	await page.locator('#peek [data-field="due"]').click();
	await page.getByRole('switch', { name: 'End date', exact: true }).click();
	await page.locator('#menu [data-day="2026-12-13"]').click();
	await expect
		.poll(() => hub.db.db.query("SELECT due,finish FROM widgets WHERE id='fixture-record'").get(), {
			timeout: 20_000
		})
		.toEqual({ due: '2026-12-11', finish: '2026-12-13' });
	await page.keyboard.press('Escape');
	await page.locator('#peek [data-action="close-peek"]').click();

	await openCreator('Gallery view');
	await layout.selectOption('gallery');
	await saveView.click();
	const gallery = page.getByRole('tab', { name: 'Gallery view', exact: true });
	await expect(gallery).toHaveAttribute('aria-selected', 'true');
	await gallery.click({ button: 'right' });
	await page.getByRole('button', { name: 'Delete view', exact: true }).click();
	await expect(gallery).toHaveCount(0);
	await page.keyboard.press('Meta+z');
	await expect(gallery).toBeVisible();

	await openCreator('Review table');
	await saveView.click();
	const table = page.getByRole('tab', { name: 'Review table', exact: true });
	await expect(table).toHaveAttribute('aria-selected', 'true');
	await page.keyboard.press('Meta+z');
	await expect(table).toHaveCount(0);
	await openCreator('Review table');
	await saveView.click();
	await expect(table).toHaveAttribute('aria-selected', 'true');
	await page.reload();
	await expect(table).toHaveAttribute('aria-selected', 'true');
	await expect(board).toBeVisible();
	await expect(calendar).toBeVisible();
	await expect(gallery).toBeVisible();
	const quantityButton = fixture.getByRole('button', {
		name: 'Quantity for Fixture record',
		exact: true
	});
	for (const value of ['43', '44']) {
		await quantityButton.click();
		const input = fixture.getByRole('spinbutton', {
			name: 'Quantity',
			exact: true
		});
		await input.fill(value);
		await input.press('Enter');
		await expect(quantityButton).toHaveText(value);
	}
	await page.keyboard.press('Meta+z');
	await expect(quantityButton).toHaveText('43');
	await page.keyboard.press('Meta+z');
	await expect(quantityButton).toHaveText('42');
	await fixture.getByRole('button', { name: 'Title for Fixture record', exact: true }).click();
	const titleInput = fixture.getByRole('textbox', {
		name: 'Title',
		exact: true
	});
	await titleInput.evaluate((input: HTMLInputElement) =>
		input.setSelectionRange(input.value.length, input.value.length)
	);
	await page.keyboard.insertText(' draft');
	await expect(titleInput).toHaveValue('Fixture record draft');
	await page.keyboard.press('Meta+z');
	await expect(titleInput).toHaveValue('Fixture record');
	await titleInput.press('Escape');

	await fixture.hover();
	await fixture.getByRole('checkbox', { name: 'Select Fixture record' }).check();
	await page.keyboard.press('Delete');
	await expect(fixture).toHaveCount(0);
	await page.keyboard.press('Meta+z');
	await expect(fixture).toBeVisible();
	await page.getByRole('tab', { name: 'Fixture list', exact: true }).click({ button: 'right' });
	await page.getByRole('button', { name: 'Open icon in Soma', exact: true }).click();
	await expect(
		page.getByRole('dialog', { name: 'Record page' }).getByRole('textbox', { name: 'Page title' })
	).toHaveValue('tabler:map-pin');

	console.log(
		'Table continuation, view creation, and repeated undo for edits, views and trash verified.'
	);
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

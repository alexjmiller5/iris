import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
const source = process.argv[2];
if (!source || new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Provide a Soma checkout and use the disposable loopback workspace.');
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views']);
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN due TEXT');
logDDL(hub.db, `CREATE TABLE fixture_record (
	id TEXT PRIMARY KEY NOT NULL, description TEXT, lane TEXT, status TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	deleted_at TEXT, hub_at TEXT
)`);
logDDL(hub.db, `CREATE TABLE iris_preferences (
	id TEXT PRIMARY KEY NOT NULL, key TEXT NOT NULL DEFAULT '', scope TEXT, value TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	deleted_at TEXT, hub_at TEXT
)`);
hub.db.db.exec(`
	INSERT INTO catalog_properties (id,tbl,col,label,sort,type)
	VALUES ('widgets.due','widgets','due','Due date',5,'date');
	INSERT INTO catalog_tables (id,kind,display) VALUES ('fixture_record','table','description');
	INSERT INTO catalog_properties (id,tbl,col,label,sort,type,required)
	VALUES ('fixture_record.description','fixture_record','description','Description',0,'text',1);
	INSERT INTO catalog_properties (id,tbl,col,label,sort,type,options)
	VALUES ('fixture_record.lane','fixture_record','lane','Lane',1,'select','[{"v":"Queue","color":"blue"}]');
	INSERT INTO catalog_properties (id,tbl,col,label,sort,type,options,required,default_value)
	VALUES ('fixture_record.status','fixture_record','status','Status',2,'select','[{"v":"To Do"}]',1,'To Do');
	INSERT INTO fixture_record (id,description,lane,status) VALUES ('lane-fixture','Lane fixture','Queue','To Do');
	UPDATE widgets SET due='2026-12-10',body=replace(hex(zeroblob(48)),'00','Long text ') WHERE id='fixture-record';
	UPDATE widgets SET due='2026-12-11', title=replace(hex(zeroblob(25)),'00','Wrapped title '),
		body='First line of notes'||char(10)||'Second line of notes' WHERE id='second-record';
	UPDATE widgets SET due='2026-12-10',status='Completed' WHERE id='legacy-record';
	INSERT INTO views (id,tbl,name,definition) VALUES ('fixture-filter','widgets','Ready',
		'{"version":2,"filters":[{"column":"status","op":"eq","value":"Dynamic"}],"wrap":["title"],"actions":[{"id":"done","label":"Done","values":{"status":"Completed"}}],"layout":[{"kind":"action","id":"done","width":88},{"kind":"column","id":"title"}]}');
	INSERT INTO catalog_tables(id,kind,display) VALUES ('iris_preferences','table','id');
	INSERT INTO catalog_properties(id,tbl,col,type) VALUES
		('iris_preferences.key','iris_preferences','key','text'),
		('iris_preferences.scope','iris_preferences','scope','text'),
		('iris_preferences.value','iris_preferences','value','json');
	INSERT INTO iris_preferences(id,key,scope,value) VALUES
		('layout-fixture','iris.workspace.layout.widgets.fixture-filter','table:widgets','{"copyIdAfter":"done","wrapped":["name"]}'),
		('query-fixture','iris.workspace.query.widgets.fixture-filter','table:widgets','{"sorts":[{"field":"name","direction":"asc"},{"field":"due","direction":"desc"}]}');
`);
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const page = await browser.newPage({ ignoreHTTPSErrors: true, timezoneId: 'UTC', permissions: ['clipboard-read', 'clipboard-write'] });
	await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
	const missingAsset = await page.request.get(origin + '/_app/immutable/missing-release-fixture.js');
	expect(missingAsset.status()).toBe(404);
	expect(missingAsset.headers()['cache-control']).toBe('no-store');
	await page.goto(origin + '/workspace');
	await page.locator('#workspace-sync').click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click({ timeout: 45_000 });
	await page.getByRole('complementary', { name: 'Workspace' }).getByRole('button', { name: 'Widgets', exact: true }).click({ timeout: 45_000 });
	const second = page.locator('[data-record="second-record"]');
	await expect(second).toBeVisible();
	const tallRow = (await second.boundingBox())!;
	expect(tallRow.height).toBeGreaterThan(100);
	const notes = (await second.locator('td[data-col="body"] .cell-text').boundingBox())!;
	const title = (await second.locator('td[data-col="name"] .cell-text').boundingBox())!;
	expect(Math.abs(notes.y - title.y)).toBeLessThanOrEqual(2);
	const body = page.locator('[data-record="fixture-record"] td[data-col="body"]');
	const cellHeight = (await body.boundingBox())!.height;
	await body.getByRole('button', { name: 'Body for Fixture record' }).click();
	const text = body.getByRole('textbox', { name: 'Body' });
	await expect(text).toHaveClass(/expanding-cell-input/);
	expect((await text.boundingBox())!.height).toBeGreaterThan(cellHeight);
	await text.press('Escape');
	await expect.poll(async () => (await body.boundingBox())?.height).toBe(cellHeight);
	const row = page.locator('[data-record="fixture-record"]');
	const statusBadge = row.locator('td[data-col="status"] .pill');
	const tagBadge = row.locator('td[data-col="tags"] .pill');
	const labelColor = (badge: typeof statusBadge) =>
		badge.evaluate((pill) => getComputedStyle(pill.querySelector('.pill-label') ?? pill).color);
	await page.evaluate(() => { document.documentElement.dataset.appearance = 'dark'; });
	const colorWhite = 'rgb(255, 255, 255)';
	await expect.poll(() => labelColor(statusBadge)).toBe(colorWhite);
	await expect.poll(() => labelColor(tagBadge)).toBe(colorWhite);
	expect(await statusBadge.locator('.dot').evaluate((dot) => getComputedStyle(dot).backgroundColor)).not.toBe(colorWhite);
	await page.evaluate(() => { document.documentElement.dataset.appearance = 'light'; });
	await expect.poll(() => labelColor(statusBadge)).not.toBe(colorWhite);
	await expect.poll(() => labelColor(tagBadge)).not.toBe(colorWhite);
	const copy = row.getByRole('button', { name: 'Copy ID', exact: true });
	const copyColumn = page.getByRole('button', { name: 'Copy ID column', exact: true });
	await expect(copyColumn).toBeVisible();
	await expect(copy).toBeVisible();
	expect(await row.locator('td[data-col]').evaluateAll((cells) =>
		cells.slice(0, 3).map((cell) => cell.getAttribute('data-col'))
	)).toEqual(['action:done', 'button:copy-id', 'name']);
	const titleBox = row.locator('td[data-col="name"] .title-cell');
	const titleTextButton = titleBox.getByRole('button', { name: 'Title for Fixture record' });
	const openButton = titleBox.getByRole('button', { name: 'Open Fixture record' });
	const titleAvailable = (await titleBox.boundingBox())!.width;
	expect((await titleTextButton.boundingBox())!.width).toBeGreaterThanOrEqual(titleAvailable - 1);
	await row.locator('td[data-col="status"]').hover();
	await expect(openButton).toHaveCSS('opacity', '1');
	expect((await titleTextButton.boundingBox())!.width).toBeGreaterThanOrEqual(titleAvailable - 1);
	const doneHeader = page.locator('th[data-col="action:done"]');
	const resizeDone = page.getByRole('separator', { name: 'Resize Done column' });
	await expect(resizeDone).toBeVisible({ timeout: 4000 });
	const initialDoneWidth = (await doneHeader.boundingBox())!.width;
	const edge = (await resizeDone.boundingBox())!;
	await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
	await page.mouse.down();
	await page.mouse.move(edge.x + edge.width / 2 + 42, edge.y + edge.height / 2, { steps: 4 });
	await page.mouse.up();
	await expect.poll(async () => (await doneHeader.boundingBox())!.width).toBeGreaterThan(initialDoneWidth + 35);
	const resizedDoneWidth = (await doneHeader.boundingBox())!.width;
	await copy.click();
	await expect(page.locator('#live')).toHaveText('Row ID copied');
	await expect(page.locator('#cell-notice')).toBeHidden();
	expect(await copy.evaluate((button) => button.getAnimations().length)).toBeGreaterThan(0);
	await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('fixture-record');
	await page.getByRole('button', { name: 'Body column', exact: true }).click();
	await page.getByRole('button', { name: 'Wrap text', exact: true }).click();
	const status = row.locator('td[data-col="status"]');
	const resting = await status.evaluate((cell) => getComputedStyle(cell).backgroundColor);
	await status.hover({ position: { x: 12, y: 62 } });
	await expect(status).toHaveCSS('cursor', 'pointer');
	await expect(status).not.toHaveCSS('background-color', resting);
	await status.click({ position: { x: 12, y: 62 } });
	await expect(page.locator('#menu .choice-picker')).toBeVisible();
	await page.keyboard.press('Escape');
	const funnel = page.locator('#toolbar').getByRole('button', { name: 'Filter', exact: true });
	await funnel.click();
	const editor = page.getByRole('dialog', { name: 'Filters', exact: true });
	await expect(editor.getByRole('button', { name: 'Property: Status' })).toBeVisible();
	await expect(page.locator('#filterbar')).toBeVisible();
	await editor.getByRole('button', { name: 'Add filter', exact: true }).click();
	await editor.getByRole('button', { name: 'Due date', exact: true }).click();
	await expect(second).toBeVisible();
	await editor.getByRole('button', { name: 'Condition: Is', exact: true }).last().click();
	await page.getByRole('option', { name: 'On or before', exact: true }).click();
	await editor.getByRole('button', { name: 'Date: Specific date' }).click();
	await page.getByRole('option', { name: 'Today', exact: true }).click();
	await editor.getByRole('button', { name: 'Condition: On or before' }).click();
	await page.getByRole('option', { name: 'Is empty', exact: true }).click();
	await editor.getByRole('button', { name: 'Condition: Is empty' }).click();
	await page.getByRole('option', { name: 'On or before', exact: true }).click();
	await editor.getByRole('button', { name: 'Date: Specific date' }).click({ timeout: 3000 });
	await page.getByRole('option', { name: 'Today', exact: true }).click();
	await expect(editor.getByRole('button', { name: 'Save filters' })).toHaveCount(0);
	await expect(second).toHaveCount(0);
	await expect(page.locator('[data-record="fixture-record"]')).toBeVisible();
	await expect(page.locator('[data-record="legacy-record"]')).toHaveCount(0);
	await expect.poll(() => {
		const { definition } = hub.db.db.query("SELECT definition FROM views WHERE id='fixture-filter'").get() as { definition: string };
		return JSON.parse(definition);
	}, { timeout: 20_000 }).toMatchObject({
		filters: [
			{ column: 'status', op: 'eq', value: 'Dynamic' },
			{ column: 'due', op: 'lte', relative: 'today' }
		],
		wrap: ['title']
	});
	await expect(editor).toBeVisible();
	await editor.getByRole('button', { name: 'Close view menu' }).click();
	const filterPills = page.locator('#filterbar [data-action="filter"]');
	const sortPill = page.locator('#filterbar [data-action="sort"]');
	await expect(filterPills).toHaveCount(2);
	const hidePills = page.locator('#filterbar').getByRole('button', { name: 'Hide filter and sort pills' });
	await expect(hidePills).toBeVisible();
	expect((await hidePills.boundingBox())!.height).toBe((await sortPill.boundingBox())!.height);
	expect((await hidePills.boundingBox())!.x).toBeGreaterThan((await sortPill.boundingBox())!.x);
	await hidePills.click({ timeout: 4000 });
	await expect(filterPills.first()).toBeHidden();
	await expect(sortPill).toBeHidden();
	await expect(funnel).toHaveClass(/\bon\b/);
	await expect(second).toHaveCount(0);
	await expect.poll(() => hub.db.db.query(`SELECT json_extract(value,'$.filterPillsHidden') AS hidden
		FROM iris_preferences WHERE id='layout-fixture'`).get()).toMatchObject({ hidden: 1 });
	await page.reload();
	await expect(page.locator('[data-record="fixture-record"]')).toBeVisible();
	await expect(second).toHaveCount(0);
	await expect.poll(async () => (await doneHeader.boundingBox())!.width).toBe(resizedDoneWidth);
	await expect(filterPills.first()).toBeHidden();
	await expect(sortPill).toBeHidden();
	await funnel.click();
	await expect(editor).toBeHidden();
	await expect(filterPills.first()).toBeVisible();
	await expect(sortPill).toBeVisible();
	await funnel.click();
	await expect(editor).toBeVisible();
	await expect(filterPills.first()).toBeVisible();
	await expect(sortPill).toBeVisible();
	await editor.getByRole('button', { name: 'Close view menu' }).click();
	await page.getByRole('button', { name: 'Sort', exact: true }).click();
	const sorts = page.getByRole('dialog', { name: 'Sorts', exact: true });
	await expect(sorts.getByRole('button', { name: /Move sort/ })).toHaveCount(0);
	const sortGrips = sorts.getByRole('button', { name: /^Reorder / });
	const order = () => sortGrips.evaluateAll((grips) => grips.map((grip) => grip.getAttribute('aria-label')));
	await expect.poll(order).toEqual(['Reorder Title sort', 'Reorder Due date sort']);
	// The menu slides in, so its rows only hold still once that ends.
	await sorts.evaluate((dialog) => Promise.all(dialog.getAnimations({ subtree: true }).map((a) => a.finished)));
	const firstSort = (await sortGrips.first().boundingBox())!;
	const lastSort = (await sortGrips.last().boundingBox())!;
	await page.mouse.move(firstSort.x + firstSort.width / 2, firstSort.y + firstSort.height / 2);
	await page.mouse.down();
	await page.mouse.move(lastSort.x + lastSort.width / 2, lastSort.y + lastSort.height / 2, { steps: 6 });
	await page.mouse.up();
	await expect.poll(order).toEqual(['Reorder Due date sort', 'Reorder Title sort']);
	await expect.poll(() => {
		const { definition } = hub.db.db.query("SELECT definition FROM views WHERE id='fixture-filter'").get() as { definition: string };
		return JSON.parse(definition).sort;
	}).toEqual([{ column: 'due', direction: 'desc' }, { column: 'title', direction: 'asc' }]);
	await sortGrips.first().press('ArrowDown');
	await expect.poll(order).toEqual(['Reorder Title sort', 'Reorder Due date sort']);
	await expect.poll(() => {
		const { definition } = hub.db.db.query("SELECT definition FROM views WHERE id='fixture-filter'").get() as { definition: string };
		return JSON.parse(definition).sort;
	}).toEqual([{ column: 'title', direction: 'asc' }, { column: 'due', direction: 'desc' }]);
	await expect.poll(() => hub.db.db.query(`SELECT json_extract(value,'$.sorts') AS legacy
		FROM iris_preferences WHERE id='query-fixture'`).get()).toMatchObject({ legacy: null });
	await sorts.getByRole('button', { name: 'Close view menu' }).click();
	await row.hover();
	const selection = row.getByRole('checkbox', { name: 'Select Fixture record' });
	await selection.check();
	await expect(page.locator('#bulkbar')).toBeVisible();
	await selection.press('Escape');
	await expect(selection).not.toBeChecked();
	await expect(selection).toBeFocused();
	await expect(page.locator('#bulkbar')).toBeHidden();
	await selection.check();
	const matchingRows = page.locator('[data-record]').filter({
		has: page.getByRole('button', { name: 'Title for Fixture record', exact: true })
	});
	const duplicate = page.getByRole('button', { name: 'Duplicate', exact: true });
	await expect(duplicate.locator('[data-icon="duplicate"]')).toHaveCount(1);
	await duplicate.click({ timeout: 4000 });
	await expect.poll(async () => ({
		rows: await matchingRows.count(),
		error: await page.locator('#workspace-error').textContent()
	})).toEqual({ rows: 2, error: '' });
	await expect.poll(() => hub.db.db.query(`
		SELECT count(*) AS copies FROM widgets WHERE id!='fixture-record' AND title='Fixture record'
		AND status='Dynamic' AND due='2026-12-10' AND deleted_at IS NULL
	`).get()).toMatchObject({ copies: 1 });
	await page.keyboard.press('Meta+z');
	await expect(matchingRows).toHaveCount(1);
	await row.hover();
	await row.getByRole('checkbox', { name: 'Select Fixture record' }).check();
	await page.keyboard.press('Meta+d');
	await expect.poll(async () => ({
		rows: await matchingRows.count(),
		error: await page.locator('#workspace-error').textContent()
	})).toEqual({ rows: 2, error: '' });
	await page.keyboard.press('Meta+z');
	await expect(matchingRows).toHaveCount(1);
	await row.hover();
	await row.getByRole('checkbox', { name: 'Select Fixture record' }).check();
	await page.getByRole('button', { name: 'Move to trash', exact: true }).click();
	await expect(page.getByRole('dialog', { name: 'Move rows to trash?' })).toHaveCount(0);
	await expect(row).toHaveCount(0);
	await page.keyboard.press('Meta+z');
	await expect(row).toBeVisible();
	await page.keyboard.press('Meta+k');
	const palette = page.getByRole('dialog', { name: 'Search workspace' });
	const query = palette.getByRole('combobox', { name: 'Search workspace' });
	await query.fill('fixture record');
	const matches = palette.getByRole('option');
	await expect(matches.first()).toHaveAttribute('data-result-kind', 'table', { timeout: 4000 });
	await expect(matches.first()).toHaveAttribute('aria-selected', 'true');
	await expect(palette.locator('[data-result-kind="record"]').filter({ hasText: 'Fixture record' })).not.toHaveCount(0);
	await expect(palette.getByRole('listbox')).toHaveAttribute('aria-busy', 'false');
	await query.press('Enter');
	await expect(page.getByRole('heading', { name: 'Fixture record', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Description column' })).toBeVisible();
	await funnel.click();
	await expect(editor).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(editor).toBeHidden();
	const laneBadge = page.locator('[data-record="lane-fixture"] td[data-col="lane"] .pill');
	await expect(laneBadge).toHaveText('Queue');
	await page.evaluate(() => { document.documentElement.dataset.appearance = 'dark'; });
	await expect.poll(() => labelColor(laneBadge)).toBe(colorWhite);
	await page.evaluate(() => { document.documentElement.dataset.appearance = 'light'; });
	await expect.poll(() => labelColor(laneBadge)).not.toBe(colorWhite);
	const toolbarNew = page.locator('#toolbar').getByRole('button', { name: 'New', exact: true });
	await expect(toolbarNew).toBeEnabled();
	await toolbarNew.click();
	const draft = page.locator('#peek .record-title');
	await draft.fill('Created from the toolbar');
	await draft.press('Enter');
	await expect.poll(() => hub.db.db.query("SELECT status FROM fixture_record WHERE description='Created from the toolbar'").get()).toMatchObject({ status: 'To Do' });
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'New page', exact: true }).click();
	const inline = page.getByRole('textbox', { name: 'New page title', exact: true });
	await inline.fill('Created inline');
	await inline.press('Enter');
	await expect.poll(() => hub.db.db.query("SELECT status FROM fixture_record WHERE description='Created inline'").get()).toMatchObject({ status: 'To Do' });
	console.log('Workspace search, record creation, filter edits, clipboard, and table interactions verified.');

} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

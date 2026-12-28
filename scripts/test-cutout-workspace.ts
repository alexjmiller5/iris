import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19623';
if (new URL(origin).hostname !== '127.0.0.1') throw new Error('Use the disposable local workspace.');
const source = process.argv[2];
if (!source) throw new Error('Provide a Soma checkout for the isolated Worker fixture.');
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views', 'view-defaults']);
logDDL(hub.db, `CREATE TABLE iris_preferences (
	id TEXT PRIMARY KEY NOT NULL, key TEXT NOT NULL DEFAULT '', scope TEXT, value TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	deleted_at TEXT, hub_at TEXT
)`);
hub.db.db.exec(`
	INSERT INTO catalog_tables(id,kind,display) VALUES ('iris_preferences','table','id');
	INSERT INTO catalog_properties(id,tbl,col,type) VALUES
		('iris_preferences.key','iris_preferences','key','text'),
		('iris_preferences.scope','iris_preferences','scope','text'),
		('iris_preferences.value','iris_preferences','value','json');
`);
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN scheduled_on TEXT');
if (process.env.IRIS_TEST_PAGE_DEFAULTS) {
	logDDL(
		hub.db,
		'CREATE TABLE catalog_date_defaults(id TEXT PRIMARY KEY,tbl TEXT,col TEXT,time_zone TEXT,day_start_minutes INTEGER,exclude_col TEXT,exclude_values TEXT,created_at TEXT,updated_at TEXT,deleted_at TEXT,hub_at TEXT)'
	);
	hub.db.db
		.exec(`INSERT INTO catalog_tables(id,kind,display) VALUES ('catalog_date_defaults','config','col');
 INSERT INTO catalog_properties(id,tbl,col,type) VALUES ('catalog_date_defaults.tbl','catalog_date_defaults','tbl','text'),('catalog_date_defaults.col','catalog_date_defaults','col','text');
 INSERT INTO catalog_date_defaults(id,tbl,col,time_zone,day_start_minutes,exclude_col,exclude_values,created_at,updated_at) VALUES ('rule','widgets','scheduled_on','UTC',180,'tags','["Fixed"]','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`);
}
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN retired_source TEXT');
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN fragile INTEGER');
hub.db.db.exec(`INSERT INTO catalog_properties (id,tbl,col,label,sort,type)
	VALUES ('widgets.scheduled_on','widgets','scheduled_on','Scheduled on',5,'date'),
	('widgets.retired_source','widgets','retired_source','Retired source',6,'text'),
	('widgets.fragile','widgets','fragile','Fragile',7,'bool');
	UPDATE widgets SET fragile=1 WHERE id='fixture-record';
	UPDATE catalog_properties SET deprecated=1 WHERE id='widgets.retired_source';
	UPDATE widgets SET scheduled_on='2027-02-03' WHERE id='fixture-record';
	UPDATE widgets SET scheduled_on='Undated' WHERE id='legacy-record';`);
hub.db.db.exec(`UPDATE catalog_properties
	SET required = 1, default_value = 'To Do',
	options_sql = 'SELECT ''Dynamic'' AS value UNION ALL SELECT ''Completed'' UNION ALL SELECT ''To Do'''
	WHERE id = 'widgets.status'`);
hub.db.db.query('INSERT INTO views (id,name,tbl,definition) VALUES (?,?,?,?)').run(
	'fixture-view', 'Ready', 'widgets', JSON.stringify({
		version: 2,
		filters: [
			{ column: 'status', op: 'eq', value: 'Dynamic' },
			{ column: 'retired_source', op: 'not_empty' }
		],
		groups: [{ match: 'all', filters: [{ column: 'removed_source', op: 'not_empty' }] }],
		actions: [{ id: 'complete', label: 'Done!', values: { status: 'Completed' } }],
		layout: [{ kind: 'action', id: 'complete' }, { kind: 'column', id: 'title' }]
	})
);
hub.db.db.query("UPDATE catalog_properties SET description=? WHERE id='widgets.quantity'").run(
	'Count the units assigned to this record and update the number when the allocation changes. '.repeat(15)
);
hub.db.db.query('INSERT INTO views (id,name,tbl,definition) VALUES (?,?,?,?)').run(
	'fixture-other-view', 'Unfiltered', 'widgets', JSON.stringify({ version: 2 })
);
hub.db.db.query(
	'INSERT INTO iris_preferences(id,key,scope,value) VALUES (?,?,?,?)'
).run('fixture-record-layout', 'iris.workspace.layout.widgets.fixture-other-view', 'table:widgets',
	JSON.stringify({ recordHidden: ['quantity'] }));
const longTitle = 'fixture_' + '0123456789abcdef'.repeat(8);
const longLabel = 'external_provider_account_reference_identifier';
hub.db.db.query("UPDATE widgets SET title=? WHERE id='legacy-record'").run(longTitle);
hub.db.db.query("UPDATE catalog_properties SET label=? WHERE id='widgets.body'").run(longLabel);
const cdp = process.env.IRIS_TEST_CDP;
const browser = cdp
	? await chromium.connectOverCDP(cdp)
	: await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
const page = cdp
	? browser.contexts().flatMap((context) => context.pages()).find((page) => new URL(page.url()).origin === origin)
	: await browser.newPage({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true });
if (!page) throw new Error('Open the isolated cutout-smoke page before running through CDP.');
const tab = await page.context().newCDPSession(page);
const setOffline = (offline: boolean) => tab.send('Network.emulateNetworkConditions', {
	offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1
});
try {
	await tab.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
	const errors: string[] = [];
	// The self-signed fixture origin cannot register the service worker.
	page.on('pageerror', (error) => /ServiceWorker/.test(error.message) || errors.push(error.message));
	// Exercise the page-only connection fallback as well as the signed-in build's test.
	await page.route(origin + '/api/soma-session', (route) => route.fulfill({ status: 503 }));
	await page.goto(origin);
	await expect(page).toHaveURL(/\/workspace/);
	const connect = page.getByRole('button', { name: 'Connect to a hub', exact: true });
	await expect(connect).toBeVisible();
	await expect(page.locator('.iris-workspace')).toHaveClass(/sidebar-closed/);
	await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
	await expect(page.locator('.iris-workspace #sidebar')).toBeVisible();
	await expect(page.getByText('Refresh the brand guidelines', { exact: true })).toHaveCount(0);
	await connect.click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	const link = await approval.getAttribute('href');
	if (!link) throw new Error('Approval link missing.');
	expect((await hub.approve(link)).status).toBe(200);
	await page.getByRole('button', { name: 'Widgets', exact: true }).click();
	if (process.env.IRIS_TEST_PAGE_DEFAULTS) {
		const pencil = page.getByRole('button', { name: 'New page defaults', exact: true });
		await expect(pencil).toBeVisible();
		await expect(page.locator('#toolbar .new-button')).toHaveCSS('height', '28px');
		for (const width of [390, 1600])
			for (const colorScheme of ['dark', 'light'] as const) {
				await page.setViewportSize({ width, height: 850 });
				await page.emulateMedia({ colorScheme });
				await pencil.click();
				const box = await page.locator('#menu .page-defaults').boundingBox();
				expect(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 850).toBe(
					true
				);
				await page.keyboard.press('Escape');
			}
		await pencil.click();
		const defaults = page.locator('#menu');
		await expect(defaults.locator('[data-default-field]')).toHaveCount(7);
		await expect(defaults).not.toContainText('Retired source');
		await expect(defaults.locator('[data-default-field=status]')).toContainText('To Do');
		await expect(defaults.locator('[data-default-field=scheduled_on]')).toContainText('Today');
		await expect(defaults).toContainText('03:00');
		await defaults.getByPlaceholder('Find a property').fill('Quantity');
		await defaults.locator('[data-default-field=quantity]').click();
		await defaults.getByLabel('Default for Quantity').fill('17');
		await page.keyboard.press('Enter');
		await page.keyboard.press('Escape');
		await page.locator('#toolbar [data-action=new-page]').click();
		await expect(page.locator('#peek [data-field=quantity]')).toContainText('17');
		await page.getByRole('button', { name: 'Close page', exact: true }).click();

		await expect
			.poll(
				() =>
					(
						hub.db.db
							.query(
								"select value from iris_preferences where key='iris.workspace.page-defaults.widgets'"
							)
							.get() as { value: string } | null
					)?.value,
				{ timeout: 20000 }
			)
			.toContain('17');
		await page.reload();
		await page.getByRole('button', { name: 'Reconnect to Soma', exact: true }).click();
		await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Reconnect' }).click();
		await expect(page.getByLabel('Hub address')).toHaveValue(hub.server.url.origin);
		await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
		await expect(approval).toBeVisible();
		expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
		await expect(page.locator('#workspace-sync')).toHaveAttribute(
			'data-tone',
			/^(clean|syncing|queued|review)$/,
			{ timeout: 20_000 }
		);
		await expect(page.getByRole('button', { name: 'Add property', exact: true })).toBeEnabled();

		await page.getByRole('tab', { name: 'Unfiltered', exact: true }).click();
		const hide = defaults.getByRole('button', { name: 'Hide in view' });
		const statusHeader = page.getByRole('button', { name: 'Status column', exact: true });
		await statusHeader.click();
		await hide.click();
		await expect(statusHeader).toHaveCount(0);
		await pencil.click();
		await expect(defaults.locator('[data-default-field=quantity]')).toContainText('17');
		await defaults.locator('[data-default-field=status]').click();
		await defaults.getByText('Completed', { exact: true }).click();
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: 'New page', exact: true }).click();
		const draft = page.getByRole('textbox', { name: 'New page title', exact: true });
		await draft.fill('Created with hidden status');
		await draft.press('Enter');
		await expect
			.poll(
				() =>
					(
						hub.db.db
							.query(
								"SELECT status FROM widgets WHERE quantity=17 AND title = 'Created with hidden status'"
							)
							.get() as { status: string } | null
					)?.status,
				{ timeout: 20_000 }
			)
			.toBe('Completed');

		expect(errors).toEqual([]);
		console.log('Passed defaults');
	} else {
	const row = page.locator('[data-record="fixture-record"]');
	const filterTool = page.locator('#toolbar').getByRole('button', { name: 'Filter', exact: true });
	await expect(filterTool).toHaveClass(/\bon\b/);
	await page.locator('#filterbar').getByRole('button', { name: 'Status: Dynamic', exact: true }).click();
	const filters = page.getByRole('dialog', { name: 'Filters', exact: true });
	await expect(filters.getByRole('button', { name: 'Property: Status' })).toBeVisible();
	await expect(page.locator('#filterbar')).not.toContainText(/retired_source|removed_source|Retired source/);
	await expect(filters).not.toContainText(/retired_source|removed_source|Retired source/);
	await page.keyboard.press('Escape');
	await expect(row).toContainText('Fixture record', { timeout: 45_000 });
	console.log('Saved filters omit dropped and deprecated properties and apply the remaining rule.');

	await expect(row.locator('td[data-col="scheduled_on"]')).toHaveText('Feb 3, 2027');
	await expect(page.locator('[data-record="legacy-record"] td[data-col="scheduled_on"]')).toHaveText('Undated');
	await expect(row.locator('td[data-col="fragile"] svg')).toHaveAttribute('data-icon', 'checkbox');
	await expect(page.locator('[data-record="legacy-record"] td[data-col="fragile"] svg')).toHaveAttribute('data-icon', 'square');
	const legacy = page.locator('[data-record="legacy-record"]');
	await legacy.locator('td[data-col="name"]').hover();
	await legacy.getByRole('button', { name: 'Open ' + longTitle, exact: true }).click();
	const peek = page.getByRole('dialog', { name: 'Record page' });
	await expect(peek.locator('[data-sync-field="quantity"]')).toBeVisible();
	const assertReadable = async () => {
		const label = peek.getByText(longLabel, { exact: true });
		const value = peek.getByRole('button', { name: longLabel + ' for ' + longTitle });
		const valueLeft = (await value.boundingBox())!.x;
		expect(await label.evaluate((element) => {
			const range = document.createRange();
			range.selectNodeContents(element);
			return range.getBoundingClientRect().right;
		})).toBeLessThan(valueLeft);
		const title = peek.getByRole('textbox', { name: 'Page title' });
		await expect(title).toHaveValue(longTitle);
		expect(
			await title.evaluate(
				(element) =>
					element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight + 1
			)
		).toBe(true);
	};
	await assertReadable();
	await peek.getByRole('button', { name: 'Side view', exact: true }).click();
	await assertReadable();
	await peek.getByRole('button', { name: 'Center view', exact: true }).click();
	const titleEditor = peek.getByRole('textbox', { name: 'Page title' });
	const editedTitle = longTitle + '-updated';
	await titleEditor.fill(editedTitle);
	await titleEditor.press('Enter');
	await expect(legacy.getByRole('button', { name: 'Open ' + editedTitle })).toHaveCount(1);
	await peek.getByRole('button', { name: 'Close page', exact: true }).click();
	const headers = page.locator('#database thead th[data-col]');
	await expect(headers.nth(0)).toHaveText('Done!');
	await expect(headers.nth(1)).toHaveText('Title');
	await expect(headers.filter({ hasText: 'Quantity' }).locator('svg').first()).toHaveAttribute('data-icon', 'hash');
	await expect(headers.filter({ hasText: 'Tags' }).locator('svg')).toHaveAttribute('data-icon', 'tags');
	const quantityHeader = page.getByRole('button', { name: 'Quantity column', exact: true });
	const columnOrder = () => headers.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-col')));
	const originalOrder = await columnOrder();
	const dateHeader = page.getByRole('button', { name: 'Scheduled on column', exact: true });
	async function dragColumn(source: typeof quantityHeader, target: typeof quantityHeader, side = 0.75) {
		const start = (await source.boundingBox())!;
		const end = (await target.boundingBox())!;
		await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
		await page.mouse.down();
		await page.mouse.move(end.x + end.width * side, end.y + end.height / 2, { steps: 12 });
		await page.mouse.up();
	}
	const doneHeader = headers.filter({ hasText: 'Done!' }).locator('.head-cell');
	const titleHeader = page.getByRole('button', { name: 'Title column', exact: true });
	await dragColumn(doneHeader, titleHeader);
	await expect.poll(columnOrder).toEqual(['name', 'action:complete', ...originalOrder.slice(2)]);
	await page.keyboard.press('Meta+z');
	await expect.poll(columnOrder).toEqual(originalOrder);
	await dragColumn(titleHeader, doneHeader, 0.25);
	await expect.poll(columnOrder).toEqual(['name', 'action:complete', ...originalOrder.slice(2)]);
	await page.keyboard.press('Meta+z');
	await expect.poll(columnOrder).toEqual(originalOrder);
	await dragColumn(quantityHeader, dateHeader);
	await expect.poll(columnOrder).not.toEqual(originalOrder);
	const savedViewLayout = () => hub.db.db.query(
		"SELECT value FROM iris_preferences WHERE key='iris.workspace.layout.widgets.fixture-view' AND deleted_at IS NULL"
	).get() as { value: string } | null;
	await expect.poll(() => savedViewLayout()?.value, { timeout: 20_000 }).toBeTruthy();
	await page.keyboard.press('Meta+z');
	await expect.poll(columnOrder).toEqual(originalOrder);
	await expect.poll(savedViewLayout, { timeout: 20_000 }).toBeNull();
	await expect(legacy.getByRole('button', { name: 'Open ' + editedTitle })).toHaveCount(1);
	await page.getByRole('tab', { name: 'Unfiltered', exact: true }).click();
	await page.getByRole('tab', { name: 'Ready', exact: true }).click();
	await expect.poll(columnOrder).toEqual(originalOrder);
	const readyTab = page.getByRole('tab', { name: 'Ready', exact: true });
	const unfilteredTab = page.getByRole('tab', { name: 'Unfiltered', exact: true });
	await dragColumn(readyTab, unfilteredTab);
	const tabOrder = ['fixture-other-view', 'fixture-view'];
	await expect(page.getByRole('tablist', { name: 'Database views' }).getByRole('tab')).toHaveText(['Unfiltered', 'Ready']);
	await expect.poll(() => {
		const row = hub.db.db.query(
			"SELECT value FROM iris_preferences WHERE key='iris.workspace.view-order.widgets' AND deleted_at IS NULL"
		).get() as { value: string } | null;
		return JSON.parse(row?.value ?? 'null');
	}, { timeout: 20_000 }).toEqual(tabOrder);
	const menu = page.locator('#menu');
	await unfilteredTab.click({ button: 'right' });
	const renameItem = menu.getByRole('button', { name: 'Rename view', exact: true });
	await expect(renameItem.locator('svg[data-icon="pencil"]')).toBeVisible();
	await renameItem.click();
	const rename = page.getByRole('dialog', { name: 'Rename view', exact: true });
	await rename.getByRole('textbox', { name: 'Name' }).fill('Renamed');
	await rename.getByRole('button', { name: 'Save name' }).click();
	await expect(page.getByRole('tablist', { name: 'Database views' }).getByRole('tab')).toHaveText(['Renamed', 'Ready']);
	await expect(readyTab).toHaveAttribute('aria-selected', 'true');
	await expect.poll(() => (hub.db.db.query(
		"SELECT name FROM views WHERE id='fixture-other-view'"
	).get() as { name: string }).name, { timeout: 20_000 }).toBe('Renamed');
	const hide = menu.getByRole('button', { name: 'Hide in view' });
	await quantityHeader.click();
	await expect(hide).toBeVisible();
	expect(await hide.evaluate((button) =>
		button.getBoundingClientRect().bottom <= button.closest('#menu')!.getBoundingClientRect().bottom
	)).toBe(true);
	const heading = page.getByRole('heading', { name: 'Widgets', exact: true });
	expect(await heading.evaluate((title) => {
		const icon = title.previousElementSibling!.getBoundingClientRect();
		const text = title.getBoundingClientRect();
		return icon.right < text.left && icon.top < text.bottom && icon.bottom > text.top;
	})).toBe(true);
	await hide.click();
	await expect(quantityHeader, 'Quantity hides immediately').toHaveCount(0);
	await expect.poll(() => JSON.parse(savedViewLayout()?.value ?? '{}').hidden, { timeout: 20_000 }).toContain('quantity');
	await page.getByRole('tab', { name: 'Renamed', exact: true }).click();
	await expect(quantityHeader).toBeVisible();
	await page.getByRole('tab', { name: 'Ready', exact: true }).click();
	await expect(quantityHeader, 'Quantity stays hidden on returning to Ready').toHaveCount(0);
	await expect(page.locator('#database')).toHaveAttribute('aria-busy', 'false');
	const visibility = menu.getByRole('button', { name: 'Property visibility', exact: true });
	await expect(page.locator('#toolbar [data-action=property-visibility]')).toHaveCount(0);
	await page.getByRole('button', { name: 'View settings', exact: true }).click();
	await expect(menu.getByRole('button', { name: 'Filter', exact: true })).toBeVisible();
	await expect(visibility).toHaveCount(0);
	await page.keyboard.press('Escape');
	// The list belongs to the view that was right-clicked, so that view opens first.
	const renamedTab = page.getByRole('tab', { name: 'Renamed', exact: true });
	await renamedTab.click({ button: 'right' });
	await visibility.click();
	await expect(renamedTab).toHaveAttribute('aria-selected', 'true');
	await expect(menu.getByRole('button', { name: 'Hide Quantity', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(renamedTab).toBeFocused();
	await readyTab.click();
	await expect(readyTab).toHaveAttribute('aria-selected', 'true');
	// Hiding the column the list was opened from keeps the list open.
	await titleHeader.click({ button: 'right' });
	await visibility.click();
	await menu.getByRole('button', { name: 'Show Quantity', exact: true }).click();
	await quantityHeader.click({ button: 'right' });
	await visibility.click();
	await menu.getByRole('button', { name: 'Hide Quantity', exact: true }).click();
	await expect(quantityHeader).toHaveCount(0);
	await expect(menu.getByRole('button', { name: 'Show Quantity', exact: true })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	const defaultItem = menu.getByRole('button', { name: 'Make default view', exact: true });
	const storedDefault = () => (hub.db.db.query(
		"SELECT view_id FROM view_defaults WHERE tbl='widgets' AND deleted_at IS NULL"
	).get() as { view_id: string } | null)?.view_id;
	await readyTab.click({ button: 'right' });
	await defaultItem.click();
	await expect.poll(storedDefault, { timeout: 20_000 }).toBe('fixture-view');
	await readyTab.click({ button: 'right' });
	await expect(menu.getByRole('button', { name: 'Default view', exact: true })).toBeDisabled();
	await expect(defaultItem).toHaveCount(0);
	await page.keyboard.press('Escape');
	await renamedTab.click();
	await expect(renamedTab).toHaveAttribute('aria-selected', 'true');
	// Renamed is the first tab, so only the saved default can bring Ready back.
	await page.locator('#sidebar').getByRole('button', { name: 'Widgets', exact: true }).first().click();
	await expect(readyTab).toHaveAttribute('aria-selected', 'true');
	console.log('A view made default from its menu opens with its table, ahead of the first tab.');
	await readyTab.click({ button: 'right' });
	await visibility.click();
	await menu.getByRole('button', { name: 'Show Quantity', exact: true }).click();
	await expect(menu.getByRole('button', { name: 'Hide Quantity', exact: true })).toBeFocused();
	const grips = menu.locator('[data-grip]');
	const ids = () => page.locator('#database th[data-col]').evaluateAll(cells => cells.map(cell => cell.getAttribute('data-col')));
	const beforeDrag = await ids();
	// Hidden here, yet listed so they can be shown.
	const builtIn = ['created_at', 'updated_at', 'id'];
	await expect.poll(() => grips.evaluateAll(items => items.map(item => item.getAttribute('data-grip')))).toEqual([...beforeDrag, ...builtIn]);
	await grips.nth(1).dragTo(grips.first());
	await expect.poll(ids).toEqual([beforeDrag[1], beforeDrag[0], ...beforeDrag.slice(2)]);
	await expect.poll(() => JSON.parse(savedViewLayout()?.value ?? '{}').order, { timeout: 20_000 })
		.toEqual([beforeDrag[1], beforeDrag[0], ...beforeDrag.slice(2), ...builtIn]);
	await grips.first().press('ArrowDown');
	await expect.poll(ids).toEqual(beforeDrag);
	console.log('Property visibility restored Quantity in the Ready view with keyboard focus retained.');
	await expect(quantityHeader).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	await expect.poll(() => JSON.parse(savedViewLayout()?.value ?? '{}').hidden, { timeout: 20_000 }).toEqual(builtIn);
	await expect(page.locator('#database')).toHaveAttribute('aria-busy', 'false');
	const secondRow = page.locator('[data-record="second-record"]');
	// A sync refresh can replace the focused grid action before its write starts.
	await expect(async () => {
		if (await secondRow.count()) {
			await expect(page.locator('#database')).toHaveAttribute('aria-busy', 'false');
			await secondRow.getByRole('button', { name: 'Done!', exact: true }).click({ timeout: 2_000 });
		}
		await expect(secondRow).toHaveCount(0, { timeout: 2_000 });
	}).toPass({ timeout: 12_000 });
	await expect.poll(() =>
		(hub.db.db.query("SELECT status FROM widgets WHERE id='second-record'").get() as { status: string }).status,
		{ timeout: 20_000 }
	).toBe('Completed');
	const offsets = await row.evaluate((element) =>
		[...element.querySelectorAll<HTMLTableCellElement>('td[data-col]')].map((cell) => {
			const header = element.closest('table')?.querySelector(
				'th[data-col="' + CSS.escape(cell.dataset.col ?? '') + '"]'
			);
			return Math.abs((header?.getBoundingClientRect().left ?? -1000) - cell.getBoundingClientRect().left);
		})
	);
	expect(offsets.length).toBeGreaterThan(1);
	expect(Math.max(...offsets)).toBeLessThan(2);

	if (process.env.IRIS_CUTOUT_SCREENSHOT) await page.screenshot({ path: process.env.IRIS_CUTOUT_SCREENSHOT });
	await setOffline(true);
	expect(await page.evaluate(() => navigator.onLine)).toBe(false);
	const title = row.locator('td[data-col="name"]').getByText('Fixture record', { exact: true });
	await title.click();
	const input = row.getByRole('textbox', { name: 'Title', exact: true });
	await input.fill('Edited in the connected cutout');
	await input.press('Enter');
	await expect(row).toContainText('Edited in the connected cutout');
	const titleOnHub = () => (hub.db.db.query("SELECT title FROM widgets WHERE id='fixture-record'").get() as {
		title: string;
	}).title;
	expect(titleOnHub()).toBe('Fixture record');
	await setOffline(false);
	await expect.poll(titleOnHub, { timeout: 20_000 }).toBe('Edited in the connected cutout');
	await quantityHeader.click();
	await hide.click();
	await expect.poll(() => JSON.parse(savedViewLayout()?.value ?? '{}').hidden, { timeout: 20_000 }).toContain('quantity');
	await page.reload();
	await expect(row).toContainText('Edited in the connected cutout', { timeout: 20_000 });
	await expect(quantityHeader, 'Quantity is hidden on reload').toHaveCount(0);
	await page.getByRole('button', { name: 'Reconnect to Soma', exact: true }).click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Reconnect' }).click();
	await expect(page.getByLabel('Hub address')).toHaveValue(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	await expect(page.locator('#workspace-sync')).toHaveAttribute(
		'data-tone', /^(clean|syncing|queued|review)$/, { timeout: 20_000 }
	);
	await expect(page.getByRole('button', { name: 'Add property', exact: true })).toBeEnabled();
	await row.getByText('Edited in the connected cutout', { exact: true }).click();
	await input.fill('Edited after browser reconnection');
	await input.press('Enter');
	await expect.poll(titleOnHub, { timeout: 20_000 }).toBe('Edited after browser reconnection');
	await page.getByRole('tab', { name: 'Renamed', exact: true }).click();
	const statusHeader = page.getByRole('button', { name: 'Status column', exact: true });
	await statusHeader.click();
	await hide.click();
	await expect(statusHeader).toHaveCount(0);
	await page.getByRole('button', { name: 'New page', exact: true }).click();
	const draft = page.getByRole('textbox', { name: 'New page title', exact: true });
	await draft.fill('Created with hidden status');
	await draft.press('Enter');
	await expect.poll(() => (hub.db.db.query(
		"SELECT status FROM widgets WHERE title = 'Created with hidden status'"
	).get() as { status: string } | null)?.status, { timeout: 20_000 }).toBe('To Do');

	const created = page.getByRole('button', { name: 'Open Created with hidden status', exact: true });
	await created.locator('..').hover();
	await created.click();
	await expect(peek.locator('[data-sync-field="quantity"]')).toHaveCount(0);
	await expect(peek.locator('[data-sync-field="scheduled_on"]')).toBeVisible();
	await expect(quantityHeader).toBeVisible();
	expect(errors).toEqual([]);
	console.log('Iris cutout opened at the normal route, enrolled against Soma, edited offline, synced on reconnect and reopened its replica.');
	}
} finally {
	await setOffline(false);
	await tab.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
	await tab.detach();
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

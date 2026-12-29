import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { logDDL } from './workspace-regression-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'http://127.0.0.1:19617';
const source = process.argv[2];
if (!source) throw new Error('Provide a Soma checkout to run the isolated Worker fixture.');
const hub = await enrollmentHub(source, origin);
logDDL(
	hub.db,
	`CREATE TABLE catalog_log (
	id TEXT PRIMARY KEY, tbl TEXT, row_id TEXT, action TEXT, payload TEXT,
	created_at TEXT, updated_at TEXT, deleted_at TEXT, hub_at TEXT
)`
);
hub.db.db
	.query(
		`INSERT INTO catalog_rules (id,scope,tbl,kind,text,sql,enforce)
	VALUES (?,'table','catalog_properties','invariant',?,?,1)`
	)
	.run(
		'fixture-requires-property-description',
		'New column definitions require a description.',
		`SELECT id FROM changed WHERE deleted_at IS NULL AND trim(coalesce(description,'')) = ''`
	);
hub.db.db.exec(`INSERT INTO catalog_tables(id,kind,display)
	VALUES ('catalog_properties','system','id')`);
const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});
try {
	const page = await browser.newPage({
		ignoreHTTPSErrors: new URL(origin).hostname === '127.0.0.1'
	});
	await page.addInitScript(() => {
		// Replay one write from the old form through the real worker and hub.
		const post = Worker.prototype.postMessage;
		let omitDescription = true;
		Worker.prototype.postMessage = function (message, transfer) {
			if (
				omitDescription &&
				message.method === 'saveCatalogProperty' &&
				message.args.fields.label === 'Review effort'
			) {
				omitDescription = false;
				const { description: _description, ...fields } = message.args.fields;
				message = { ...message, args: { ...message.args, fields } };
				this.addEventListener('message', ({ data }) => {
					if (
						data.result?.rejected?.page?.rejections.some(
							(entry) =>
								entry.table === 'catalog_properties' && entry.submitted.label === 'Review effort'
						)
					) {
						sessionStorage.setItem('fixture-column-rejected', 'true');
					}
				});
			}
			return post.call(this, message, transfer);
		};
	});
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
		.click({ timeout: 45_000 });
	await expect(page.locator('[data-record="fixture-record"]')).toBeVisible({ timeout: 45_000 });
	const add = page.getByRole('button', { name: 'Add property', exact: true });
	await expect(add).toBeEnabled();
	await add.click();
	const panel = page.getByRole('dialog', { name: 'Add property' });
	async function chooseType(name: string) {
		await panel.getByRole('button', { name: /^Property type:/ }).click();
		const search = panel.getByRole('searchbox', { name: 'Search property types' });
		await expect(search).toBeFocused();
		await search.fill(name);
		await panel.getByRole('button', { name, exact: true }).click();
	}

	await expect(panel.getByLabel('Name', { exact: true })).toBeFocused();
	await panel.getByLabel('Name', { exact: true }).fill('Review effort');
	await chooseType('Number');
	const description = panel.getByLabel('Description', { exact: true });
	await description.fill('   ');
	await panel.getByRole('button', { name: 'Add column' }).click();
	await expect(panel.getByRole('alert')).toHaveText('Enter a description for this column.');
	await description.fill('  Estimated effort in hours.  ');
	await panel.getByRole('button', { name: 'Add column' }).click();
	await expect(page.getByRole('button', { name: 'Review effort column' })).toBeVisible();
	await page.waitForFunction(() => sessionStorage.getItem('fixture-column-rejected') === 'true');
	await expect(page.locator('#top')).not.toContainText('edit rejected');
	const sync = page.locator('#workspace-sync');
	await expect(sync).toHaveAccessibleName('Review edits');
	await sync.click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Review edits' }).click();
	const review = page.getByText('1 rejected edit needs attention', { exact: true });
	await expect(review).toBeVisible();
	await review.click();
	await page.getByRole('button', { name: 'Review rejected edit' }).click();
	const record = page.getByRole('dialog', { name: 'Record page' });
	const repair = record.getByRole('textbox', { name: 'Column description', exact: true });
	await expect(record.getByRole('textbox', { name: 'Page title' })).toHaveAttribute('readonly', '');
	await expect(repair).toBeEditable();
	await page.reload();
	await expect(repair).toBeEditable();
	await repair.fill('  Estimated effort in hours.  ');
	await record.getByRole('button', { name: 'Save and retry', exact: true }).click();
	await expect(panel).not.toBeVisible();
	await expect(page.getByRole('button', { name: 'Review effort column' })).toHaveCount(1);
	const getProperty = () =>
		hub.db.db
			.query(
				"SELECT col,type,description FROM catalog_properties WHERE tbl='widgets' AND label='Review effort'"
			)
			.get() as { col: string; type: string } | null;
	await expect
		.poll(getProperty, { timeout: 20_000 })
		.toMatchObject({ type: 'number', description: 'Estimated effort in hours.' });
	const property = getProperty()!;
	expect(
		hub.db.db
			.query('SELECT name,type FROM pragma_table_info(?) WHERE name=?')
			.get('widgets', property.col)
	).toMatchObject({ name: property.col, type: 'REAL' });
	const row = page.locator('[data-record="fixture-record"]');
	await row.getByRole('button', { name: 'Review effort for Fixture record' }).click();
	await page.locator('input.cell-input').fill('12.5');
	await page.locator('input.cell-input').press('Enter');
	await expect
		.poll(
			() =>
				hub.db.db
					.query('SELECT "' + property.col + '" AS value FROM widgets WHERE id=?')
					.get('fixture-record'),
			{ timeout: 20_000 }
		)
		.toEqual({ value: 12.5 });
	await add.click();
	await page.keyboard.press('Escape');
	await expect(panel).not.toBeVisible();
	await add.click();
	await panel.getByLabel('Name', { exact: true }).fill('review effort');
	await description.fill('Milestone reached in the review.');
	await panel.getByRole('button', { name: 'Add column' }).click();
	await expect(panel.getByRole('alert')).toHaveText('A property with this name already exists.');
	await panel.getByLabel('Name', { exact: true }).fill('Review stage');
	await chooseType('Select');
	await panel.getByRole('button', { name: 'Add column' }).click();
	await expect(panel.getByRole('alert')).toHaveText('Enter at least one option.');
	await panel.getByLabel('Options', { exact: true }).fill('Queued\nReleased');
	await panel.getByRole('button', { name: 'Add column' }).click();
	await expect(page.getByRole('button', { name: 'Review stage column' })).toBeVisible();
	await expect
		.poll(
			() =>
				hub.db.db
					.query(
						"SELECT options FROM catalog_properties WHERE tbl='widgets' AND label='Review stage'"
					)
					.get(),
			{ timeout: 20_000 }
		)
		.toEqual({
			options: JSON.stringify([
				{ v: 'Queued', sort: 0 },
				{ v: 'Released', sort: 1 }
			])
		});
	await page.reload();
	await expect(page.getByRole('button', { name: 'Review effort column' })).toBeVisible();
	await expect(row).toContainText('12.5');
	await expect(page.locator('#database th[data-col]').last()).toHaveText('Review stage');
	console.log(
		'Add property creates a synced Soma column and its catalog entry. Values survive reload.'
	);
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

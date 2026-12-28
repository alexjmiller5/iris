import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

// A record opened outside the rows its view shows (search, a link) keeps working Note Files
// after the table refreshes behind it, and follows changes from the hub.
const origin = process.env.IRIS_TEST_ORIGIN ?? 'http://127.0.0.1:19614';
if (new URL(origin).hostname !== '127.0.0.1') throw new Error('Use the disposable local workspace.');
const source = process.argv[2];
if (!source) throw new Error('Usage: bun scripts/test-hidden-record-notes.ts <soma-checkout>');
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views']);
logDDL(hub.db, `CREATE TABLE documents (
	id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))), title TEXT, body TEXT, draft_key TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
	deleted_at TEXT, hub_at TEXT
)`);
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN note_document_ids TEXT');
hub.db.db.exec(`
	INSERT INTO catalog_tables(id,kind,display) VALUES ('documents','table','title');
	INSERT INTO catalog_properties(id,tbl,col,label,type,ref_table) VALUES
		('documents.title','documents','title','Title','text',NULL),
		('documents.body','documents','body','Body','markdown',NULL),
		('documents.draft_key','documents','draft_key','Draft key','text',NULL),
		('widgets.note_document_ids','widgets','note_document_ids','Note Files','multi_ref','documents');
	INSERT INTO documents(id,title,body) VALUES ('note-one','First note','Body of the first note');
	UPDATE widgets SET note_document_ids='["note-one"]' WHERE id='second-record';
`);
hub.db.db.query('INSERT INTO views (id,name,tbl,definition) VALUES (?,?,?,?)').run(
	'narrow', 'Narrow', 'widgets',
	JSON.stringify({ version: 2, filters: [{ column: 'title', op: 'ne', value: 'Second record' }] })
);
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, ignoreHTTPSErrors: true });
	page.setDefaultTimeout(15000);
	await page.route(origin + '/api/soma-session', (route) => route.fulfill({ status: 503 }));
	await page.goto(origin);
	await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
	await page.getByRole('button', { name: 'Connect to a hub', exact: true }).click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const link = await page.getByRole('link', { name: 'Open approval page' }).getAttribute('href');
	expect((await hub.approve(link!)).status).toBe(200);
	await page.getByRole('button', { name: 'Widgets', exact: true }).click();
	const grid = page.locator('#database');
	await expect(grid.getByText('Fixture record', { exact: true })).toBeVisible();
	await expect(grid.getByText('Second record', { exact: true })).toHaveCount(0);
	await page.evaluate(() => (window as any).restoreNavigation({ table: 'widgets', view: 'narrow', row: 'second-record' }));
	const peek = page.locator('#peek');
	const chip = peek.locator('.file-property');
	await expect(chip).toHaveText('First note');

	// A sync elsewhere refreshes the table behind the open record, once its title loses focus.
	await peek.locator('.record-title').blur();
	hub.db.db.exec(`UPDATE widgets SET title='Renamed elsewhere',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),hub_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id='fixture-record'`);
	await hub.changed(['widgets']);
	await expect(grid.getByText('Renamed elsewhere', { exact: true })).toBeVisible();

	const dialog = page.locator('#resource-dialog');
	await chip.click();
	await expect(dialog.locator('#resource-editor')).toContainText('Body of the first note');
	await expect(dialog.locator('#resource-error')).toBeHidden();
	if (process.env.IRIS_TEST_SHOT) await page.screenshot({ path: process.env.IRIS_TEST_SHOT });
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();

	// The open record itself follows the hub too.
	hub.db.db.exec(`INSERT INTO documents(id,title,body,hub_at) VALUES ('note-two','Second note','Body two',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
		UPDATE widgets SET note_document_ids='["note-one","note-two"]',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),hub_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id='second-record'`);
	await hub.changed(['documents', 'widgets']);
	await expect(chip).toHaveText(['First note', 'Second note']);
	await chip.nth(1).click();
	await expect(dialog.locator('#resource-editor')).toContainText('Body two');
	console.log('Note Files stay usable on a record outside its view.');
} finally {
	await browser.close();
	hub.server.stop(true);
}

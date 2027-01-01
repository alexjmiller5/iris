import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

// Approval closes at once, each table shows and edits as it arrives, a column change
// pulls only changed rows, and a table over the download limit syncs only while open.
const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19621';
const source = process.argv[2];
if (!source || !['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
	throw new Error('Provide a Soma checkout and a loopback Iris origin.');
const pulls: { table: string; since: string; rows: number }[] = [];
const offers: string[] = [];
const held = new Map<string, Promise<void>>();
const hub = await enrollmentHub(
	source,
	origin,
	async (request) => {
		offers.push(request.headers.get('Sec-WebSocket-Protocol') ?? '');
		if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/rows/pull') return;
		await held.get((await request.clone().json()).table);
	},
	async (request, response) => {
		const { pathname } = new URL(request.url);
		if (request.method !== 'POST' || !['/v1/cursor', '/v1/rows/pull', '/v1/stats'].includes(pathname))
			return response;
		const data = await response.clone().json();
		// One table per request, so a held table is the only thing waiting.
		if (pathname === '/v1/cursor') delete data.pull_batch;
		// The provenance log is over the download limit.
		else if (pathname === '/v1/stats') data.tables.provenance = 60_000;
		else {
			const { table, since } = await request.json();
			pulls.push({ table, since, rows: data.rows?.length });
		}
		return new Response(JSON.stringify(data), { status: response.status, headers: response.headers });
	}
);
await installCoreSchemas(hub.db, source, ['saved-views', 'view-defaults', 'sidebar-pins']);
const system =
	'id TEXT PRIMARY KEY,created_at TEXT,updated_at TEXT,deleted_at TEXT,hub_at TEXT';
const stamp = '2026-01-01T00:00:00.000Z';
for (const [table, column] of [['zoo', 'title'], ['provenance', 'to_ref']]) {
	logDDL(hub.db, `CREATE TABLE ${table} (${system},${column} TEXT)`);
	hub.db.db.query("INSERT INTO catalog_tables(id,kind,display) VALUES (?,'table',?)").run(table, column);
	hub.db.db
		.query("INSERT INTO catalog_columns(id,tbl,col,label,sort,type) VALUES (?,?,?,?,0,'text')")
		.run(`${table}.${column}`, table, column, column === 'title' ? 'Title' : 'Record');
	hub.db.db
		.query(`INSERT INTO ${table}(id,created_at,updated_at,hub_at,${column}) VALUES (?,?,?,?,?)`)
		.run(`${table}-1`, stamp, stamp, stamp, `${table} row one`);
}
hub.db.db
	.query('INSERT INTO sidebar_pins(id,tbl,position,created_at,updated_at,hub_at) VALUES (?,?,?,?,?,?)')
	.run('pin:v1:77696467657473', 'widgets', 0, stamp, stamp, stamp);
const first = Promise.withResolvers<void>();
const widgets = Promise.withResolvers<void>();
const zoo = Promise.withResolvers<void>();
held.set('catalog_columns', first.promise);
held.set('widgets', widgets.promise);
held.set('zoo', zoo.promise);
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true, args: ['--ignore-certificate-errors'] });
const context = await browser.newContext({
	ignoreHTTPSErrors: true,
	...(process.env.IRIS_TEST_PHONE && {
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true
	})
});
const shot = async (name: string) => {
	if (process.env.IRIS_TEST_SHOTS) await page.screenshot({ path: `${process.env.IRIS_TEST_SHOTS}/${name}.png` });
};
const page = await context.newPage();
let wakes = 0;
page.on('websocket', (socket) =>
	socket.on('framereceived', ({ payload }) => void (String(payload).includes('"seq"') && wakes++))
);
page.setDefaultTimeout(15_000);
try {
	await page.goto(origin + '/workspace');
	const sync = page.locator('#workspace-sync');
	const panel = page.locator('#workspace-sync-panel');
	const dialog = page.getByRole('dialog', { name: 'Connect to a hub' });
	await expect(sync).toHaveAccessibleName('Connect to a hub');
	await sync.click();
	await panel.getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);

	// Not one row has arrived yet: the window is already gone and the approval stands.
	await expect(dialog).toBeHidden({ timeout: 12_000 });
	await expect(sync).toHaveAttribute('data-tone', 'syncing');
	await shot('1-approved');

	first.resolve();
	const heading = page.locator('#heading');
	await expect(heading).toContainText('Widgets');
	const ghosts = page.locator('#database .ghost-row');
	await expect(ghosts).toHaveCount(6);
	await expect(ghosts.first()).toBeVisible();
	await expect(page.locator('body')).not.toContainText(/downloading|as they download/i);
	await shot('2-downloading');
	widgets.resolve();
	const row = page.locator('[data-record="fixture-record"]');
	await expect(row).toBeVisible();
	await expect(ghosts).toHaveCount(0);
	await shot('3-arrived');
	// Another table is still on its way, and this one already takes edits.
	await expect(sync).toHaveAttribute('data-tone', 'syncing');
	await row.getByRole('button', { name: 'Title for Fixture record' }).click();
	const editor = row.getByRole('textbox', { name: 'Title' });
	await editor.fill('Edited during the download');
	await editor.press('Enter');
	await expect(row).toContainText('Edited during the download');
	expect(hub.db.db.query('SELECT title FROM widgets WHERE id=?').get('fixture-record')).toEqual({
		title: 'Fixture record'
	});
	zoo.resolve();
	const title = () => hub.db.db.query('SELECT title FROM widgets WHERE id=?').get('fixture-record');
	await expect.poll(title).toEqual({ title: 'Edited during the download' });
	await expect(sync).toHaveAccessibleName('Up to date');
	expect(hub.requests.filter((r) => r.path === '/v1/session' && r.method === 'POST')).toEqual([]);

	// One changed row after a column change is one row down, not the whole table.
	await page.waitForTimeout(2500);
	pulls.length = 0;
	logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN color TEXT');
	const now = new Date().toISOString();
	hub.db.db.query('UPDATE widgets SET color=?,updated_at=?,hub_at=? WHERE id=?').run('red', now, now, 'second-record');
	const evidence = hub.db.db.query(
		"INSERT INTO provenance(id,created_at,updated_at,hub_at,to_ref) VALUES ('provenance-2',?,?,?,'fresh log row')"
	);
	evidence.run(now, now, now);
	hub.changed();
	await expect.poll(() => pulls.filter((p) => p.table === 'widgets').length).toBeGreaterThan(0);
	await expect(sync).toHaveAccessibleName('Up to date');
	const again = pulls.filter((p) => p.table === 'widgets');
	expect(again.every((p) => p.since !== '')).toBe(true);
	expect(again[0].rows).toBeLessThanOrEqual(2);
	expect(pulls.filter((p) => p.table === 'provenance')).toEqual([]);

	// New table titles show as soon as they arrive, while a later table is still on its way.
	const sidebarZoo = page.locator('#sidebar [data-table="zoo"]').first();
	await expect(sidebarZoo).toContainText('Zoo');
	const later = Promise.withResolvers<void>();
	held.set('zoo', later.promise);
	const renamed = new Date().toISOString();
	logDDL(hub.db, 'ALTER TABLE catalog_tables ADD COLUMN label TEXT');
	hub.db.db
		.query("UPDATE catalog_tables SET label='Animal Parks',updated_at=?,hub_at=? WHERE id='zoo'")
		.run(renamed, renamed);
	hub.db.db.query("UPDATE zoo SET title='Later',updated_at=?,hub_at=? WHERE id='zoo-1'").run(renamed, renamed);
	hub.changed();
	await expect(sidebarZoo).toContainText('Animal Parks', { timeout: 5_000 });
	await expect(sync).toHaveAttribute('data-tone', 'syncing');
	later.resolve();
	await expect(sync).toHaveAccessibleName('Up to date');

	// Opening the log brings it up to date.
	await page.evaluate(() => (window as any).openLocalTable('provenance'));
	await expect(page.locator('#database')).toContainText('fresh log row');
	expect(pulls.some((p) => p.table === 'provenance' && p.since !== '')).toBe(true);
	// The hub's wake socket worked throughout, and never carried the device token.
	expect(wakes).toBeGreaterThan(0);
	const sockets = offers.filter(Boolean);
	expect(sockets.length).toBeGreaterThan(0);
	expect(sockets.every((offer) => /^soma-changes-v1, ?soma-ticket\.[0-9a-f.]+$/.test(offer))).toBe(true);
	console.log('Verified background download, early edits, column changes and on-demand logs.');
} catch (error) {
	await shot('failed');
	console.log(pulls, await page.locator('body').innerText());
	throw error;
} finally {
	for (const gate of [first, widgets, zoo]) gate.resolve();
	await browser.close();
	hub.server.stop(true);
}
process.exit(0);

import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { logDDL } from './workspace-regression-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19621';
const source = process.argv[2];
if (!source || !['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
	throw new Error('Provide a Soma checkout and a loopback Iris origin.');
let held: { path: string; started: () => void; release: Promise<void> } | undefined;
const hub = await enrollmentHub(source, origin, async (request) => {
	if (!held || request.method !== 'POST' || new URL(request.url).pathname !== held.path) return;
	const delay = held;
	held = undefined;
	delay.started();
	await delay.release;
});
logDDL(hub.db, 'ALTER TABLE widgets ADD COLUMN related TEXT');
hub.db.db.exec(`INSERT INTO catalog_columns (id,tbl,col,label,sort,type,ref_table)
	VALUES ('widgets.related','widgets','related','Related record',8,'ref','widgets')`);
const body = 'A wrapped description that stays visible while editing the cell. '.repeat(6).trim();
const longTitle = 'Fixture record with a title long enough to wrap when edited and fill a tall row';
hub.db.db.query('UPDATE widgets SET title=?, body=? WHERE id=?').run(longTitle, body, 'fixture-record');
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true, args: ['--ignore-certificate-errors'] });
const context = await browser.newContext({ ignoreHTTPSErrors: true });
try {
	let page = await context.newPage();
	await page.goto(origin + '/workspace');
	let sync = page.locator('#workspace-sync');
	await expect(sync).toHaveAccessibleName('Connect to a hub');
	await expect(sync).toHaveText('');
	await sync.click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	const row = page.locator('[data-record="fixture-record"]');
	await expect(row).toBeVisible({ timeout: 45_000 });
	const titleCell = row.getByRole('button', { name: 'Title for ' + longTitle });
	const titleHeight = (await titleCell.boundingBox())!.height;
	await titleCell.click();
	const titleEditor = row.getByRole('textbox', { name: 'Title' });
	expect((await titleEditor.boundingBox())!.height).toBeGreaterThan(titleHeight);
	await titleEditor.press('Escape');
	await page.getByRole('button', { name: 'Body column', exact: true }).click();
	await page.getByRole('button', { name: 'Wrap text', exact: true }).click();
	const cell = row.getByRole('button', { name: 'Body for ' + longTitle });
	const previousHeight = (await cell.boundingBox())!.height;
	const statusCell = row.locator('td[data-col="status"]');
	const restingColor = await statusCell.evaluate((td) => getComputedStyle(td).backgroundColor);
	await statusCell.hover({ position: { x: 12, y: 65 } });
	await expect(row.locator('.selection-mark')).toHaveCSS('opacity', '1');
	await expect(statusCell).not.toHaveCSS('background-color', restingColor);
	await expect(statusCell).toHaveCSS('cursor', 'pointer');
	await statusCell.click({ position: { x: 12, y: 65 } });
	await expect(page.locator('#menu .choice-picker')).toBeVisible();
	await page.keyboard.press('Escape');
	expect(await titleCell.locator('.cell-text').evaluate((text) => text.getBoundingClientRect().height))
		.toBeGreaterThan(28);
	expect(previousHeight).toBeGreaterThan(50);
	await cell.click();
	const editor = row.getByRole('textbox', { name: 'Body', exact: true });
	await expect(editor).toHaveValue(body);
	expect((await editor.boundingBox())!.height).toBeGreaterThanOrEqual(previousHeight - 1);
	await editor.press('Escape');

	const cookie = (await context.cookies()).find((entry) => entry.name === '__Host-iris-soma');
	expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict' });
	expect(cookie!.expires).toBeGreaterThan(Date.now() / 1000);
	expect((await context.request.post(origin + '/api/soma-session', {
		headers: { Origin: 'https://different-origin.example.test' }
	})).status()).toBe(403);
	await page.reload();
	await expect(sync).toHaveAccessibleName('Up to date', { timeout: 30_000 });
	await expect(sync).toHaveText('');
	const animation = await page.evaluate(() => {
		const surface = window as unknown as {
			irisWorkspaceBackend: { syncIndicator: () => unknown };
			irisWorkspaceConnectionChanged: () => void;
		};
		const original = surface.irisWorkspaceBackend.syncIndicator;
		const preview = (tone: string) => {
			surface.irisWorkspaceBackend.syncIndicator = () => ({ tone, label: tone, detail: '' });
			surface.irisWorkspaceConnectionChanged();
			const svg = document.querySelector('#workspace-sync svg')!;
			const style = getComputedStyle(svg);
			return [style.animationName, style.animationIterationCount];
		};
		try {
			return [preview('syncing'), preview('reconnect')];
		} finally {
			surface.irisWorkspaceBackend.syncIndicator = original;
			surface.irisWorkspaceConnectionChanged();
		}
	});
	expect(animation).toEqual([['iris-sync-spin', 'infinite'], ['iris-sync-jiggle', '1']]);
	await page.waitForFunction(() => navigator.serviceWorker?.controller !== null);
	await page.close();
	await context.setOffline(true);
	page = await context.newPage();
	await page.goto(origin + '/workspace?table=widgets&row=fixture-record');
	sync = page.locator('#workspace-sync');
	const recordPage = page.getByRole('dialog', { name: 'Row details' });
	await expect(recordPage).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(recordPage).toBeHidden();
	const offlineRow = page.locator('[data-record="fixture-record"]');
	await offlineRow.getByRole('button', { name: 'Title for ' + longTitle }).click();
	const offlineTitle = offlineRow.getByRole('textbox', { name: 'Title' });
	await offlineTitle.fill('Saved after opening offline');
	await offlineTitle.press('Enter');
	await expect(offlineRow).toContainText('Saved after opening offline');
	await expect(sync).toHaveAccessibleName('Offline');
	await sync.click();
	await expect(page.locator('#workspace-sync-panel')).toContainText('1 change saved on this device.');
	expect(hub.db.db.query('SELECT title FROM widgets WHERE id=?').get('fixture-record')).toEqual({
		title: longTitle
	});
	await page.close();
	await context.setOffline(false);
	page = await context.newPage();
	await page.goto(origin + '/workspace');
	sync = page.locator('#workspace-sync');
	const panel = page.locator('#workspace-sync-panel');
	await expect.poll(() => hub.db.db.query('SELECT title FROM widgets WHERE id=?').get('fixture-record'), {
		timeout: 20_000
	}).toEqual({ title: 'Saved after opening offline' });
	await expect(sync).toHaveAccessibleName('Up to date');
	const sending = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	held = {path:'/v1/rows/push', started: sending.resolve, release: release.promise};
	const syncedRow = page.locator('[data-record="fixture-record"]');
	async function editTitle(current: string, target: string) {
		await syncedRow.getByRole('button', { name: 'Title for ' + current }).click();
		const editor = syncedRow.getByRole('textbox', { name: 'Title' });
		await editor.fill(target);
		await editor.press('Enter');
	}
	try {
		await editTitle('Saved after opening offline', 'First edit while online');
		await expect(syncedRow).toContainText('First edit while online');
		await expect.poll(() => held === undefined, { timeout: 5_000 }).toBe(true);
		await sending.promise;
		await sync.click();
		await expect(panel).toContainText('Sending Widgets');
		await expect(panel).toContainText(/\d+ of \d+ tables checked/);
		await expect(panel).toContainText(/rows? received this sync/);
		await page.keyboard.press('Escape');
		await editTitle('First edit while online', 'Newer edit before acknowledgment');
		await expect(syncedRow).toContainText('Newer edit before acknowledgment', { timeout: 2_500 });
	} finally {
		release.resolve();
	}
	await expect.poll(() => hub.db.db.query('SELECT title FROM widgets WHERE id=?').get('fixture-record'), {
		timeout: 20_000
	}).toEqual({ title: 'Newer edit before acknowledgment' });
	await expect(sync).toHaveAccessibleName('Up to date');
	const pulling = Promise.withResolvers<void>();
	const finishPull = Promise.withResolvers<void>();
	held = {path:'/v1/rows/pull', started: pulling.resolve, release: finishPull.promise};
	const remoteEdit = await fetch(new URL('/v1/rows/push', hub.server.url), {
		method: 'POST',
		headers: {Authorization: 'Bearer fixture', 'Content-Type': 'application/json'},
		body: JSON.stringify({table:'widgets',columns:['id','updated_at','quantity'],
			rows:[{id:'fixture-record',updated_at:new Date().toISOString(),quantity:51}]})
	});
	expect(remoteEdit.ok).toBe(true);
	try {
		await expect.poll(() => held === undefined, { timeout: 5_000 }).toBe(true);
		await pulling.promise;
		await sync.click();
		await expect(panel).toContainText('Receiving Widgets');
		await expect(panel).toContainText('0 rows received this sync');
		await page.keyboard.press('Escape');
		await editTitle('Newer edit before acknowledgment','Saved while pulling');
		await expect(syncedRow).toContainText('Saved while pulling', { timeout: 2_500 });
		await sync.click();
	} finally {
		finishPull.resolve();
	}
	await expect.poll(() => hub.db.db.query('SELECT title,quantity FROM widgets WHERE id=?').get('fixture-record'), {
		timeout: 20_000
	}).toEqual({ title: 'Saved while pulling', quantity: 51 });
	await expect(sync).toHaveAccessibleName('Up to date');
	await expect(panel).toBeVisible();
	await expect(panel).toContainText('All changes are synced to Soma.');
	await page.keyboard.press('Escape');
	// Iris refuses an edit made on a row it has not redrawn since the pull.
	await expect(syncedRow.getByRole('button', {name:/^Quantity for/})).toHaveText('51');
	await context.setOffline(true);
	await syncedRow.getByRole('button', {
		name:'Add to Related record'
	}).click();
	await page.getByRole('textbox', {name:'Search Related record'}).fill('Second record');
	await page.getByRole('button', {name:'Second record',exact:true}).click();
	await expect(syncedRow.getByRole('button', {name:'Open Second record'})).toBeVisible();
	await editTitle('Saved while pulling','Title with deleted link');
	await expect(syncedRow).toContainText('Title with deleted link');

	const deleted = new Date(Date.now() + 50).toISOString();
	const tombstone = await fetch(new URL('/v1/rows/push', hub.server.url), {
		method: 'POST',
		headers: {Authorization: 'Bearer fixture', 'Content-Type': 'application/json'},
		body: JSON.stringify({table:'widgets',columns:['id','updated_at','deleted_at'],
			rows:[{id:'second-record',updated_at:deleted,deleted_at:deleted}]})
	});
	expect(tombstone.ok).toBe(true);
	await context.setOffline(false);
	await expect.poll(() => hub.db.db.query('SELECT title,related FROM widgets WHERE id=?').get('fixture-record'), {
		timeout: 20_000
	}).toEqual({ title: 'Title with deleted link', related: null });
	await expect(sync).toHaveAccessibleName('Up to date');
	// An open row focuses its title, which holds back table updates, so let the merged row arrive first.
	await expect(syncedRow.getByRole('button', {name:'Add to Related record'})).toBeVisible({ timeout: 20_000 });
	await expect(page.locator('[data-record="second-record"]')).toHaveCount(0);
	// The Open button takes clicks only while its cell is hovered.
	await syncedRow.locator('td[data-col="name"]').hover();
	await syncedRow.getByRole('button', {name:'Open Title with deleted link'}).click();
	const issue = page.getByText('The linked record was deleted or is unavailable.', {exact:true});
	await expect(issue).toBeVisible();
	await expect(page.getByRole('dialog', {name:'Row details'}).getByRole('button', {
		name:'Add to Related record'
	})).toHaveAccessibleDescription('The linked record was deleted or is unavailable.');
	await page.getByRole('dialog', {name:'Row details'}).getByRole('button', {
		name:'Add to Related record'
	}).click();
	await page.getByRole('textbox', {name:'Search Related record'}).fill('Legacy record');
	await page.getByRole('button', {name:'Legacy record',exact:true}).click();
	await expect(issue).toHaveCount(0);
	await expect.poll(() => hub.db.db.query('SELECT related FROM widgets WHERE id=?').get('fixture-record'), {
		timeout: 20_000
	}).toEqual({ related: 'legacy-record' });

	await page.keyboard.press('Escape');
	await sync.click();
	await panel.getByRole('button', { name: 'Connection settings' }).click();
	await page.getByRole('button', { name: 'Sign out of Soma', exact: true }).click();
	await expect(sync).toHaveAccessibleName('Reconnect to Soma');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.reload();
	await expect(sync).toHaveAccessibleName('Reconnect to Soma');
	await expect(sync.locator('svg')).toHaveCSS('animation-name', 'none');
	expect((await context.cookies()).some((entry) => entry.name === cookie!.name)).toBe(false);
	expect((await context.request.post(origin + '/api/soma-session', {
		headers: { Origin: origin, Cookie: cookie!.name + '=' + cookie!.value }
	})).status()).toBe(204);
	console.log('Verified offline launch and restart, nonblocking edits, deleted-link recovery, and sign-out.');
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

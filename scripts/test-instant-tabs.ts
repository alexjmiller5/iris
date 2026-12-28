import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

// Opening a table from search shows its tab, title, views and columns before any row
// arrives, and more tables open back to back while the earlier ones still load.
const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19621';
const source = process.argv[2];
if (!source || !['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
	throw new Error('Provide a Soma checkout and a loopback Iris origin.');
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views', 'view-defaults', 'sidebar-pins']);
const stamp = '2026-01-01T00:00:00.000Z';
const names = ['alpha', 'bravo', 'charlie', 'delta'];
for (const name of names) {
	const table = name + '_fixture';
	logDDL(
		hub.db,
		`CREATE TABLE ${table} (id TEXT PRIMARY KEY,created_at TEXT,updated_at TEXT,deleted_at TEXT,hub_at TEXT,title TEXT,${name}_note TEXT)`
	);
	hub.db.db.query("INSERT INTO catalog_tables(id,kind,display) VALUES (?,'table','title')").run(table);
	for (const col of ['title', name + '_note'])
		hub.db.db
			.query("INSERT INTO catalog_properties(id,tbl,col,label,type) VALUES (?,?,?,?,'text')")
			.run(`${table}.${col}`, table, col, col);
	for (let n = 0; n < 80; n++)
		hub.db.db
			.query(`INSERT INTO ${table}(id,created_at,updated_at,hub_at,title) VALUES (?,?,?,?,?)`)
			.run(`${name}-${n}`, stamp, stamp, stamp, `${name} row ${n}`);
	hub.db.db
		.query('INSERT INTO views(id,name,tbl,definition,created_at,updated_at,hub_at) VALUES (?,?,?,?,?,?,?)')
		.run(`${name}-view`, `${name} view`, table, JSON.stringify({ version: 2 }), stamp, stamp, stamp);
}
const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true,
	args: ['--ignore-certificate-errors']
});
const page = await browser.newPage({ ignoreHTTPSErrors: true });
page.setDefaultTimeout(15_000);
const errors: string[] = [];
page.on('pageerror', (error) => errors.push(String(error)));
const shot = async (name: string) => {
	if (process.env.IRIS_TEST_SHOTS) await page.screenshot({ path: `${process.env.IRIS_TEST_SHOTS}/${name}.png` });
};
try {
	await page.addInitScript(() => {
		const gate = { held: false, waiting: [] as (() => void)[] };
		Object.assign(window, { rowGate: gate });
		const postMessage = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (...args) {
			const send = () => Reflect.apply(postMessage, this, args);
			// Everything a table load asks for waits, not only its rows.
			if (gate.held && args[0]?.method !== 'sync') gate.waiting.push(send);
			else send();
		};
	});
	const hold = () => page.evaluate(() => void ((window as any).rowGate.held = true));
	const release = () =>
		page.evaluate(() => {
			const { rowGate } = window as any;
			rowGate.held = false;
			for (const send of rowGate.waiting.splice(0)) send();
		});
	await page.goto(origin + '/workspace');
	await page.locator('#workspace-sync').click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	await expect(page.locator('#workspace-sync')).toHaveAccessibleName('Up to date', { timeout: 45_000 });
	await page.waitForTimeout(1000);

	const tabs = page.getByRole('tablist', { name: 'Workspace tabs' });
	const active = tabs.getByRole('tab', { selected: true });
	const heading = page.locator('#heading h1');
	const ghosts = page.locator('#database .ghost-row');
	const instantly = { timeout: 500 };
	const open = async (shortcut: string, name: string) => {
		await page.keyboard.press(shortcut);
		await expect(page.locator('#workspace-search')).toBeVisible(instantly);
		await page.locator('#global-query').fill(name + ' fixture');
		await page.keyboard.press('Enter');
	};
	const shows = async (name: string) => {
		await expect(active).toHaveText(new RegExp('^' + name, 'i'), instantly);
		await expect(heading).toHaveText(new RegExp('^' + name, 'i'), instantly);
		await expect(page.locator('#toolbar [role=tab]')).toHaveText([name + ' view'], instantly);
		await expect(page.locator('#database thead')).toContainText(name + '_note', instantly);
		await expect(ghosts).toHaveCount(6, instantly);
		await expect(page.locator('#database [data-record]')).toHaveCount(0);
	};

	await hold();
	await open('Meta+k', 'alpha');
	await shows('alpha');
	await shot('1-ghosts');
	for (const name of ['bravo', 'charlie', 'delta']) {
		await open('Meta+t', name);
		await shows(name);
	}
	await expect(tabs.getByRole('tab')).toHaveCount(4);
	await shot('2-four-tabs');
	// The next search can open before the browser reports the last one closed.
	await page.evaluate(() => {
		const press = (key: string, target: EventTarget, metaKey = false) =>
			target.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey, bubbles: true, cancelable: true }));
		const query = document.querySelector<HTMLInputElement>('#global-query')!;
		for (const name of ['alpha', 'bravo']) {
			press('t', window, true);
			query.value = name + ' fixture';
			query.dispatchEvent(new Event('input', { bubbles: true }));
			press('Enter', query);
		}
		press('t', window, true);
	});
	await page.locator('#global-query').fill('charlie fixture');
	await page.keyboard.press('Enter');
	await expect(tabs.getByRole('tab')).toHaveCount(7);
	await shows('charlie');
	for (let count = 6; count > 3; count--) {
		await page.keyboard.press('Meta+w');
		await expect(tabs.getByRole('tab')).toHaveCount(count, instantly);
	}
	// Switching and closing work while everything loads.
	await page.keyboard.press('Meta+2');
	await shows('bravo');
	await page.keyboard.press('Meta+w');
	await expect(tabs.getByRole('tab')).toHaveCount(3, instantly);
	await shows('charlie');
	// Search stays open and usable while rows land under it.
	await page.keyboard.press('Meta+k');
	await page.locator('#global-query').fill('alp');
	await release();
	await expect(page.locator('[data-record="charlie-0"]')).toBeAttached();
	await expect(ghosts).toHaveCount(0);
	await expect(page.locator('#workspace-search')).toBeVisible();
	await expect(page.locator('#global-query')).toHaveValue('alp');
	await page.keyboard.press('Escape');
	for (const [key, name] of [['1', 'alpha'], ['3', 'delta'], ['2', 'charlie']]) {
		await page.keyboard.press('Meta+' + key);
		await expect(heading).toHaveText(new RegExp('^' + name, 'i'));
		await expect(page.locator(`[data-record="${name}-0"]`)).toBeAttached();
	}
	await shot('3-loaded');

	// A tab keeps its scroll position and its open page across a switch away and back.
	const main = page.locator('#iris-workspace-main');
	await main.evaluate((node) => (node.scrollTop = 900));
	await page.keyboard.press('Meta+1');
	await expect(heading).toHaveText(/^alpha/i);
	await page.keyboard.press('Meta+2');
	await expect.poll(() => main.evaluate((node) => node.scrollTop)).toBe(900);
	await main.evaluate((node) => (node.scrollTop = 0));
	await page.locator('#database [data-action="open-row"][data-row="charlie-1"]').first().dispatchEvent('click');
	const peek = page.locator('#peek');
	await expect(peek).toBeVisible();
	await page.keyboard.press('Meta+3');
	await expect(peek).toBeHidden(instantly);
	await page.keyboard.press('Meta+2');
	await expect(peek).toBeVisible();
	await expect(peek.locator('.record-title')).toHaveValue('charlie row 1');
	await page.keyboard.press('Escape');

	// A record opened from search over a table still loading belongs to its own tab.
	await page.keyboard.press('Meta+t');
	await page.locator('#global-query').fill('delta row 7');
	await expect(page.getByRole('option', { name: /delta row 7/ }).first()).toBeVisible();
	await hold();
	await page.getByRole('option', { name: /delta row 7/ }).first().click();
	await shows('delta');
	await page.keyboard.press('Meta+1');
	await release();
	await expect(page.locator('[data-record="alpha-0"]')).toBeAttached();
	await page.waitForTimeout(500);
	await expect(peek).toBeHidden();
	await expect(heading).toHaveText(/^alpha/i);

	// Typing in the table's own search carries on while its rows arrive.
	await hold();
	await open('Meta+k', 'delta');
	await shows('delta');
	await page.keyboard.press('Meta+f');
	await release();
	await expect(page.locator('[data-record="delta-1"]')).toBeAttached();
	await page.keyboard.type('row 1');
	await page.evaluate(() => (window as any).irisWorkspaceRefresh());
	await page.waitForTimeout(500);
	await page.keyboard.type('2');
	await expect(page.locator('#query')).toHaveValue('row 12');
	await expect(page.locator('#database [data-record]')).toHaveCount(1);
	await page.keyboard.press('Escape');

	// A menu opened over the ghosts stays open, and the rows land once it closes.
	await hold();
	await open('Meta+k', 'bravo');
	await shows('bravo');
	await page.getByRole('button', { name: 'title column', exact: true }).click();
	const menu = page.locator('#menu');
	await expect(menu).toBeVisible();
	await release();
	await page.waitForTimeout(700);
	await expect(menu).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.locator('[data-record="bravo-0"]')).toBeAttached();
	await open('Meta+k', 'alpha');
	await expect(page.locator('[data-record="alpha-0"]')).toBeAttached();

	await page.reload();
	await expect(tabs.getByRole('tab')).toHaveCount(4);
	await expect(heading).toHaveText(/^alpha/i);
	expect(errors).toEqual([]);
	console.log('Tables open at once from search, back to back, and their rows load in the background.');
} catch (error) {
	await shot('failed');
	console.log(errors, await page.locator('body').innerText());
	throw error;
} finally {
	await browser.close();
	hub.server.stop(true);
}
process.exit(0);

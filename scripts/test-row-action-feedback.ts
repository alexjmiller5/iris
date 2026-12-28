import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas } from './workspace-regression-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'http://127.0.0.1:19628';
const source = process.argv[2];
if (!source || new URL(origin).hostname !== '127.0.0.1')
	throw new Error('Provide a Soma checkout and use the disposable loopback workspace.');
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views']);
hub.db.db.exec(`
	WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<180)
	INSERT INTO widgets(id,title,status) SELECT 'w'||n,'Widget '||n,'Dynamic' FROM nums;
	UPDATE catalog_properties
	SET options_sql = 'SELECT ''Dynamic'' AS value UNION ALL SELECT ''Completed'''
	WHERE id='widgets.status';
	INSERT INTO views(id,name,tbl,definition) VALUES (
		'feedback-view','Ready','widgets',
		'{"version":2,"filters":[{"column":"status","op":"eq","value":"Dynamic"}],"actions":[{"id":"done","label":"Done","values":{"status":"Completed"}}],"layout":[{"kind":"action","id":"done"},{"kind":"column","id":"title"}]}'
	);
`);
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const page = await browser.newPage({ ignoreHTTPSErrors: true });
	await page.goto(origin + '/workspace');
	await page.locator('#workspace-sync').click();
	await page.locator('#workspace-sync-panel').getByRole('button', { name: 'Connect to a hub' }).click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click({ timeout: 45_000 });
	await page.getByRole('complementary', { name: 'Workspace' })
		.getByRole('button', { name: 'Widgets', exact: true }).click({ timeout: 45_000 });
	const main = page.locator('#iris-workspace-main');
	const position = () => main.evaluate(el => el.scrollTop);
	const records = page.locator('#database [data-record]');
	await expect(records.nth(115)).toBeAttached();
	const id = (await records.nth(112).getAttribute('data-record'))!;
	const targetRow = page.locator(`[data-record="${id}"]`);
	await targetRow.evaluate(el => el.scrollIntoView({ block: 'center' }));
	await expect(targetRow).toBeVisible();
	const done = targetRow.getByRole('button', { name: 'Done', exact: true });
	for (const appearance of ['dark', 'light']) {
		await page.evaluate((theme) => { document.documentElement.dataset.appearance = theme; }, appearance);
		await page.mouse.move(0, 0);
		await expect(done).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await done.hover();
		const hover = appearance === 'dark' ? 'rgba(252, 252, 252, 0.055)' : 'rgba(55, 53, 47, 0.05)';
		await expect(done).toHaveCSS('background-color', hover);
		await page.mouse.down();
		await expect(done).toHaveCSS('background-color', appearance === 'dark' ? 'rgb(69, 69, 69)' : 'rgb(222, 222, 219)');
		await page.mouse.move(0, 0);
		await page.mouse.up();
		await expect(done).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	}
	const notice = page.locator('#cell-notice');
	const runActionTest = await page.evaluateHandle(() => {
		const backend = (window as unknown as {
			irisWorkspaceBackend: { runAction: (...args: unknown[]) => Promise<unknown> };
		}).irisWorkspaceBackend;
		const run = backend.runAction;
		let calls = 0;
		let finish: () => void;
		const gate = new Promise<void>((resolve) => { finish = resolve; });
		backend.runAction = async (...args) => {
			if (++calls === 1) throw new Error('Fixture action refused');
			await gate;
			return run(...args);
		};
		return { calls: () => calls, finish: () => finish() };
	});
	await done.click();
	await expect(notice).toHaveAttribute('data-tone', 'error');
	await expect(page.locator('#workspace-error')).toContainText('Fixture action refused');
	const before = await position();
	expect(before).toBeGreaterThan(1000);
	await done.click();
	await expect(done).toHaveAttribute('aria-busy', 'true');
	await expect(done).toBeDisabled();
	await done.dispatchEvent('click');
	expect(await runActionTest.evaluate((test) => test.calls())).toBe(2);
	await runActionTest.evaluate((test) => test.finish());
	await expect(targetRow).toHaveCount(0);
	await expect(notice).toBeHidden();
	await expect(page.locator('#live')).toHaveText('Done applied.');
	await runActionTest.dispose();
	expect(await position()).toBe(before);
	await expect(records.nth(112).getByRole('button', { name: 'Done', exact: true })).toBeFocused();
	await page.keyboard.press('Tab');
	expect(await position()).toBe(before);
	await expect.poll(() =>
		(hub.db.db.query("SELECT status FROM widgets WHERE id=?").get(id) as { status: string }).status,
		{ timeout: 20_000 }
	).toBe('Completed');

	const next = records.nth(112);
	const nextId = await next.getAttribute('data-record');
	await next.locator('[data-action=cell][data-field=name]').click();
	const input = next.locator('.cell-input');
	await input.fill('Edited in place');
	await input.press('Enter');
	await expect(input).toHaveCount(0);
	await expect(next).toContainText('Edited in place');
	expect(await position()).toBe(before);
	await next.hover();
	await next.locator('[data-select-row]').check();
	await page.locator('[data-action=bulk-trash]').click();
	await expect(page.locator(`[data-record="${nextId}"]`)).toHaveCount(0);
	expect(await position()).toBe(before);

	console.log('Row actions handle failure and success, and filtered actions, edits and trash keep the workspace in place.');
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

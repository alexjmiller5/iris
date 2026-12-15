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
	await page.getByRole('complementary', { name: 'Workspace' })
		.getByRole('button', { name: 'Widgets', exact: true }).click({ timeout: 45_000 });
	const secondRow = page.locator('[data-record="second-record"]');
	await expect(secondRow).toBeVisible();
	const done = secondRow.getByRole('button', { name: 'Done', exact: true });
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
	await done.click();
	await expect(done).toHaveAttribute('aria-busy', 'true');
	await expect(done).toBeDisabled();
	await done.dispatchEvent('click');
	expect(await runActionTest.evaluate((test) => test.calls())).toBe(2);
	await runActionTest.evaluate((test) => test.finish());
	await expect(secondRow).toHaveCount(0);
	await expect(notice).toBeHidden();
	await expect(page.locator('#live')).toHaveText('Done applied.');
	await runActionTest.dispose();
	await expect.poll(() =>
		(hub.db.db.query("SELECT status FROM widgets WHERE id='second-record'").get() as { status: string }).status,
		{ timeout: 20_000 }
	).toBe('Completed');

	console.log('Row actions show failures, block a second click while running, and announce success without a popup when the row leaves the view.');
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

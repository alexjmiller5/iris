import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';

const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19621';
const source = process.argv[2];
if (!source || !['localhost', '127.0.0.1'].includes(new URL(origin).hostname))
	throw new Error('Provide a Soma checkout and a loopback Iris origin.');
const hub = await enrollmentHub(source, origin);
const body = 'A wrapped description that stays visible while editing the cell. '.repeat(6).trim();
const longTitle = 'Fixture record with a title long enough to wrap when edited and fill a tall row';
hub.db.db.query('UPDATE widgets SET title=?, body=? WHERE id=?').run(longTitle, body, 'fixture-record');
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
const context = await browser.newContext({ ignoreHTTPSErrors: true });
try {
	const page = await context.newPage();
	await page.goto(origin + '/workspace');
	const sync = page.locator('#workspace-sync');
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
	await context.setOffline(true);
	await row.getByRole('button', { name: 'Title for ' + longTitle }).click();
	await row.getByRole('textbox', { name: 'Title' }).fill('Updated after reload');
	await row.getByRole('textbox', { name: 'Title' }).press('Enter');
	await expect(sync).toHaveAccessibleName('Offline');
	await expect(sync).toHaveText('');
	await sync.click();
	const panel = page.locator('#workspace-sync-panel');
	await expect(panel).toContainText('1 change saved on this device.');
	await page.keyboard.press('Escape');
	await expect(panel).toBeHidden();
	await context.setOffline(false);
	await expect.poll(() => hub.db.db.query('SELECT title FROM widgets WHERE id=?').get('fixture-record'), {
		timeout: 20_000
	}).toEqual({ title: 'Updated after reload' });
	await expect(sync).toHaveAccessibleName('Up to date');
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
	console.log('Wrapped editor height, persistent Soma sign-in, queued edits, sync, and sign-out verified.');
} finally {
	await browser.close();
	hub.server.stop(true);
	hub.db.db.close();
	hub.auth.db.close();
}

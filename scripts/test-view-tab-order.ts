import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});
try {
	const page = await browser.newPage({ viewport: { width: 1280, height: 780 } });
	await page.addInitScript(() => {
		const views = [
			{ id: 'all', name: 'All tasks', type: 'table' },
			{ id: 'next', name: 'Coming up next', type: 'table' },
			{ id: 'done', name: 'Done', type: 'table' }
		];
		let backend: object | undefined;
		Object.defineProperty(window, 'irisWorkspaceBackend', {
			configurable: true,
			get: () => backend,
			set: (value: object) => {
				backend = {
					...value,
					load: async (_table?: string, view?: string) => ({
						tables: [{ id: 'tasks', title: 'Tasks' }],
						table: 'tasks',
						title: 'Tasks',
						columns: [
							{ id: 'name', label: 'Name', type: 'text', icon: 'Aa', width: 220 },
							{ id: 'status', label: 'Status', type: 'select', icon: 'status', width: 110 }
						],
						rows: [{ id: 'a', name: 'Synthetic task', status: 'Ready' }],
						views,
						activeView: views.find((item) => item.id === view)?.name ?? 'All tasks',
						readOnly: false
					})
				};
			}
		});
	});
	await page.goto('http://127.0.0.1:19616/workspace');
	const tabs = page.getByRole('tablist', { name: 'Database views' }).getByRole('tab');
	const all = page.getByRole('tab', { name: 'All tasks' });
	const next = page.getByRole('tab', { name: 'Coming up next' });
	const done = page.getByRole('tab', { name: 'Done' });
	async function drag(from: typeof all, to: typeof all, edge: 'left' | 'right') {
		const start = (await from.boundingBox())!;
		const end = (await to.boundingBox())!;
		await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
		await page.mouse.down();
		await page.mouse.move(end.x + (edge === 'right' ? end.width - 3 : 3), end.y + end.height / 2, { steps: 10 });
	}
	await expect(tabs).toHaveText(['All tasks', 'Coming up next', 'Done']);
	await drag(all, done, 'right');
	await expect.poll(() => next.evaluate((tab) => getComputedStyle(tab).translate)).not.toBe('none');
	await expect(tabs).toHaveText(['All tasks', 'Coming up next', 'Done']);
	await page.mouse.up();
	await expect(tabs).toHaveText(['Coming up next', 'Done', 'All tasks']);
	await expect(all).toHaveAttribute('aria-selected', 'true');
	await page.reload();
	await expect(tabs).toHaveText(['Coming up next', 'Done', 'All tasks']);
	await drag(all, next, 'left');
	await page.keyboard.press('Escape');
	await page.mouse.up();
	await expect(tabs).toHaveText(['Coming up next', 'Done', 'All tasks']);
	await all.focus();
	await page.keyboard.press('Alt+Shift+ArrowLeft');
	await expect(tabs).toHaveText(['Coming up next', 'All tasks', 'Done']);
	await expect(all).toBeFocused();
	await expect(all).toHaveAttribute('aria-selected', 'true');
	await next.click();
	await expect(next).toHaveAttribute('aria-selected', 'true');
	await expect(tabs).toHaveText(['Coming up next', 'All tasks', 'Done']);
	const headings = page.locator('#database th[data-col]');
	await drag(
		page.getByRole('button', { name: 'Name column' }),
		page.getByRole('button', { name: 'Status column' }),
		'right'
	);
	await expect.poll(() => headings.nth(1).evaluate((head) => getComputedStyle(head).translate)).not.toBe('none');
	await page.mouse.up();
	await expect(headings).toHaveText(['Status', 'AaName']);
	await page.keyboard.press('Meta+Shift+Backslash');
	await expect(page.locator('.iris-workspace')).toHaveClass(/sidebar-closed/);
	await page.keyboard.press('Meta+Backslash');
	await expect(page.locator('.iris-workspace')).not.toHaveClass(/sidebar-closed/);
	console.log('View tabs preview, reorder, persist, cancel, and keep selection. Shifted and unshifted sidebar shortcuts work.');
} finally {
	await browser.close();
}

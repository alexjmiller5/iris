import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});
try {
	const page = await browser.newPage({ viewport: { width: 1500, height: 780 } });
	await page.addInitScript(() => {
		const views = [
			{ id: 'all', name: 'All tasks', type: 'table', revision: 'mock' },
			{ id: 'next', name: 'Coming up next', type: 'table', revision: 'mock' },
			{ id: 'done', name: 'Done', type: 'table', revision: 'mock' }
		];
		if (sessionStorage.getItem('many-views')) {
			views.push(
				{ id: 'waiting', name: 'Waiting for feedback', type: 'table', revision: 'mock' },
				{ id: 'archive', name: 'Previously archived work', type: 'table', revision: 'mock' },
				{ id: 'review', name: 'Ready to review', type: 'table', revision: 'mock' }
			);
		}
		const preferences = JSON.parse(sessionStorage.getItem('fixture-preferences') ?? '{}');
		let backend: object | undefined;
		Object.defineProperty(window, 'irisWorkspaceBackend', {
			configurable: true,
			get: () => backend,
			set: (value: object) => {
				backend = {
					...value,
					savePreference: async (key: string, item: unknown) => {
						preferences[key] = item;
						sessionStorage.setItem('fixture-preferences', JSON.stringify(preferences));
					},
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
						preferences,
						viewCreationError: '',
						activeView: views.find((item) => item.id === view)?.name ?? 'All tasks',
						readOnly: false
					})
				};
			}
		});
	});
	await page.goto((process.env.IRIS_TEST_ORIGIN ?? 'http://127.0.0.1:19616') + '/workspace');
	const tabs = page.getByRole('tablist', { name: 'Database views' }).getByRole('tab');
	const all = page.getByRole('tab', { name: 'All tasks' });
	const next = page.getByRole('tab', { name: 'Coming up next' });
	const done = page.getByRole('tab', { name: 'Done' });
	async function drag(from: typeof all, to: typeof all, edge: 'left' | 'right') {
		const start = (await from.boundingBox())!;
		const end = (await to.boundingBox())!;
		await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
		await page.mouse.down();
		await page.mouse.move(end.x + (edge === 'right' ? end.width - 3 : 3), end.y + end.height / 2, {
			steps: 10
		});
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
	await expect
		.poll(() => headings.nth(1).evaluate((head) => getComputedStyle(head).translate))
		.not.toBe('none');
	await page.mouse.up();
	await expect(headings).toHaveText(['Status', 'Name']);
	await page.keyboard.press('Meta+Shift+Backslash');
	await expect(page.locator('.iris-workspace')).toHaveClass(/sidebar-closed/);
	await page.keyboard.press('Meta+Backslash');
	await expect(page.locator('.iris-workspace')).not.toHaveClass(/sidebar-closed/);
	await page.evaluate(() => sessionStorage.setItem('many-views', 'true'));
	await page.reload();
	const more = page.getByRole('button', { name: 'More views', exact: true });
	const add = page.getByRole('button', { name: 'Add a view', exact: true });
	const overflow = page.getByRole('dialog', { name: 'More views', exact: true });
	const review = page.getByRole('tab', { name: 'Ready to review', exact: true });
	const reviewItem = overflow.getByRole('button', { name: 'Ready to review', exact: true });
	const allNames = [
		'Coming up next',
		'All tasks',
		'Done',
		'Waiting for feedback',
		'Previously archived work',
		'Ready to review'
	];
	await expect(tabs).toHaveText(allNames);
	await expect(more).toBeHidden();

	await page.setViewportSize({ width: 500, height: 780 });
	await expect(more).toBeVisible();
	await expect(add).toBeEnabled();
	await expect(add).toBeInViewport({ ratio: 1 });
	await expect(review).toBeHidden();
	await more.press('Enter');
	await expect(more).toHaveAttribute('aria-expanded', 'true');
	await expect(overflow.getByRole('button').first()).toBeFocused();
	const visibleNames = await tabs.allTextContents();
	const menuItems = overflow.getByRole('button');
	await expect(menuItems).toHaveText(allNames.filter((name) => !visibleNames.includes(name)));
	await page.keyboard.press('ArrowDown');
	await expect(menuItems.nth(1)).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(overflow).toBeHidden();
	await expect(more).toBeFocused();
	await more.press('ArrowUp');
	await expect(reviewItem).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(overflow).toBeHidden();
	await expect(add).toBeFocused();
	await more.press('ArrowUp');
	await reviewItem.press('Enter');
	await expect(overflow).toBeHidden();
	await expect(review).toHaveAttribute('aria-selected', 'true');
	await expect(review).toBeFocused();
	await expect(review).toBeInViewport({ ratio: 1 });
	await expect(add).toBeInViewport({ ratio: 1 });

	await review.click({ button: 'right' });
	await expect(page.getByRole('button', { name: 'Rename view', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
	await more.click();
	await expect(overflow).toBeVisible();
	await page.setViewportSize({ width: 1500, height: 780 });
	await expect(overflow).toBeHidden();
	await expect(more).toBeHidden();
	await expect(review).toBeFocused();
	await expect(tabs).toHaveText(allNames);
	await page.setViewportSize({ width: 590, height: 780 });
	await expect(more).toBeVisible();
	await expect(next).toBeVisible();
	await expect(review).toBeVisible();
	await expect(page.getByRole('tab', { name: 'Previously archived work' })).toBeHidden();
	await drag(next, review, 'right');
	await page.mouse.up();
	await page.setViewportSize({ width: 1500, height: 780 });
	await expect(tabs).toHaveText([...allNames.slice(1), allNames[0]]);
	await expect(review).toHaveAttribute('aria-selected', 'true');

	console.log(
		'View tabs preview, reorder, persist, cancel, and keep selection, and overflow into a keyboard-accessible menu. Sidebar shortcuts work.'
	);
} finally {
	await browser.close();
}

import { chromium, expect } from '@playwright/test';

type FixtureResult = { tableId: string; id: string; name: string; tableTitle: string };
type SearchFixtureWindow = Window & {
	searchFixture: {
		isPending(text: string): boolean;
		resolve(text: string, rows: FixtureResult[]): void;
	};
};
const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true
});
try {
	const page = await browser.newPage();
	await page.addInitScript(() => {
		const pending = new Map<string, (rows: unknown[]) => void>();
		const control = {
			isPending: (text: string) => pending.has(text),
			resolve(text: string, rows: unknown[]) {
				const settle = pending.get(text);
				if (!settle) throw new Error('No in-flight search: ' + text);
				pending.delete(text);
				settle(rows);
			}
		};
		Object.assign(window, { searchFixture: control });
		let backend: object | undefined;
		Object.defineProperty(window, 'irisWorkspaceBackend', {
			configurable: true,
			get: () => backend,
			set: (value: object) => {
				backend = {
					...value,
					search: (text: string) => new Promise((resolve) => pending.set(text, resolve))
				};
			}
		});
	});
	await page.goto('http://127.0.0.1:19615/workspace');
	await page.getByRole('button', { name: 'Search workspace', exact: true }).click();
	const input = page.getByRole('combobox', { name: 'Search workspace' });
	const options = page.getByRole('listbox', { name: 'Search results' }).getByRole('option');
	const tasks = [
		{ tableId: 'views', id: 'a', name: 'Tasks', tableTitle: 'Views' },
		{ tableId: 'views', id: 'b', name: 'All Tasks', tableTitle: 'Views' }
	];
	const pending = (text: string) =>
		page.waitForFunction((value) => (window as SearchFixtureWindow).searchFixture.isPending(value), text);
	const resolve = (text: string, rows: typeof tasks) =>
		page.evaluate(([input, results]) => (window as SearchFixtureWindow).searchFixture.resolve(input, results), [text, rows] as const);
	await input.fill('task');
	await pending('task');
	await resolve('task', tasks);
	await expect(options).toHaveCount(2);
	await input.press('ArrowDown');
	const selection = await options.nth(1).getAttribute('id');
	const first = await options.first().elementHandle();
	await input.fill('tasks');
	await pending('tasks');
	await expect(options).toHaveCount(2);
	await expect(input).toHaveAttribute('aria-activedescendant', selection!);
	await resolve('tasks', tasks);
	await expect(options.first().locator('strong mark')).toHaveText('Tasks');
	expect(await first?.evaluate((element) => element === document.querySelector('#workspace-results button'))).toBe(true);
	await expect(input).toHaveAttribute('aria-activedescendant', selection!);
	await input.fill('tasks x');
	await pending('tasks x');
	await input.fill('tasks');
	await pending('tasks');
	await resolve('tasks', tasks);
	await resolve('tasks x', []);
	await expect(options).toHaveCount(2);
	await expect(input).toHaveAttribute('aria-activedescendant', selection!);
	console.log('Search keeps overlapping results and selection while requests settle and ignores stale replies.');
} finally {
	await browser.close();
}

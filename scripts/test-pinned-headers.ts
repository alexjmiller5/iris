import { chromium, expect } from '@playwright/test';
import { enrollmentHub } from './enrollment-hub';
import { installCoreSchemas, logDDL } from './workspace-regression-hub';

/** Column titles and the title column stay in view while a table scrolls.
 * Uses a disposable hub and browser. IRIS_TEST_SHOTS names a screenshot folder. */
const origin = process.env.IRIS_TEST_ORIGIN ?? 'https://127.0.0.1:19621';
const source = process.argv[2];
if (!source) throw new Error('Provide a Soma checkout for the isolated fixture.');
const shots = process.env.IRIS_TEST_SHOTS;
const hub = await enrollmentHub(source, origin);
await installCoreSchemas(hub.db, source, ['saved-views', 'sidebar-pins']);
for (const [index, column] of ['Region', 'Season', 'Trail', 'Terrain', 'Guide', 'Rating'].entries()) {
	const id = column.toLowerCase();
	logDDL(hub.db, `ALTER TABLE widgets ADD COLUMN ${id} TEXT`);
	hub.db.db
		.query('INSERT INTO catalog_properties(id,tbl,col,label,sort,type) VALUES (?,?,?,?,?,?)')
		.run('widgets.' + id, 'widgets', id, column, 10 + index, 'text');
}
hub.db.db.exec(`
	WITH RECURSIVE sample(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sample WHERE n<300)
	INSERT INTO widgets(id,title,body,quantity,region,season,trail,terrain,guide,rating)
	SELECT printf('sample-%04d',n),printf('Sample hike %03d',n),'Bring water',n,
		'Region '||(n%7),'Season '||(n%4),'Trail '||n,'Terrain '||(n%5),'Guide '||(n%9),(n%5+1)||' of 5'
	FROM sample;
`);
const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
try {
	const page = await browser.newPage({
		viewport: { width: 1100, height: 760 },
		ignoreHTTPSErrors: true
	});
	page.setDefaultTimeout(10_000);
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	const shot = async (name: string) => {
		if (!shots) return;
		await page.mouse.move(5, 5);
		await page.waitForTimeout(300);
		await page.screenshot({ path: `${shots}/${name}.png` });
	};
	await page.goto(origin + '/workspace');
	await page.locator('#workspace-sync').click();
	await page
		.locator('#workspace-sync-panel')
		.getByRole('button', { name: 'Connect to a hub' })
		.click();
	await page.getByLabel('Hub address').fill(hub.server.url.origin);
	await page.getByRole('button', { name: 'Approve this browser', exact: true }).click();
	const approval = page.getByRole('link', { name: 'Open approval page' });
	await expect(approval).toBeVisible();
	expect((await hub.approve((await approval.getAttribute('href'))!)).status).toBe(200);
	await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
	await page
		.getByRole('complementary', { name: 'Workspace' })
		.getByRole('button', { name: 'Widgets', exact: true })
		.click();
	const main = page.locator('#iris-workspace-main');
	await expect(page.locator('#database tr[data-record]')).toHaveCount(303, { timeout: 30_000 });

	const scroll = (left: number, top: number) =>
		main.evaluate(
			(element, [left, top]) =>
				new Promise<void>((resolve) => {
					element.scrollTo(left, top);
					requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
				}),
			[left, top]
		);
	/** Offsets from the scrolling pane, and what is painted at each pinned spot. */
	const layout = () =>
		main.evaluate((element) => {
			const pane = element.getBoundingClientRect();
			const at = (node: Element) => {
				const rect = node.getBoundingClientRect();
				return {
					left: Math.round(rect.left - pane.left),
					top: Math.round(rect.top - pane.top),
					painted: node.contains(
						document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
					)
				};
			};
			const row = [...element.querySelectorAll('tr[data-record]')].find(
				(tr) => tr.getBoundingClientRect().top > pane.top + 100
			)!;
			return {
				bar: Math.round(element.querySelector('#top')!.getBoundingClientRect().bottom - pane.top),
				heading: at(element.querySelector('#heading')!).left,
				toolbar: element.querySelector('#toolbar')!.getBoundingClientRect().right <= pane.right,
				title: at(element.querySelector('th[data-col="name"]')!),
				quantity: at(element.querySelector('th[data-col="quantity"]')!),
				cell: at(row.querySelector('td[data-col="name"]')!)
			};
		});

	await shot('1-top');
	const start = await layout();
	await scroll(0, 6000);
	const down = await layout();
	expect(down.title).toEqual({ ...start.title, top: down.bar, painted: true });
	expect(down.quantity).toEqual({ ...start.quantity, top: down.bar, painted: true });
	await shot('2-scrolled-down');

	await scroll(500, 6000);
	const both = await layout();
	expect(both.title).toEqual(down.title);
	expect(both.cell).toEqual({ ...down.cell, painted: true });
	expect(both.quantity.left).toBe(down.quantity.left - 500);
	await shot('3-scrolled-down-and-right');
	await page.emulateMedia({ colorScheme: 'dark' });
	await shot('4-dark');
	await page.emulateMedia({ colorScheme: 'light' });

	// The heading and toolbar never leave sideways.
	await scroll(500, 0);
	const right = await layout();
	expect(right.heading).toBe(start.heading);
	expect(right.toolbar).toBe(true);
	expect(right.cell.painted).toBe(true);
	await shot('5-scrolled-right');

	// Dragging a header while scrolled moves it to the column under the pointer.
	const order = () =>
		page
			.locator('#database th[data-col]')
			.evaluateAll((cells) => cells.map((cell) => cell.getAttribute('data-col')));
	const drag = async (from: string, to: string) => {
		const box = async (id: string) =>
			(await page.locator(`#database th[data-col="${id}"]`).boundingBox())!;
		const a = await box(from),
			b = await box(to);
		await page.mouse.move(a.x + a.width / 2, a.y + 15);
		await page.mouse.down();
		await page.mouse.move(b.x + b.width / 2 - 5, b.y + 15, { steps: 8 });
		await page.mouse.up();
		// The moved columns glide into place.
		await page.waitForTimeout(300);
	};
	await scroll(500, 6000);
	const before = await order();
	await drag('season', 'region');
	const moved = await order();
	expect(moved.indexOf('season')).toBe(moved.indexOf('region') - 1);
	expect(moved.filter((id) => id !== 'season')).toEqual(before.filter((id) => id !== 'season'));
	expect(await main.evaluate((element) => [element.scrollLeft, element.scrollTop])).toEqual([
		500, 6000
	]);
	await drag('season', 'name');
	expect((await order()).slice(0, 2)).toEqual(['season', 'name']);
	// A title that is not the first column pins once it reaches the edge.
	expect((await layout()).title).toEqual(down.title);

	// Focus moving to a cell under the pinned column brings it into view.
	await scroll(500, 6000);
	const focused = await main.evaluate((element) => {
		const row = [...element.querySelectorAll('tr[data-record]')].find(
			(tr) => tr.getBoundingClientRect().top > 200
		)!;
		(row.querySelector('td[data-col="season"] button') as HTMLElement).focus();
		const cell = document.activeElement!.getBoundingClientRect();
		return document.activeElement!.contains(
			document.elementFromPoint(cell.left + cell.width / 2, cell.top + cell.height / 2)
		);
	});
	expect(focused).toBe(true);

	// On a phone the default title is wider than 60% of the pane, so only the header pins.
	await page.setViewportSize({ width: 390, height: 844 });
	await scroll(400, 6000);
	const phone = await layout();
	expect(phone.title.left).toBeLessThan(-200);
	expect(phone.quantity.top).toBe(phone.bar);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await shot('6-phone');

	expect(errors.filter((error) => !/^ResizeObserver loop|ServiceWorker/.test(error))).toEqual([]);
	console.log('PASS: column titles and the title column stay in view');
} finally {
	await browser.close();
	await hub.server.stop(true);
}

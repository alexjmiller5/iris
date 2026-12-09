import { chromium, expect } from '@playwright/test';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts()[0].pages().find((tab) => tab.url() === 'about:blank#iris-resource-test');
if (!page) throw Error('Open the dedicated about:blank#iris-resource-test tab first.');
const errors: string[] = [];
page.on('pageerror', (error) => errors.push(error.message));

await page.addInitScript(() => {
	const rows: { id: string; title: string; body: string }[] = [];
	const files: { id: string; title: string }[] = [];
	let backend: object;
	Object.defineProperty(window, 'irisWorkspaceBackend', {
		configurable: true,
		get: () => backend,
		set: (installed) => {
			backend = {
				...installed,
				load: async () => ({
					tables: [{ id: 'tasks', title: 'Tasks' }],
					table: 'tasks',
					title: 'Tasks',
					columns: [
						{ id: 'name', label: 'Name', type: 'text', width: 200 },
						{ id: 'doc', label: 'Documents', type: 'document', width: 180 },
						{ id: 'file', label: 'Files', type: 'attachment', width: 180 }
					],
					rows: [{ id: 'a', name: 'Example', doc: JSON.stringify(rows), file: JSON.stringify(files) }],
					views: [{ id: 'all', name: 'All', type: 'table' }],
					activeView: 'All',
					readOnly: false
				}),
				availableResources: async () => [],
				getResource: async (_table: string, _row: string, col: string, id: string) => {
					const record = (col === 'doc' ? rows : files).find((item) => item.id === id);
					if (!record) throw Error('Unavailable');
					return { ...record, updated_at: '2026-01-01T00:00:00.000Z' };
				},
				saveDocument: async (_table: string, _row: string, _col: string, title: string, body: string, prior?: { id: string }) => {
					if (prior) Object.assign(rows.find((item) => item.id === prior.id)!, { title, body });
					else rows.push({ id: String(rows.length), title, body });
				},
				uploadResource: async (_table: string, _row: string, _col: string, file: File) => {
					if (await file.text() !== 'synthetic') throw Error('Unexpected upload bytes');
					files.push({ id: 'sample', title: file.name });
				},
				resourceMembership: async (_table: string, _row: string, col: string, id: string, link: boolean) => {
					if (link) throw Error('Unexpected membership operation');
					const list = col === 'doc' ? rows : files;
					list.splice(list.findIndex((item) => item.id === id), 1);
				}
			};
		}
	});
});
await page.goto('http://127.0.0.1:19626/workspace');
const addDoc = page.getByRole('button', { name: 'Add to Documents' });
for (const title of ['First document', 'Second document']) {
	await addDoc.click();
	await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
	await page.getByRole('textbox', { name: 'Markdown', exact: true }).fill('# ' + title);
	await page.getByRole('button', { name: 'Save document' }).click();
	await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
}
await page.getByRole('button', { name: 'First document', exact: true }).click();
await expect(page.getByRole('textbox', { name: 'Markdown', exact: true })).toHaveValue('# First document');
await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Renamed document');
await page.getByRole('button', { name: 'Save document' }).click();
await expect(page.getByRole('button', { name: 'Renamed document', exact: true })).toBeVisible();
await expect(page.getByRole('button', { name: 'Second document', exact: true })).toBeVisible();
await page.getByRole('button', { name: 'Add to Files' }).click();
await page.locator('#resource-form input[type=file]').setInputFiles({
	name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic')
});
await page.getByRole('button', { name: 'Upload file' }).click();
await page.getByRole('button', { name: 'sample.txt', exact: true }).click();
await page.getByRole('button', { name: 'Remove link' }).click();
await expect(page.getByRole('button', { name: 'sample.txt', exact: true })).toHaveCount(0);
expect(errors).toEqual([]);
console.log('Created and reopened two documents, edited one independently, and uploaded and unlinked a file.');
await browser.close();

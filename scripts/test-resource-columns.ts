import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch({ executablePath: process.env.IRIS_CHROME, headless: true });
const page = await browser.newPage({ ignoreHTTPSErrors: true });
try {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));

	await page.addInitScript(() => {
		const rows: { id: string; title: string; body: string; updated_at: string }[] = [];
		const files: { id: string; title: string; body: string }[] = [];
		const initialRevision = '2026-01-01T00:00:00.000Z';
		let revision = Date.parse(initialRevision);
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
						rows: [
							{ id: 'a', name: 'Example', doc: JSON.stringify(rows), file: JSON.stringify(files) }
						],
						views: [{ id: 'all', name: 'All', type: 'table' }],
						activeView: 'All',
						readOnly: false
					}),
					availableResources: async () => [],
					getResource: async (_table: string, _row: string, col: string, id: string) => {
						const record = (col === 'doc' ? rows : files).find((item) => item.id === id);
						if (!record) throw Error('Unavailable');
						return { updated_at: initialRevision, ...record };
					},
					saveDocument: async (
						_table: string,
						_row: string,
						_col: string,
						title: string,
						body: string,
						prior?: { id: string; revision: string }
					) => {
						if (!title.trim()) throw Error('Enter a document title.');
						const updated_at = new Date(++revision).toISOString();
						if (prior) {
							const row = rows.find((item) => item.id === prior.id)!;
							if (row.updated_at !== prior.revision) throw Error('Stale document revision');
							Object.assign(row, { title, body, updated_at });
						} else rows.push({ id: String(rows.length), title, body, updated_at });
						return { revision: updated_at };
					},
					uploadResource: async (_table: string, _row: string, _col: string, file: File) => {
						files.push({ id: file.name, title: file.name, body: await file.text() });
					},
					downloadResource: async (_table: string, _row: string, _col: string, id: string) => {
						const record = files.find((file) => file.id === id)!;
						return { name: record.title, blob: new Blob([record.body]) };
					},
					saveMarkdownResource: async (
						_table: string,
						_row: string,
						_col: string,
						id: string,
						revision: string,
						body: string
					) => {
						if (revision !== '2026-01-01T00:00:00.000Z') throw Error('Missing revision');
						files.find((file) => file.id === id)!.body = body;
					},
					resourceMembership: async (
						_table: string,
						_row: string,
						col: string,
						id: string,
						link: boolean
					) => {
						if (link) throw Error('Unexpected membership operation');
						const list = col === 'doc' ? rows : files;
						list.splice(
							list.findIndex((item) => item.id === id),
							1
						);
					}
				};
			}
		});
	});
	await page.goto((process.env.IRIS_TEST_ORIGIN ?? 'http://127.0.0.1:19626') + '/workspace');
	await page.getByRole('button', { name: 'Add property', exact: true }).click();
	const property = page.getByRole('dialog', { name: 'Add property' });
	await property.getByRole('button', { name: /^Property type:/ }).click();
	await expect(property.getByRole('button', { name: 'Note Files', exact: true })).toBeVisible();
	await expect(property.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
	const noteFiles = property.getByRole('button', { name: 'Note Files', exact: true });
	await noteFiles.click();
	await expect(property.getByRole('button', { name: 'Property type: Note Files' })).toBeVisible();
	await property.getByRole('button', { name: 'Cancel', exact: true }).click();
	const addDoc = page.getByRole('button', { name: 'Add to Documents' });
	const dialog = page.locator('#resource-dialog');
	const body = dialog.getByRole('textbox', { name: 'Markdown', exact: true });
	const sourceMode = async (mode: 'source' | 'write') => {
		await dialog.getByRole('button', { name: 'Markdown options' }).click();
		await dialog.getByRole('menuitem', { name: 'Markdown ' + mode }).click();
	};
	for (const title of ['First document', 'Second document']) {
		await addDoc.click();
		await expect(body).toHaveAttribute('contenteditable', 'true');
		await body.focus();
		await expect(body.locator('p[data-slash-hint]')).toHaveAttribute(
			'data-slash-hint', 'Type / for commands'
		);
		await page.keyboard.press('/');
		const commands = dialog.getByRole('menu', { name: 'Insert block' });
		const filter = commands.getByRole('textbox', { name: 'Filter blocks' });
		await expect(filter).toBeFocused();
		await expect(commands.getByRole('menuitem', { name: 'Text', exact: true }))
			.toHaveAttribute('data-active', 'true');
		await page.keyboard.press('ArrowDown');
		await expect(commands.getByRole('menuitem', { name: 'Heading 1', exact: true }))
			.toHaveAttribute('data-active', 'true');
		await expect(filter).toBeFocused();
		await page.keyboard.type('h2');
		await expect(commands.getByRole('menuitem', { name: 'Heading 2', exact: true }))
			.toHaveAttribute('data-active', 'true');
		await page.keyboard.press('Escape');
		await expect(body).toBeFocused();
		await expect(dialog.getByRole('searchbox', { name: 'Link existing' })).toHaveCount(0);
		const titleInput = dialog.getByRole('textbox', { name: 'Title' });
		await titleInput.focus();
		await expect(titleInput).toHaveCSS('outline-style', 'none');
		await body.click();
		await page.keyboard.type('Draft');
		await expect(body).toHaveCSS('outline-style', 'none');
		await expect(body).toHaveCSS('box-shadow', 'none');
		const bounds = (await dialog.boundingBox())!;
		const viewport = page.viewportSize()!;
		expect(Math.abs(bounds.x * 2 + bounds.width - viewport.width)).toBeLessThanOrEqual(2);
		expect(Math.abs(bounds.y * 2 + bounds.height - viewport.height)).toBeLessThanOrEqual(2);
		await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
		await sourceMode('source');
		await body.fill('# ' + title);
		await sourceMode('write');
		await expect(body.getByRole('heading', { level: 1, name: title })).toBeVisible();
		await page.getByRole('button', { name: 'Create document' }).click();
		await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
	}
	await page.getByRole('button', { name: 'First document', exact: true }).click();
	await expect(body.getByRole('heading', { level: 1, name: 'First document' })).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Remove link' })).toHaveCount(0);
	const title = dialog.getByRole('textbox', { name: 'Title', exact: true });
	await title.fill('');
	await expect(dialog.getByRole('alert')).toHaveText('Enter a document title.');
	await title.fill('Renamed document');
	await expect(dialog.getByRole('status')).toHaveText('Saved on this device');
	await sourceMode('source');
	await body.fill('# Revised document');
	const oneLine = (await title.boundingBox())!.height;
	await title.fill('Renamed document ' + 'with a long title '.repeat(8) + 'unbroken'.repeat(12));
	expect((await title.boundingBox())!.height).toBeGreaterThan(oneLine * 1.9);
	expect(await title.evaluate((field) => field.scrollWidth <= field.clientWidth)).toBe(true);
	expect(await title.evaluate((field) => field.scrollHeight <= field.clientHeight + 1)).toBe(true);
	await title.fill('Renamed');
	await title.press('Enter');
	await title.pressSequentially(' document');
	await expect(title).toHaveValue('Renamed document');
	await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
	await page.mouse.click(4, 4);
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('button', { name: 'Renamed document', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Second document', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Renamed document', exact: true }).click();
	await expect(body.getByRole('heading', { level: 1, name: 'Revised document' })).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Add to Files' }).click();
	await expect(dialog.getByRole('searchbox', { name: 'Link existing' })).toBeVisible();
	await page.locator('#resource-form input[type=file]').setInputFiles({
		name: 'sample.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('synthetic')
	});
	await page.getByRole('button', { name: 'Upload file' }).click();
	await page.getByRole('button', { name: 'sample.txt', exact: true }).click();
	await page.getByRole('button', { name: 'Remove link' }).click();
	await expect(page.getByRole('button', { name: 'sample.txt', exact: true })).toHaveCount(0);
	await page.getByRole('button', { name: 'Add to Files' }).click();
	await page.locator('#resource-form input[type=file]').setInputFiles({
		name: 'sample.md',
		mimeType: 'text/markdown',
		buffer: Buffer.from('# Original')
	});
	await page.getByRole('button', { name: 'Upload file' }).click();
	const markdown = page.getByRole('button', { name: 'sample.md', exact: true });
	await markdown.click();
	await expect(body.getByRole('heading', { level: 1, name: 'Original' })).toBeVisible();
	await sourceMode('source');
	await body.fill('# Revised');
	await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await markdown.click();
	await expect(body.getByRole('heading', { level: 1, name: 'Revised' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
	expect(errors).toEqual([]);
	console.log(
		'Created and reopened two documents, edited one independently, and uploaded and unlinked a file.'
	);
} finally {
	await browser.close();
}

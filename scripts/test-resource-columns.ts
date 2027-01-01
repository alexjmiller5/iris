import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch({
	executablePath: process.env.IRIS_CHROME,
	headless: true,
	args: ['--ignore-certificate-errors']
});
const page = await browser.newPage({ ignoreHTTPSErrors: true });
page.setDefaultTimeout(10_000);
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
					resolveRecordLink: async () => ({ destination: null }),
					loadReference: async () => ({
						table: 'people',
						title: 'People',
						row: { id: 'linked', name: 'Linked', doc: JSON.stringify(rows) },
						columns: [
							{ id: 'name', label: 'Name', type: 'text' },
							{ id: 'doc', label: 'Documents', type: 'document' }
						],
						readOnly: false
					}),
					getResource: async (table: string, row: string, col: string, id: string) => {
						if (table !== (row === 'linked' ? 'people' : 'tasks')) throw Error('Wrong table');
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
	await page.getByRole('button', { name: 'Add column', exact: true }).click();
	const property = page.getByRole('dialog', { name: 'Add column' });
	await property.getByRole('button', { name: /^Column type:/ }).click();
	await expect(property.getByRole('button', { name: 'Note Files', exact: true })).toBeVisible();
	await expect(property.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
	const noteFiles = property.getByRole('button', { name: 'Note Files', exact: true });
	await noteFiles.click();
	await expect(property.getByRole('button', { name: 'Column type: Note Files' })).toBeVisible();
	await property.getByRole('button', { name: 'Cancel', exact: true }).click();
	const addDoc = page.getByRole('button', { name: 'Add to Documents' });
	const dialog = page.locator('#resource-dialog');
	const body = dialog.getByRole('textbox', { name: 'Markdown', exact: true });
	const rewrite = async (text: string) => {
		await body.click();
		await page.keyboard.press('ControlOrMeta+A');
		await page.keyboard.type(text);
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
		await rewrite('# ' + title);
		await expect(body.getByRole('heading', { level: 1, name: title })).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Markdown options' })).toBeHidden();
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
	await expect(dialog.getByRole('alert')).toBeHidden();
	await expect(dialog.getByText('Saved on this device')).toHaveCount(0);
	await rewrite('# Revised document');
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
	// A text selection that ends outside the note keeps it open; a click outside closes it.
	const text = (await body.boundingBox())!;
	await page.mouse.move(text.x + 60, text.y + 30);
	await page.mouse.down();
	await page.mouse.move(text.x + 20, text.y + 30, { steps: 4 });
	await page.mouse.move(4, 4, { steps: 4 });
	await page.mouse.up();
	await page.waitForTimeout(200);
	await expect(dialog).toBeVisible();
	await page.mouse.click(4, 4);
	await expect(dialog).toBeHidden();
	await expect(page.getByRole('button', { name: 'Renamed document', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Second document', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Renamed document', exact: true }).click();
	await expect(body.getByRole('heading', { level: 1, name: 'Revised document' })).toBeVisible();
	// The open note is a stop in Back and Forward, and leaving it saves what was typed.
	const revised = body.getByRole('heading', { level: 1, name: 'Revised document' });
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await page.keyboard.press('Meta+[');
	await expect(revised).toBeVisible();
	await body.click();
	await page.keyboard.press('ControlOrMeta+ArrowDown');
	await page.keyboard.type(' again');
	await page.keyboard.press('Meta+[');
	await expect(dialog).toBeHidden();
	await page.keyboard.press('Meta+]');
	await expect(body).toContainText('again');
	await page.keyboard.press('Meta+]');
	await expect(dialog).toBeHidden();
	// The browser's own Back button follows the same history.
	await page.getByRole('button', { name: 'Second document', exact: true }).click();
	await expect(body).toContainText('Second document');
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await page.goBack();
	await expect(body).toContainText('Second document');
	// A note opened from an open record comes back on top of that record.
	await page.keyboard.press('Escape');
	await page.evaluate(() => (window as any).openRow('a'));
	const peek = page.locator('#peek');
	await peek.getByRole('button', { name: 'Second document', exact: true }).click();
	await expect(body).toContainText('Second document');
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await page.evaluate(() => (window as any).closePeek());
	await expect(peek).toBeHidden();
	await page.keyboard.press('Meta+[');
	await expect(peek).toBeVisible();
	await expect(dialog).toBeHidden();
	await page.keyboard.press('Meta+[');
	await expect(body).toContainText('Second document');
	await expect(peek).toBeVisible();
	// Leaving the note with Forward keeps everything ahead of it.
	await page.keyboard.press('Meta+]');
	await expect(dialog).toBeHidden();
	await page.keyboard.press('Meta+]');
	await expect(peek).toBeHidden();
	// The same holds for a record of another table.
	await page.evaluate(() => (window as any).openReference('people', 'linked'));
	await peek.getByRole('button', { name: 'Second document', exact: true }).click();
	await expect(body).toContainText('Second document');
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await page.keyboard.press('Meta+[');
	await expect(body).toContainText('Second document');
	await page.keyboard.press('Escape');
	await page.evaluate(() => (window as any).closePeek());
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
	await rewrite('# Revised');
	await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await page.keyboard.press('Meta+[');
	await expect(body.getByRole('heading', { level: 1, name: 'Revised' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
	expect(errors).toEqual([]);
	console.log(
		'Created and reopened two documents, edited one independently, and uploaded and unlinked a file.'
	);
} finally {
	await browser.close();
}

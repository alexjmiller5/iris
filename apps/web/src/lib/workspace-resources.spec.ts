import { describe, expect, it, vi } from 'vitest';
import { resourceIds, resourceType, transferFile } from './workspace-resources';
import { CutoutWorkspace } from './cutout-workspace';
import type { WorkspaceDatabase } from './database';

describe('workspace resources', () => {
	it('recognizes only typed references to a resource table', () => {
		expect(resourceType({ type: 'multi_ref', ref_table: 'documents' })).toBe('document');
		expect(resourceType({ type: 'multi_ref', ref_table: 'files' })).toBe('attachment');
		expect(resourceType({ type: 'json', ref_table: 'files' })).toBeUndefined();
		expect(resourceIds('["one","two","one"]')).toEqual(['one', 'two']);
		expect(() => resourceIds('["one",2]')).toThrow();
	});
	it('creates document columns as cataloged references', async () => {
		const request = vi.fn(async (method: string) => {
			if (method === 'snapshot')
				return {
					catalog: {
						tables: [{ id: 'parents' }, { id: 'documents' }],
						properties: [
							{ tbl: 'documents', col: 'title', type: 'text' },
							{ tbl: 'documents', col: 'body', type: 'markdown' },
							{ tbl: 'documents', col: 'draft_key', type: 'text' }
						]
					}
				};
			return {};
		});
		const workspace = new CutoutWorkspace({ request } as unknown as Pick<
			WorkspaceDatabase,
			'request'
		>);
		await workspace.addProperty('parents', {
			name: 'A'.repeat(39) + ' Related documents',
			description: 'Documents attached to the record.',
			type: 'document'
		});
		expect(request).toHaveBeenCalledWith(
			'saveCatalogProperty',
			expect.objectContaining({
				column: expect.stringMatching(/^p_a{39}_[a-f0-9]{12}_ids$/),
				fields: expect.objectContaining({
					type: 'multi_ref',
					ref_table: 'documents',
					description: 'Documents attached to the record.'
				})
			})
		);
	});
	it('repairs the description on a rejected column without adding it again', async () => {
		const revision = '2026-01-01T00:00:00.000Z';
		const property = {
			id: 'widgets.p_effort_abcdef012345',
			tbl: 'widgets',
			col: 'p_effort_abcdef012345',
			label: 'Effort',
			type: 'number',
			updated_at: revision
		};
		const request = vi.fn(async (method: string) => {
			if (method === 'snapshot')
				return { catalog: { tables: [{ id: 'widgets' }], properties: [property] } };
			if (method === 'rejections')
				return {
					rejections: [{ table: 'catalog_properties', rowID: property.id, submitted: property }],
					nextOffset: null
				};
			return {};
		});
		const workspace = new CutoutWorkspace({ request } as unknown as Pick<
			WorkspaceDatabase,
			'request'
		>);
		await expect(
			workspace.addProperty('widgets', { name: 'Effort', type: 'number', description: 'Hours.' })
		).resolves.toBe(property.col);
		expect(request).toHaveBeenCalledWith('saveCatalogProperty', {
			table: 'widgets',
			column: property.col,
			expectedUpdatedAt: revision,
			fields: { description: 'Hours.' }
		});
	});

	it('saves an edited column description against the current catalog revision', async () => {
		const revision = '2026-01-01T00:00:00.000Z';
		const request = vi.fn(async (method: string) => {
			if (method === 'snapshot')
				return {
					catalog: {
						tables: [{ id: 'widgets' }, { id: 'frozen', readOnly: true }],
						properties: [
							{ tbl: 'widgets', col: 'effort', type: 'number', updated_at: revision },
							{ tbl: 'frozen', col: 'effort', type: 'number', updated_at: revision }
						]
					}
				};
			return {};
		});
		const workspace = new CutoutWorkspace({ request } as unknown as Pick<
			WorkspaceDatabase,
			'request'
		>);
		await workspace.saveColumnDescription('widgets', 'effort', '  Hours spent. ');
		expect(request).toHaveBeenCalledWith('saveCatalogProperty', {
			table: 'widgets',
			column: 'effort',
			expectedUpdatedAt: revision,
			fields: { description: 'Hours spent.' }
		});
		await expect(workspace.saveColumnDescription('frozen', 'effort', 'x')).rejects.toThrow(
			'read-only'
		);
		await expect(workspace.saveColumnDescription('widgets', 'missing', 'x')).rejects.toThrow();
	});

	it('moves a Markdown file reference only after a verified upload and rejects a stale edit', async () => {
		const revision = '2026-01-01T00:00:00.000Z';
		const draft = '34'.repeat(16);
		const request = vi.fn(async (method: string, args?: { view?: { table: string } }) => {
			switch (method) {
				case 'snapshot':
					return {
						catalog: {
							tables: [{ id: 'widgets', display: 'title' }],
							properties: [{ tbl: 'widgets', col: 'files', type: 'multi_ref', ref_table: 'files' }]
						}
					};
				case 'writeability':
					return { writable: true };
				case 'listViews':
					return { views: [], unavailable: null };
				case 'getViewDefault':
					return {};
				case 'mentionLabels':
					return [];
				case 'rows':
					return args?.view?.table === 'files'
						? [{ id: 'file', title: 'memo.md', updated_at: revision }]
						: [{ id: 'parent', files: ['file'] }];
				default:
					return {};
			}
		});
		const connection = { endpoint: 'https://soma.example', token: 'test-token' };
		const upload = vi.fn(async (_url, options: RequestInit) => {
			const file = options.body as File;
			expect(await file.text()).toBe('# Revised');
			return Response.json(
				{
					key: 'iris-files/' + draft,
					bytes: file.size,
					sha256: new Headers(options.headers).get('X-Content-SHA256')
				},
				{ status: 201 }
			);
		});
		vi.stubGlobal('fetch', upload);
		try {
			const workspace = new CutoutWorkspace(
				{ request } as unknown as Pick<WorkspaceDatabase, 'request'>,
				() => connection
			);
			await workspace.load('widgets');
			await expect(
				workspace.saveMarkdownResource(
					'widgets',
					'parent',
					'files',
					'file',
					'2025-01-01T00:00:00.000Z',
					'# Stale',
					draft
				)
			).rejects.toThrow('The file changed.');
			expect(upload).not.toHaveBeenCalled();
			await workspace.saveMarkdownResource(
				'widgets',
				'parent',
				'files',
				'file',
				revision,
				'# Revised',
				draft
			);
			expect(upload).toHaveBeenCalledOnce();
			expect(request).toHaveBeenCalledWith('write', {
				table: 'files',
				patch: { id: 'file', file_key: 'iris-files/' + draft, size: 9 },
				expectedUpdatedAt: revision
			});
			expect(request.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
				upload.mock.invocationCallOrder[0]
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it('uploads opaque, checksummed bytes and requires the returned receipt to match', async () => {
		const id = '11111111111111111111111111111111';
		const file = new File(['payload'], 'name.html', { type: 'text/html' });
		const accept = vi.fn(async (_url, options?: RequestInit) => {
			const digest = new Headers(options?.headers).get('X-Content-SHA256');
			return Response.json({ key: 'iris-files/' + id, bytes: 7, sha256: digest }, { status: 201 });
		});
		const connection = { endpoint: 'https://soma.example', token: 'test-token' };
		await expect(transferFile(connection, id, file, accept)).resolves.toBe('iris-files/' + id);
		expect(accept).toHaveBeenCalledWith(
			'https://soma.example/v1/files/iris-files/' + id,
			expect.objectContaining({
				method: 'PUT',
				headers: expect.objectContaining({
					'If-None-Match': '*',
					'Content-Type': 'application/octet-stream'
				}),
				redirect: 'error'
			})
		);
		await expect(
			transferFile(connection, id, file, async () => Response.json({ bytes: 0 }, { status: 201 }))
		).rejects.toThrow(/verify/);
	});
	it('reconciles a retried conditional upload against the retained checksum', async () => {
		const id = '11111111111111111111111111111111';
		const connection = { endpoint: 'https://soma.example', token: 'test-token' };
		const file = new File(['payload'], 'test.txt');
		let digest = '';
		const request = vi.fn(async (_url, options?: RequestInit) => {
			if (options?.method === 'PUT') {
				digest = new Headers(options.headers).get('X-Content-SHA256') ?? '';
				return new Response(null, { status: 412 });
			}
			return new Response(null, { headers: { 'Content-Length': '7', 'X-Content-SHA256': digest } });
		});
		await expect(transferFile(connection, id, file, request)).resolves.toBe('iris-files/' + id);
		expect(request).toHaveBeenCalledTimes(2);
		expect(request.mock.calls[1]?.[1]?.method).toBe('HEAD');
	});
});

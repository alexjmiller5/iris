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
		await workspace.addProperty('parents', { name: 'Related documents', type: 'document' });
		expect(request).toHaveBeenCalledWith(
			'saveCatalogProperty',
			expect.objectContaining({
				fields: expect.objectContaining({ type: 'multi_ref', ref_table: 'documents' })
			})
		);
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

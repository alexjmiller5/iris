import { describe, expect, it, vi } from 'vitest';

const { mount } = vi.hoisted(() => ({ mount: vi.fn() }));
vi.mock('svelte', () => ({ mount, unmount: vi.fn() }));
vi.mock('./components/MarkdownEditor.svelte', () => ({ default: {} }));

import { mountResourceMarkdown } from './resource-markdown-editor';

describe('linked Markdown editor', () => {
	it('opens retained attachments using the active workspace connection', async () => {
		const request = vi
			.fn<typeof fetch>()
			.mockResolvedValue(
				new Response('document attachment', { headers: { 'Content-Type': 'text/plain' } })
			);
		vi.stubGlobal('fetch', request);
		try {
			mountResourceMarkdown(
				{} as HTMLElement,
				{ id: 'note', label: 'Markdown' },
				{ endpoint: 'https://soma.example', token: 'test-token' }
			);
			const resolver = mount.mock.calls[0][1].props.resolveFile;
			const attachment = await resolver('notes/example/source file.txt');
			expect(request).toHaveBeenCalledWith(
				'https://soma.example/v1/files/notes/example/source%20file.txt',
				expect.objectContaining({ headers: { Authorization: 'Bearer test-token' } })
			);
			attachment.dispose();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

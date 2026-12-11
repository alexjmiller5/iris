import { mount, unmount, type ComponentProps } from 'svelte';
import MarkdownEditor from './components/MarkdownEditor.svelte';
import type { HubConnection } from './device-enrollment';
import { createRetainedFileResolver } from './retained-files';

export function mountResourceMarkdown(
	target: HTMLElement,
	props: ComponentProps<typeof MarkdownEditor>,
	connection?: HubConnection | null
) {
	const editor = mount(MarkdownEditor, {
		target,
		props: {
			...props,
			resolveFile: connection ? createRetainedFileResolver(connection) : undefined
		}
	});
	return () => void unmount(editor);
}

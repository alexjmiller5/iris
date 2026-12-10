import { mount, unmount, type ComponentProps } from 'svelte';
import MarkdownEditor from './components/MarkdownEditor.svelte';

export function mountResourceMarkdown(
	target: HTMLElement,
	props: ComponentProps<typeof MarkdownEditor>
) {
	const editor = mount(MarkdownEditor, { target, props });
	return () => void unmount(editor);
}

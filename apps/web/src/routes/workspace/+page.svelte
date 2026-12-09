<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { createHttpHub, irisHref } from 'iris-core/client';
	import { CutoutWorkspace } from '$lib/cutout-workspace';
	import { replicaSettings, runReplicaSync } from '$lib/cutout-sync';
	import { WorkspaceDatabase } from '$lib/database';
	import type { HubConnection } from '$lib/device-enrollment';
	import HubEnrollment from '$lib/HubEnrollment.svelte';
	import markup from '$lib/workspace-ui-markup.html?raw';

	const styles = ['appearance.css', 'style.css', 'title-cell.css', 'property-pickers.css'];
	const scripts = [
		'appearance.js',
		'property-pickers.js',
		'icons.js',
		'title-cell.js',
		'properties.js',
		'resources.js',
		'view-query.js',
		'views.js',
		'search.js',
		'navigation-keys.js',
		'navigation.js',
		'columns.js',
		'tables.js',
		'inline-record.js',
		'app.js'
	];

	type WorkspaceWindow = Window & {
		irisWorkspaceBackend?: object;
		irisWorkspaceRefresh?: () => void;
		irisWorkspaceConnectionChanged?: () => void;
	};
	const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
	let database = $state<WorkspaceDatabase | null>(null);
	let dialog = $state<HTMLDialogElement>();
	let endpoint = $state('');
	let connection = $state<HubConnection | null>(null);
	let status = $state('');
	let startupError = $state('');
	let busy = $state(false);
	let refreshTimer: ReturnType<typeof setTimeout>;
	let stopSync: (() => void) | undefined;

	function connect() {
		if (database && dialog && !dialog.open) dialog.showModal();
	}

	async function install(candidate: HubConnection, current: () => boolean) {
		const worker = database;
		if (!worker || !current()) throw new Error('Connection is no longer current.');
		busy = true;
		try {
			const result = createHttpHub(candidate.endpoint, candidate.token, fetch);
			const next = { endpoint: result.endpoint, token: candidate.token };
			await worker.request('sync', { ...next, ...replicaSettings() });
			if (database !== worker || !current()) return;
			stopSync?.();
			connection = next;
			endpoint = next.endpoint;
			status = 'Connected';
			(window as WorkspaceWindow).irisWorkspaceConnectionChanged?.();
			stopSync = runReplicaSync(worker, next, (error, syncing) => {
				status = error || (syncing ? 'Syncing…' : 'Connected');
			});
			scheduleRefresh();
			dialog?.close();
		} finally {
			busy = false;
		}
	}

	function scheduleRefresh() {
		clearTimeout(refreshTimer);
		refreshTimer = setTimeout(() => (window as WorkspaceWindow).irisWorkspaceRefresh?.(), 100);
	}

	onMount(() => {
		let disposed = false;
		const surface = window as WorkspaceWindow;
		const elements: HTMLScriptElement[] = [];
		const worker = new WorkspaceDatabase();
		const workspace = new CutoutWorkspace(worker, () => connection);
		database = worker;
		worker.addEventListener('change', scheduleRefresh);
		async function start() {
			const opened = await worker.request('open', {});
			if (disposed) return;
			endpoint = opened.hubEndpoint ?? '';
			surface.irisWorkspaceBackend = {
				load: (table?: string, view?: string, offset?: number) =>
					workspace.load(table, view, offset),
				write: workspace.write.bind(workspace),
				runAction: workspace.runAction.bind(workspace),
				trash: workspace.trash.bind(workspace),
				search: workspace.search.bind(workspace),
				loadRecord: workspace.loadRecord.bind(workspace),
				resolveRecordLink: (table: string, row: string) =>
					worker.request('resolveSourceLink', { url: irisHref('row', table, row) }),
				addProperty: workspace.addProperty.bind(workspace),
				getResource: workspace.getResource.bind(workspace),
				saveDocument: workspace.saveDocument.bind(workspace),
				resourceMembership: workspace.resourceMembership.bind(workspace),
				availableResources: workspace.availableResources.bind(workspace),
				uploadResource: workspace.uploadResource.bind(workspace),
				downloadResource: workspace.downloadResource.bind(workspace),
				connect,
				connectionLabel: () =>
					connection
						? 'Connected to Soma'
						: opened.hubEndpoint
							? 'Reconnect to Soma'
							: 'Connect to a hub'
			};
			await tick();
			for (const name of scripts) {
				if (disposed) return;
				await new Promise<void>((resolve, reject) => {
					const element = document.createElement('script');
					element.src = '/workspace-ui/' + name;
					element.onload = () => resolve();
					element.onerror = () =>
						reject(new Error('Could not load the workspace. Reload and try again.'));
					elements.push(element);
					document.head.appendChild(element);
				});
			}
		}
		void start().catch((error) => {
			if (!disposed) startupError = message(error);
		});
		return () => {
			disposed = true;
			stopSync?.();
			clearTimeout(refreshTimer);
			worker.removeEventListener('change', scheduleRefresh);
			worker.close();
			for (const element of elements) element.remove();
			delete surface.irisWorkspaceBackend;
			delete surface.irisWorkspaceRefresh;
			delete surface.irisWorkspaceConnectionChanged;
		};
	});
</script>

<svelte:head>
	<title>Iris</title>
	{#each styles as name}<link rel="stylesheet" href={'/workspace-ui/' + name} />{/each}
</svelte:head>

{@html markup}

{#if startupError}<p class="workspace-startup" role="alert">{startupError}</p>{/if}
<dialog bind:this={dialog} class="workspace-connection" aria-label="Connect to a hub">
	<header>
		<h2>Connect to a hub</h2>
		<button type="button" onclick={() => dialog?.close()} aria-label="Close">Close</button>
	</header>
	{#if database}<HubEnrollment
			core={database}
			bind:endpoint
			disabled={busy}
			onconnect={install}
		/>{/if}
	{#if connection}<p role="status">{status}</p>{/if}
</dialog>

<style>
	.workspace-connection {
		--connection-paper: light-dark(#ffffff, #191919);
		--connection-ink: light-dark(#191919, #f0efed);
		--connection-rule: light-dark(#e9e9e7, #373737);
		--connection-muted: light-dark(#625f5a, #bcbab6);
		--connection-hover: color-mix(in srgb, var(--connection-paper), var(--connection-ink) 9%);
		--connection-active: color-mix(in srgb, var(--connection-paper), var(--connection-ink) 16%);
		--connection-accent: light-dark(#246eba, #82b8ed);
		--connection-on-accent: light-dark(#ffffff, #191919);
		max-width: min(420px, calc(100% - 32px));
		width: 100%;
		margin: auto;
		padding: 16px;
		border: 1px solid var(--connection-rule);
		border-radius: 12px;
		background: var(--connection-paper);
		color: var(--connection-ink);
	}
	.workspace-connection::backdrop {
		background: #0006;
	}
	.workspace-connection header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 12px;
	}
	.workspace-connection h2 {
		font-size: 1rem;
		font-weight: 650;
	}
	.workspace-connection header button {
		padding: 0.35rem 0.55rem;
		border-radius: 0.4rem;
		font-size: 0.78rem;
		font-weight: 600;
	}
	.workspace-connection header button:hover {
		background: var(--connection-hover);
	}
	.workspace-connection header button:active {
		background: var(--connection-active);
	}
	.workspace-connection header button:focus-visible {
		outline: 2px solid var(--connection-accent);
		outline-offset: 2px;
	}
	.workspace-startup {
		position: fixed;
		bottom: 16px;
		left: 16px;
		padding: 8px;
		z-index: 10;
	}
</style>

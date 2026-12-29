<script lang="ts">
	import { calendarContext } from '$lib/calendar-context';
	import { onMount, tick } from 'svelte';
	import { version } from '$app/environment';
	import { createHttpHub, irisHref, type RejectedEdit, type SyncStatus } from 'iris-core/client';
	import { CutoutWorkspace } from '$lib/cutout-workspace';
	import { savedUndoShortcut } from '$lib/undo-shortcut';
	import { replicaSettings, runReplicaSync } from '$lib/cutout-sync';
	import { WorkspaceDatabase } from '$lib/database';
	import { sessionRequest, type HubConnection } from '$lib/device-enrollment';
	import {
		browserSession,
		workspaceSyncIndicator,
		type SyncActivity
	} from '$lib/workspace-session';
	import HubEnrollment from '$lib/HubEnrollment.svelte';
	import RejectedEdits from '$lib/RejectedEdits.svelte';
	import Skeleton from '$lib/Skeleton.svelte';
	import { rejectionSnapshot, type RejectionSnapshot } from '$lib/rejection-inbox';
	import markup from '$lib/workspace-ui-markup.html?raw';
	import tablerIconSet from '@iconify-json/tabler/icons.json?url';

	const workspaceAsset = (name: string) =>
		'/workspace-ui/' + name + '?v=' + encodeURIComponent(version);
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
		'navigation.js',
		'charts.js',
		'grouping.js',
		'navigation-keys.js',
		'columns.js',
		'tables.js',
		'page-defaults.js',
		'inline-record.js',
		'app.js'
	];

	type WorkspaceWindow = Window & {
		irisWorkspaceBackend?: object;
		irisReplicaPreference?: () => Parameters<typeof replicaSettings>[0];
		irisWorkspaceRefresh?: () => void;
		irisWorkspaceNavigationReady?: Promise<void>;
		irisWorkspaceConnectionChanged?: () => void;
		irisWorkspaceReviewEdit?: (table: string, row: string, message: string) => Promise<void>;
	};
	const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
	let workspace: CutoutWorkspace;
	let database = $state<WorkspaceDatabase | null>(null);
	let dialog = $state<HTMLDialogElement>();
	let endpoint = $state('');
	let connection = $state<HubConnection | null>(null);
	let status = $state('');
	let startupError = $state('');
	let startupSlow = $state(false);
	let busy = $state(false);
	let refreshTimer: ReturnType<typeof setTimeout>;
	let replicaSync: ReturnType<typeof runReplicaSync> | undefined;
	let expirationTimer: ReturnType<typeof setTimeout>;
	let syncSnapshot: SyncStatus | undefined;
	let rejectionReview = $state<{ total: number; snapshot: RejectionSnapshot }>();
	let syncing = false;
	let merging = false;
	let progress: SyncActivity | undefined;
	let syncError = '';
	let focusedTable = '';
	let sessionGeneration = 0;
	let remembered = false;
	let boundEndpoint = '';
	let sessionChannel: BroadcastChannel | undefined;

	function updateConnection() {
		(window as WorkspaceWindow).irisWorkspaceConnectionChanged?.();
	}

	function disconnect() {
		sessionGeneration++;
		clearTimeout(expirationTimer);
		replicaSync?.stop();
		replicaSync = undefined;
		connection = null;
		remembered = false;
		syncError = '';
		syncing = false;
		updateConnection();
	}

	function startConnection(worker: WorkspaceDatabase, next: HubConnection, expires?: number) {
		replicaSync?.stop();
		clearTimeout(expirationTimer);
		syncing = false;
		progress = undefined;
		connection = next;
		endpoint = boundEndpoint = next.endpoint;
		remembered = expires !== undefined;
		syncError = '';
		status = remembered ? 'Connected' : 'Connected for this page.';
		if (expires !== undefined) {
			const check = () => {
				const wait = expires - Date.now();
				if (wait <= 0) disconnect();
				else expirationTimer = setTimeout(check, Math.min(wait, 2_000_000_000));
			};
			check();
		}
		updateConnection();
		replicaSync = runReplicaSync(
			worker,
			next,
			(error, active, following) => {
				if (connection?.token !== next.token) return;
				syncing = active;
				merging = following;
				progress = undefined;
				syncError = error;
				// Even a failed sync can commit a partial pull.
				if (error) workspace.invalidateCatalog();
				status =
					error || (active ? 'Syncing…' : remembered ? 'Connected' : 'Connected for this page.');
				updateConnection();
				if (!active) void updateSyncSnapshot(worker);
				if (error === 'hub HTTP 401' || error === 'hub HTTP 403')
					void checkRevocation(worker, next);
			},
			() => replicaSettings((window as WorkspaceWindow).irisReplicaPreference?.())
		);
		scheduleRefresh();
	}

	async function checkRevocation(worker: WorkspaceDatabase, next: HubConnection) {
		try {
			const reply = await sessionRequest(next, 'GET', AbortSignal.timeout(8_000));
			if (database !== worker || connection?.token !== next.token) return;
			if ([401, 403].includes(reply.status)) {
				if (remembered) await browserSession('DELETE').catch(() => {});
				if (database === worker && connection?.token === next.token) {
					disconnect();
					sessionChannel?.postMessage('signed-out');
				}
			}
		} catch {
			// Keep the session during a transient network or hub error.
		}
	}

	async function restore(worker: WorkspaceDatabase) {
		if (busy || connection) return;
		const revision = ++sessionGeneration;
		const current = () =>
			database === worker && revision === sessionGeneration && !connection && !busy;
		try {
			const saved = await browserSession('POST');
			if (!saved?.connection || !current()) return;
			const next = saved.connection;
			await worker.request('enrollmentEndpoint', { endpoint: next.endpoint });
			const reply = await sessionRequest(next, 'GET', AbortSignal.timeout(8_000));
			if (!current()) return;
			if ([401, 403].includes(reply.status)) {
				await browserSession('DELETE');
				return;
			}
			if (reply.status !== 200) return;
			const verified = await worker.request('validateDeviceSession', { data: reply.data });
			if (verified.replica.allowed && current()) startConnection(worker, next, saved.expires);
		} catch {
			// The local replica stays available if a network service is down.
		}
	}

	async function signOut() {
		if (busy || !connection) return;
		busy = true;
		try {
			await browserSession('DELETE');
			disconnect();
			sessionChannel?.postMessage('signed-out');
			dialog?.close();
		} catch {
			status = 'Could not sign out. Try again when online.';
		} finally {
			busy = false;
		}
	}

	async function updateSyncSnapshot(worker: WorkspaceDatabase) {
		try {
			const snapshot = await worker.request('status');
			if (database !== worker) return;
			syncSnapshot = snapshot;
			updateConnection();
			if (dialog?.open) {
				const review = snapshot.rejected
					? await rejectionSnapshot(() => worker.request('rejections', { limit: 100, offset: 0 }))
					: undefined;
				if (database === worker && dialog.open)
					rejectionReview = review ? { total: snapshot.rejected, snapshot: review } : undefined;
			}
		} catch {
			// The database can close while a status read is in flight.
		}
	}

	function connect() {
		if (database && dialog && !dialog.open) {
			dialog.showModal();
			void updateSyncSnapshot(database);
		}
	}

	async function reviewEdit(entry: RejectedEdit) {
		dialog?.close();
		const detail = entry.errors
			.map((error) => String(error.message ?? error.rule ?? 'Could not sync.'))
			.join(' ');
		await (window as WorkspaceWindow).irisWorkspaceReviewEdit?.(entry.table, entry.rowID, detail);
	}

	async function install(candidate: HubConnection, current: () => boolean) {
		const worker = database;
		if (!worker || !current()) throw new Error('Connection is no longer current.');
		busy = true;
		sessionGeneration++;
		try {
			const result = createHttpHub(candidate.endpoint, candidate.token, fetch);
			const next = { endpoint: result.endpoint, token: candidate.token };
			// The approval is done here. Its download runs and retries in the background.
			const saved = await browserSession('PUT', next).catch(() => null);
			if (database !== worker || !current()) return;
			startConnection(worker, next, saved?.expires);
			dialog?.close();
		} finally {
			busy = false;
		}
	}

	/** The open table downloads first; a large one, which waits until it is opened, catches up now. */
	async function focusTable(worker: WorkspaceDatabase, table: string) {
		if (!table || table === focusedTable) return;
		focusedTable = table;
		await worker.request('focus', { table });
		replicaSync?.retry();
	}

	function scheduleRefresh() {
		clearTimeout(refreshTimer);
		refreshTimer = setTimeout(() => (window as WorkspaceWindow).irisWorkspaceRefresh?.(), 100);
	}

	onMount(() => {
		let disposed = false;
		let navigationReady = false;
		let tableSnapshotRevision = 0;
		let opening = 0;
		const surface = window as WorkspaceWindow;
		const elements: HTMLScriptElement[] = [];
		let worker: WorkspaceDatabase;
		function failStartup(error: unknown) {
			startupError = message(error);
			document.querySelector('#workspace-loading')?.setAttribute('hidden', '');
		}
		try {
			worker = new WorkspaceDatabase();
		} catch (error) {
			failStartup(error);
			return;
		}
		const startupTimer = setTimeout(() => (startupSlow = true), 12000);
		workspace = new CutoutWorkspace(worker, () => connection);
		database = worker;
		sessionChannel = new BroadcastChannel('iris:soma-session');
		sessionChannel.onmessage = (event) => {
			if (event.data === 'signed-out') disconnect();
		};
		function changed() {
			workspace.invalidateCatalog();
			tableSnapshotRevision++;
			scheduleRefresh();
			void updateSyncSnapshot(worker);
		}
		function syncProgress(event: Event) {
			if (!syncing) return;
			progress = (event as CustomEvent<SyncActivity>).detail;
			updateConnection();
		}
		worker.addEventListener('syncprogress', syncProgress);
		worker.addEventListener('change', changed);
		function online() {
			updateConnection();
			if (navigationReady) void restore(worker);
		}
		window.addEventListener('online', online);
		window.addEventListener('offline', updateConnection);
		async function start() {
			const opened = await worker.request('open', {});
			if (disposed) return;
			endpoint = boundEndpoint = opened.hubEndpoint ?? '';
			syncSnapshot = opened.status;
			surface.irisWorkspaceBackend = {
				load: async (
					table?: string,
					view?: string,
					offset?: number,
					minimumRows?: number,
					retainedIds?: string[],
					groupState?: Parameters<CutoutWorkspace['load']>[5]
				) => {
					const turn = ++opening;
					const focus = (id: string) => void focusTable(worker, id).catch(() => {});
					if (table) focus(table);
					const payload = await workspace.load(
						table,
						view,
						offset,
						minimumRows,
						retainedIds,
						groupState
					);
					if (turn === opening) focus(payload.table);
					return payload;
				},
				outline: workspace.outline.bind(workspace),
				logicalDay: (zone?: string, start?: number) =>
					calendarContext(zone, new Date(), start).today,
				write: workspace.write.bind(workspace),
				runAction: workspace.runAction.bind(workspace),
				duplicateRow: workspace.duplicateRow.bind(workspace),
				trash: workspace.trash.bind(workspace),
				undoSavedChange: workspace.undoSavedChange.bind(workspace),
				savePreference: workspace.savePreference.bind(workspace),
				loadTablerIconSet: async () => {
					const response = await fetch(tablerIconSet, { cache: 'force-cache' });
					if (!response.ok) throw new Error('Could not load view icons.');
					return response.json();
				},
				savedUndoShortcut,
				search: workspace.search.bind(workspace),
				loadRecord: workspace.loadRecord.bind(workspace),
				loadMoreFromHub: workspace.loadMoreFromHub.bind(workspace),
				loadReference: workspace.loadReference.bind(workspace),
				linkGroups: workspace.linkGroups.bind(workspace),
				referenceTitle: workspace.referenceTitle.bind(workspace),
				referenceOptions: workspace.referenceOptions.bind(workspace),
				recordSyncIssues: (table: string, id: string) =>
					worker.request('recordSyncIssues', { table, id }),
				resolveRecordLink: (table: string, row: string) =>
					worker.request('resolveSourceLink', { url: irisHref('row', table, row) }),
				addProperty: workspace.addProperty.bind(workspace),
				saveColumnDescription: workspace.saveColumnDescription.bind(workspace),
				columnDescriptionRepair: workspace.columnDescriptionRepair.bind(workspace),
				repairColumnDescription: workspace.repairColumnDescription.bind(workspace),
				createView: workspace.createView.bind(workspace),
				renderChart: async (...args: Parameters<typeof import('$lib/chart-view').renderChart>) =>
					(await import('$lib/chart-view')).renderChart(...args),
				renameView: workspace.renameView.bind(workspace),
				previewViewFilters: workspace.previewViewFilters.bind(workspace),
				saveViewFilters: workspace.saveViewFilters.bind(workspace),
				saveViewSorts: workspace.saveViewSorts.bind(workspace),
				saveViewGrouping: workspace.saveViewGrouping.bind(workspace),
				saveViewChart: workspace.saveViewChart.bind(workspace),
				setDefaultView: workspace.setDefaultView.bind(workspace),
				deleteView: workspace.deleteView.bind(workspace),
				loadFavorites: workspace.loadFavorites.bind(workspace),
				saveFavorite: workspace.saveFavorite.bind(workspace),
				getResource: workspace.getResource.bind(workspace),
				mountResourceMarkdown: async (
					target: HTMLElement,
					props: Parameters<
						typeof import('$lib/resource-markdown-editor').mountResourceMarkdown
					>[1],
					signal: AbortSignal
				) => {
					const { mountResourceMarkdown } = await import('$lib/resource-markdown-editor');
					if (!signal.aborted) return mountResourceMarkdown(target, props, connection);
				},
				saveDocument: workspace.saveDocument.bind(workspace),
				saveMarkdownResource: workspace.saveMarkdownResource.bind(workspace),
				resourceMembership: workspace.resourceMembership.bind(workspace),
				reorderResources: workspace.reorderResources.bind(workspace),
				availableResources: workspace.availableResources.bind(workspace),
				uploadResource: workspace.uploadResource.bind(workspace),
				downloadResource: workspace.downloadResource.bind(workspace),
				connect,
				retrySync: () => replicaSync?.retry(),
				tabStorageScope: () => boundEndpoint,
				tableSnapshotRevision: () => tableSnapshotRevision,
				syncIndicator: () =>
					workspaceSyncIndicator({
						connected: Boolean(connection),
						bound: Boolean(boundEndpoint),
						online: navigator.onLine,
						syncing,
						merging,
						progress,
						error: syncError,
						snapshot: syncSnapshot
					})
			};
			await tick();
			for (const name of scripts) {
				if (disposed) return;
				await new Promise<void>((resolve, reject) => {
					const element = document.createElement('script');
					element.src = workspaceAsset(name);
					element.onload = () => resolve();
					element.onerror = () =>
						reject(new Error('Could not load the workspace. Reload and try again.'));
					elements.push(element);
					document.head.appendChild(element);
				});
			}
			if (!document.querySelector('.iris-workspace[data-ready=true]'))
				throw new Error('The workspace interface did not start.');
			await surface.irisWorkspaceNavigationReady;
			if (disposed) return;
			navigationReady = true;
			void restore(worker);
		}
		void start()
			.catch((error) => {
				if (!disposed) failStartup(error);
			})
			.finally(() => {
				clearTimeout(startupTimer);
				if (!disposed) {
					startupSlow = false;
					if (document.querySelector('#database[aria-busy=false]'))
						document.querySelector('#workspace-loading')?.setAttribute('hidden', '');
				}
			});
		return () => {
			disposed = true;
			clearTimeout(startupTimer);
			replicaSync?.stop();
			clearTimeout(expirationTimer);
			clearTimeout(refreshTimer);
			sessionChannel?.close();
			database = null;
			worker.removeEventListener('syncprogress', syncProgress);
			worker.removeEventListener('change', changed);
			window.removeEventListener('online', online);
			window.removeEventListener('offline', updateConnection);
			worker.close();
			for (const element of elements) element.remove();
			delete surface.irisWorkspaceBackend;
			delete surface.irisWorkspaceRefresh;
			delete surface.irisWorkspaceNavigationReady;
			delete surface.irisWorkspaceConnectionChanged;
			delete surface.irisWorkspaceReviewEdit;
		};
	});
</script>

<svelte:head>
	<title>Iris</title>
	{#each styles as name}<link rel="stylesheet" href={workspaceAsset(name)} />{/each}
	<!-- Fetch together and leave execution to the ordered loader once the database opens. -->
	{#each scripts as name}<link rel="preload" as="script" href={workspaceAsset(name)} />{/each}
</svelte:head>

{@html markup}

{#if startupError || startupSlow}
	<div class="workspace-startup" role={startupError ? 'alert' : 'status'}>
		<p>{startupError || 'Opening the local workspace is taking longer than expected.'}</p>
		<button type="button" onclick={() => location.reload()}>Reload workspace</button>
	</div>
{/if}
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
	{#if database && rejectionReview}
		<RejectedEdits
			core={database}
			total={rejectionReview.total}
			snapshot={rejectionReview.snapshot}
			disabled={busy}
			onreview={reviewEdit}
		/>
	{/if}
	{#if connection}
		{#if status === 'Syncing…'}<Skeleton shape="lines" rows={2} label={status} />{:else}<p
				role="status"
			>
				{status}
			</p>{/if}
		<button class="sign-out" type="button" onclick={signOut} disabled={busy}
			>Sign out of Soma</button
		>
	{/if}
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
	.workspace-connection .sign-out {
		margin-top: 10px;
		padding: 6px 8px;
		border: 1px solid var(--connection-rule);
		border-radius: 6px;
	}
	.workspace-startup {
		position: fixed;
		bottom: 16px;
		left: 16px;
		right: 16px;
		margin-inline: auto;
		max-width: 420px;
		padding: 12px;
		z-index: 10;
		background: var(--connection-panel, light-dark(white, #252525));
		border: 1px solid var(--connection-rule, light-dark(#ddd, #383838));
		border-radius: 8px;
	}
	.workspace-startup p {
		margin: 0 0 8px;
	}
	.workspace-startup button {
		padding: 5px 8px;
		border: 1px solid currentColor;
		border-radius: 5px;
	}
</style>

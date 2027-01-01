<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import Skeleton from './Skeleton.svelte';
	import { IconArrowUpRight, IconKey, IconX } from '@tabler/icons-svelte';
	import {
		DeviceEnrollment,
		type EnrollmentCore,
		type EnrollmentState,
		type HubConnection
	} from './device-enrollment';
	let {
		core,
		endpoint = $bindable(''),
		token = $bindable(''),
		pending = $bindable(false),
		disabled = false,
		onconnect
	}: {
		core: EnrollmentCore;
		endpoint?: string;
		token?: string;
		pending?: boolean;
		disabled?: boolean;
		onconnect(connection: HubConnection, current: () => boolean): Promise<void>;
	} = $props();
	let name = $state('Iris browser');
	let enrollmentState = $state<EnrollmentState>({ phase: 'idle', message: '' });
	let model: DeviceEnrollment | undefined;
	let disposed = false;
	onMount(() => {
		model = new DeviceEnrollment({
			core,
			changed(next) {
				if (!disposed) {
					enrollmentState = next;
					pending = ['generating', 'pending', 'connecting'].includes(next.phase);
				}
			},
			install: onconnect
		});
	});
	onDestroy(() => {
		disposed = true;
		void model?.cancel();
	});
	function changedEndpoint() {
		void model?.cancel();
	}
</script>

<div class="enrollment">
	<label for="endpoint">Hub address</label>
	<input
		id="endpoint"
		type="url"
		bind:value={endpoint}
		oninput={changedEndpoint}
		placeholder="https://your-hub.example"
		{disabled}
	/>
	<label for="device-name">Device name</label>
	<input id="device-name" bind:value={name} maxlength="100" disabled={disabled || pending} />
	<button
		type="button"
		onclick={() => void model?.start(endpoint, name)}
		disabled={disabled || pending || !endpoint || !name.trim()}
	>
		<IconKey size={16} />Approve this browser
	</button>
	{#if enrollmentState.approval && enrollmentState.phase === 'pending'}
		<p class="code">Approval code: <strong>{enrollmentState.approval.code}</strong></p>
		<a
			class="approval"
			href={enrollmentState.approval.url}
			target="_blank"
			rel="noopener noreferrer"
		>
			Open approval page <IconArrowUpRight size={16} />
		</a>
		<p class="hint">Confirm the code at your hub.</p>
	{/if}
	{#if pending}<button class="secondary" type="button" onclick={() => void model?.cancel()}>
			<IconX size={16} />Cancel approval
		</button>{/if}
	{#if enrollmentState.phase === 'generating' || enrollmentState.phase === 'connecting'}
		<Skeleton shape="lines" rows={2} label={enrollmentState.message} />
	{:else if enrollmentState.message}<p
			role={enrollmentState.phase === 'failed' ? 'alert' : 'status'}
			class="hint"
		>
			{enrollmentState.message}
		</p>{/if}
	<details>
		<summary>Use a device token</summary>
		<label for="token">Device token</label>
		<input
			id="token"
			type="password"
			bind:value={token}
			oninput={changedEndpoint}
			autocomplete="off"
			disabled={disabled || pending}
		/>
		<button
			type="button"
			onclick={() => void model?.manual({ endpoint, token })}
			disabled={disabled || pending || !endpoint || !token}
		>
			Connect
		</button>
		<p class="hint">Use a dedicated full device token.</p>
	</details>
</div>

<style>
	.enrollment {
		display: grid;
		gap: 0.55rem;
		min-width: 0;
	}
	label {
		font-size: 0.78rem;
		font-weight: 600;
	}
	input {
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		border: 1px solid var(--connection-rule, var(--color-rule));
		border-radius: 0.4rem;
		padding: 0.55rem;
		background: var(--connection-paper, var(--color-paper));
		font: inherit;
		font-size: 0.8rem;
	}
	button,
	.approval {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.4rem;
		padding: 0.55rem;
		border-radius: 0.4rem;
		font-size: 0.78rem;
		background: var(--connection-accent, var(--color-accent));
		color: var(--connection-on-accent, var(--color-on-accent));
		font-weight: 600;
		cursor: pointer;
	}
	button:enabled:hover,
	.approval:hover {
		background: color-mix(
			in srgb,
			var(--connection-accent, var(--color-accent)),
			var(--connection-ink, var(--color-ink)) 12%
		);
	}
	button:enabled:active,
	.approval:active {
		background: color-mix(
			in srgb,
			var(--connection-accent, var(--color-accent)),
			var(--connection-ink, var(--color-ink)) 22%
		);
	}
	button.secondary {
		background: var(--connection-paper, var(--color-paper));
		color: var(--connection-ink, var(--color-ink));
		border: 1px solid var(--connection-rule, var(--color-rule));
	}
	button.secondary:enabled:hover,
	summary:hover {
		background: var(--connection-hover, var(--color-bone));
	}
	button.secondary:enabled:active,
	summary:active {
		background: var(--connection-active, var(--color-rule));
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.hint {
		font-size: 0.75rem;
		color: var(--connection-muted, var(--color-muted));
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.code {
		font-size: 0.8rem;
	}
	.code strong {
		font-family: ui-monospace, monospace;
	}
	summary {
		cursor: pointer;
		font-size: 0.8rem;
		margin: 0.4rem 0;
		padding: 0.35rem 0.5rem;
		border-radius: 0.4rem;
	}
	details label {
		display: block;
		margin: 0.5rem 0;
	}
	details button {
		width: 100%;
		margin-top: 0.55rem;
	}
	input:focus-visible,
	button:focus-visible,
	a:focus-visible,
	summary:focus-visible {
		outline: 2px solid var(--connection-accent, var(--color-accent));
		outline-offset: 2px;
	}
</style>

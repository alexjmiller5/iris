<script lang="ts">
	import { rowCopyIds } from './copy-row-ids';
	import { onDestroy, tick } from 'svelte';
	// virtua keeps an ssrCount range until the first scroll, so only server renders use one.
	import { browser } from '$app/env';
	import { Virtualizer } from 'virtua/svelte';
	import {
		IconPlus,
		IconArrowsDiagonal,
		IconCopy,
		IconTrash,
		IconRestore,
		IconArrowUp,
		IconArrowDown,
		IconSortAscending,
		IconSortDescending,
		IconSquare,
		IconSquareCheckFilled,
		IconTextWrap
	} from '@tabler/icons-svelte';
	import { anchored } from './popover';
	import type { Property, Row, RowAction, ViewLayoutItem } from 'iris-core/client';
	import type { AttachmentOutbox } from './attachments';
	import FieldEditor from './FieldEditor.svelte';
	import Skeleton from './Skeleton.svelte';
	import OptionChip from './OptionChip.svelte';
	import { chipValues, flagValue, isFlag } from './cell-values';
	import type { RetainedFileResolver } from './retained-files';
	import {
		createCellEditor,
		moveCell,
		type CellDraft,
		type CellKey,
		type CellState
	} from './record-grid';
	let {
		rows,
		selectedIds = $bindable(),
		properties,
		widths,
		loading = false,
		busy,
		canCreate,
		canTrash = false,
		trash = false,
		format,
		canEdit,
		onbegin,
		oncommit,
		onopen,
		onnew,
		onduplicate,
		oncopy,
		ontrash = async () => false,
		edit = $bindable(null),
		options = {},
		referenceOptions = () => [],
		onsearch = () => {},
		resolveFile,
		attachments,
		onopenlink,
		actions = [],
		actionLayout = undefined,
		canRunAction = false,
		onaction = async () => {},
		sortOf = () => null,
		onsort,
		wrapped = [],
		onwrap

		/** The page's rows are still being read: empty rows show placeholders, not an empty grid. */
		/** The column's sort direction in the current view, if it is sorted. */
		/** Column header menu: sort the view by this column. */
		/** Columns whose cells wrap their full text; rows grow to fit. */
		/** Column header menu: turn Wrap text on or off for this column. */
	}: {
		rows: Row[];
		selectedIds?: string[];
		actions?: RowAction[];
		actionLayout?: ViewLayoutItem[];
		canRunAction?: boolean;
		onaction?: (actionId: string, row: Row) => Promise<void>;
		properties: Property[];
		widths: Record<string, number>;
		loading?: boolean;
		busy: boolean;
		canCreate: boolean;
		canTrash?: boolean;
		trash?: boolean;
		format(p: Property, value: unknown): string;
		canEdit(p: Property): boolean;
		onbegin(cell: CellKey): Promise<Row | false>;
		oncommit(edit: CellDraft): Promise<Row>;
		onopen(id: string): Promise<boolean>;
		onnew(): Promise<boolean>;
		onduplicate(id: string): Promise<boolean>;
		oncopy?(ids: string[]): Promise<void>;
		ontrash?(id: string): Promise<boolean>;
		edit?: CellDraft | null;
		options?: Record<string, string[]>;
		referenceOptions?(p: Property): { id: string; label: string }[];
		onsearch?(p: Property, query: string): void;
		resolveFile?: RetainedFileResolver;
		attachments?: AttachmentOutbox;
		onopenlink?(href: string): Promise<boolean>;
		sortOf?: (column: string) => 'asc' | 'desc' | null;
		onsort?: (column: string, direction: 'asc' | 'desc') => void;
		wrapped?: string[];
		onwrap?: (column: string, wrap: boolean) => void;
	} = $props();
	const columnMenu = $derived(!!onsort || !!onwrap);
	const gridId = $props.id();
	let headerMenu = $state<HTMLElement>(),
		headerAnchor = $state<HTMLElement>(),
		headerColumn = $state('');
	let rowMenu = $state<HTMLDivElement>();
	let rowAnchor = $state<HTMLElement>();
	let copyIds = $state<string[]>([]);
	async function rowContext(event: MouseEvent, rowId: string) {
		if (
			!oncopy ||
			busy ||
			edit ||
			(event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')
		)
			return;
		event.preventDefault();
		copyIds = rowCopyIds(rowId, selectedIds ?? []);
		rowAnchor = (event.target as HTMLElement).closest<HTMLElement>('[role="row"]') ?? undefined;
		await tick();
		rowMenu?.showPopover();
		rowMenu?.querySelector('button')?.focus();
	}

	function sortBy(direction: 'asc' | 'desc') {
		headerMenu?.hidePopover();
		onsort?.(headerColumn, direction);
	}
	function toggleWrap() {
		headerMenu?.hidePopover();
		onwrap?.(headerColumn, !wrapped.includes(headerColumn));
	}
	let root: HTMLDivElement, virtualizer: Virtualizer<Row>;
	let scrollRef: HTMLDivElement | undefined = $state();
	let cursor = $state<CellKey | null>(null);
	let cellState = $state<CellState>({ edit: null, phase: 'idle', error: '' });
	let alive = true;
	const controller = createCellEditor((next) => {
		if (alive) {
			cellState = next;
			edit = next.edit;
		}
	});
	onDestroy(() => {
		alive = false;
		controller.discard();
	});
	$effect(() => {
		if (!edit && cellState.edit && cellState.phase !== 'saving' && cellState.phase !== 'loading')
			controller.discard();
	});
	const gridItems = $derived.by(() => {
		const candidates = [
			...properties.map((p) => ({ kind: 'column' as const, id: p.col })),
			...actions.map((a) => ({ kind: 'action' as const, id: a.id }))
		];
		const ordered = (actionLayout ?? []).filter((i) =>
			candidates.some((c) => c.kind === i.kind && c.id === i.id)
		);
		return [
			...ordered,
			...candidates.filter((c) => !ordered.some((i) => c.kind === i.kind && c.id === i.id))
		];
	});
	const columns = $derived(
		gridItems.filter((item) => item.kind === 'column').map((item) => item.id)
	);
	$effect(() => {
		if (
			cursor &&
			!edit &&
			(!columns.includes(cursor.column) || !rows.some((row) => String(row.id) === cursor?.rowId))
		)
			cursor = moveCell(rows, columns, cursor, 0, 0);
	});
	const itemWidth = (item: ViewLayoutItem) =>
		item.kind === 'action'
			? 180
			: Number.isFinite(widths[item.id])
				? Math.min(800, Math.max(96, widths[item.id]))
				: item.id === properties[0]?.col && !actionLayout
					? 280
					: 180;
	const selectionEnabled = $derived(selectedIds !== undefined);
	const layout = $derived(
		(selectionEnabled ? '44px ' : '') + gridItems.map((i) => `${itemWidth(i)}px`).join(' ')
	);
	const totalWidth = $derived(
		(selectionEnabled ? 44 : 0) + gridItems.reduce((sum, i) => sum + itemWidth(i), 0)
	);
	const loadedIds = $derived(
		rows.map((row) => row.id).filter((id): id is string => typeof id === 'string')
	);
	const allSelected = $derived(
		loadedIds.length > 0 && loadedIds.every((id) => selectedIds?.includes(id))
	);
	function selectRow(id: string, checked: boolean) {
		selectedIds = checked
			? [...new Set([...(selectedIds ?? []), id])]
			: (selectedIds ?? []).filter((value) => value !== id);
	}
	let runningAction = $state(false);
	async function runAction(id: string, row: Row) {
		if (busy || runningAction || !canRunAction) return;
		runningAction = true;
		try {
			const saved = await commit();
			if (saved && alive) {
				const target =
					typeof saved === 'object' && String(saved.id) === String(row.id) ? saved : row;
				await onaction(id, target);
			}
		} finally {
			runningAction = false;
		}
	}

	const activeIndex = $derived(
		rows.findIndex((row) => String(row.id) === (edit?.cell.rowId ?? cursor?.rowId))
	);
	const label = (p: Property) =>
		p.label || p.col.charAt(0).toUpperCase() + p.col.slice(1).replaceAll('_', ' ');
	function cellElement(cell: CellKey) {
		return root?.querySelector<HTMLElement>(
			`[data-row="${CSS.escape(cell.rowId)}"][data-column="${CSS.escape(cell.column)}"]`
		);
	}
	async function focus(cell: CellKey) {
		const available = moveCell(rows, columns, cell, 0, 0);
		if (!available) return;
		cell = available;
		cursor = cell;
		const index = rows.findIndex((row) => String(row.id) === cell.rowId);
		if (index >= 0) virtualizer?.scrollToIndex(index, { align: 'nearest' });
		await tick();
		if (alive) {
			const element = cellElement(cell);
			element?.focus();
			element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}
	}
	async function leaveGrid(cell: CellKey, backwards: boolean) {
		// The save removes the focused editor and may filter its row out. Restore
		// the cursor, then traverse from the grid boundary that survives a refresh.
		await focus(cell);
		if (!alive) return;
		const anchor = root.querySelector<HTMLElement>('[role="grid"]');
		if (!anchor) return;

		const stops = Array.from(
			root.ownerDocument.querySelectorAll<HTMLElement>(
				'a[href],button,input,select,textarea,summary,[tabindex],[contenteditable="true"],[role="grid"]'
			)
		)
			.filter(
				(element) =>
					(element === anchor || (element.tabIndex >= 0 && !anchor.contains(element))) &&
					!element.matches(':disabled') &&
					!element.closest('[inert]') &&
					element.getClientRects().length > 0 &&
					getComputedStyle(element).visibility === 'visible'
			)
			.sort(
				(a, b) =>
					(a.tabIndex > 0 ? a.tabIndex : Infinity) - (b.tabIndex > 0 ? b.tabIndex : Infinity)
			);
		const index = stops.indexOf(anchor);
		if (index >= 0) stops[index + (backwards ? -1 : 1)]?.focus();
	}
	let savingCell: Promise<Row | boolean> | null = null;
	async function commit(keepOpen = false) {
		if (savingCell) {
			await savingCell;
			if (cellState.error) return false;
		}
		const pending = controller.commit(oncommit, keepOpen);
		savingCell = pending;
		const saved = await pending;
		if (savingCell === pending) savingCell = null;
		if (!saved && cellState.phase === 'editing') {
			await tick();
			if (alive) focusEditor();
		}
		return saved;
	}
	function focusEditor() {
		root
			.querySelector<HTMLElement>(
				'[data-cell-editor] input, [data-cell-editor] select, [data-cell-editor] textarea, [data-cell-editor] [contenteditable="true"], [data-cell-editor] button'
			)
			?.focus();
	}
	async function begin(cell: CellKey) {
		if (savingCell && !(await commit())) return;
		if (busy || cellState.phase === 'saving') return;
		const property = properties.find((p) => p.col === cell.column);
		if (!property || !canEdit(property)) {
			if (edit && !(await commit())) return;
			await focus(cell);
			return;
		}
		if (edit?.cell.rowId === cell.rowId && edit.cell.column === cell.column) return;
		if (edit && !(await commit())) return;
		cursor = cell;
		await controller.begin(
			cell,
			() => onbegin(cell),
			rows.find((row) => String(row.id) === cell.rowId)
		);
		await tick();
		if (alive && edit?.cell.rowId === cell.rowId && edit.cell.column === cell.column) {
			if (isFlag(property)) {
				controller.change(flagValue(edit.baseline[property.col]) ? '0' : '1');
				await commit();
				return;
			}
			focusEditor();
			const date = root.querySelector<HTMLInputElement>(
				'[data-cell-editor] input[type="date"], [data-cell-editor] input[type="datetime-local"]'
			);
			try {
				date?.showPicker();
			} catch {
				/* The focused date input remains editable without picker support. */
			}
		}
	}
	async function open(id: string) {
		if (!busy && (await commit())) await onopen(id);
	}
	async function keyboard(event: KeyboardEvent, cell: CellKey) {
		if (event.defaultPrevented || event.isComposing || busy || cellState.phase === 'saving') return;
		const editing = !!edit;
		// Editors keep their normal arrows/Enter and may consume a key with
		// preventDefault; otherwise Escape/Tab use the same cell commit path.
		if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
			event.preventDefault();
			await open(cell.rowId);
			return;
		}
		if (editing) {
			const type = properties.find((p) => p.col === cell.column)?.type;
			if (
				event.key === 'Enter' &&
				!event.shiftKey &&
				['text', 'number', 'int', 'url', 'email', 'phone'].includes(type ?? 'text')
			) {
				event.preventDefault();
				if (await commit()) await focus(cell);
				return;
			}
			if (event.key !== 'Escape' && event.key !== 'Tab') return;
			// After rejection, keep native focus traversal so correction and discard stay reachable.
			if (event.key === 'Tab' && cellState.error) return;
			event.preventDefault();
			const next =
				event.key === 'Tab'
					? moveCell(rows, columns, cell, event.shiftKey ? -1 : 1, 0, true)
					: cell;
			if (await commit()) {
				if (next) await focus(next);
				else await leaveGrid(cell, event.shiftKey);
			}
			return;
		}
		if (event.key === 'Enter') {
			event.preventDefault();
			await begin(cell);
			return;
		}
		const direction = {
			ArrowLeft: [-1, 0],
			ArrowRight: [1, 0],
			ArrowUp: [0, -1],
			ArrowDown: [0, 1],
			Tab: [event.shiftKey ? -1 : 1, 0]
		}[event.key];
		if (!direction) return;
		const next = moveCell(rows, columns, cell, direction[0], direction[1], event.key === 'Tab');
		if (next) {
			event.preventDefault();
			await focus(next);
		}
	}
	async function discardCell() {
		const cell = edit?.cell;
		if (controller.discard() && cell) await focus(cell);
	}
	function cellPopover(node: HTMLElement) {
		const position = anchored(node, { anchor: () => edit && cellElement(edit.cell) });
		// Consume the whole outside click before the underlying control can act.
		function dismiss(event: MouseEvent) {
			if (!event.isTrusted || event.composedPath().includes(node)) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			if (event.type !== 'pointerdown') void commit();
		}
		window.addEventListener('pointerdown', dismiss, true);
		window.addEventListener('click', dismiss, true);
		window.addEventListener('contextmenu', dismiss, true);
		window.addEventListener('auxclick', dismiss, true);
		node.showPopover();
		return {
			destroy() {
				window.removeEventListener('pointerdown', dismiss, true);
				window.removeEventListener('click', dismiss, true);
				window.removeEventListener('contextmenu', dismiss, true);
				window.removeEventListener('auxclick', dismiss, true);
				position.destroy();
			}
		};
	}
</script>

<svelte:window
	onkeydown={(event) => {
		if (edit && event.target instanceof HTMLElement && event.target.closest('[data-cell-editor]'))
			void keyboard(event, edit.cell);
	}}
/>

{#snippet editor(property: Property, draft: CellDraft)}
	<div
		data-cell-editor
		popover="manual"
		use:cellPopover
		class="cell-editor"
		role="group"
		aria-label={`Edit ${label(property)}`}
	>
		<FieldEditor
			id={`cell-${property.col}`}
			{property}
			value={draft.raw}
			inline
			onchange={(raw) => {
				controller.change(raw);
				if (['select', 'ref', 'bool'].includes(property.type ?? '') || isFlag(property))
					void commit();
				else if (
					['multi_select', 'multi_ref', 'date', 'datetime', 'date_or_datetime'].includes(
						property.type ?? ''
					)
				)
					void commit(true);
			}}
			{resolveFile}
			{attachments}
			{onopenlink}
			disabled={busy ||
				cellState.phase === 'saving' ||
				cellState.phase === 'loading' ||
				!canEdit(property)}
			options={options[property.col]}
			references={referenceOptions(property)}
			onsearch={(query) => onsearch(property, query)}
		/>
		{#if cellState.error}<p role="alert">{cellState.error}</p>{/if}
		{#if cellState.error}<button type="button" onclick={discardCell}>
				Discard invalid change
			</button>{/if}
	</div>
{/snippet}
<div bind:this={root} class="record-grid">
	{#if oncopy}<div
			bind:this={rowMenu}
			popover="auto"
			role="menu"
			aria-label="Row actions"
			class="header-menu"
			use:anchored={{ anchor: () => rowAnchor }}
		>
			<button
				type="button"
				role="menuitem"
				onclick={() => {
					rowMenu?.hidePopover();
					void oncopy?.([...copyIds]);
				}}
			>
				Copy row IDs
			</button>
		</div>{/if}
	{#if columnMenu}<div
			id={`${gridId}-header-menu`}
			popover="auto"
			role="menu"
			aria-label="Column options"
			class="header-menu"
			bind:this={headerMenu}
			use:anchored={{ anchor: () => headerAnchor }}
		>
			{#if onsort}
				<button type="button" role="menuitem" onclick={() => sortBy('asc')}>
					<IconSortAscending size={16} aria-hidden="true" />Sort ascending
				</button>

				<button type="button" role="menuitem" onclick={() => sortBy('desc')}>
					<IconSortDescending size={16} aria-hidden="true" />Sort descending
				</button>
			{/if}

			{#if onwrap}
				<button
					type="button"
					role="menuitemcheckbox"
					aria-checked={wrapped.includes(headerColumn)}
					onclick={toggleWrap}
				>
					<IconTextWrap size={16} aria-hidden="true" />Wrap text
				</button>{/if}
		</div>{/if}
	<div bind:this={scrollRef} class="grid-scroll">
		<table
			role="grid"
			aria-label="Records"
			aria-rowcount={rows.length + 1}
			aria-colcount={gridItems.length + (selectionEnabled ? 1 : 0)}
			style:width={`${totalWidth}px`}
		>
			<thead>
				<tr style:grid-template-columns={layout}>
					{#if selectionEnabled}<th role="columnheader" class="selection">
							<input
								type="checkbox"
								aria-label="Select loaded rows"
								disabled={busy || !!edit || !loadedIds.length}
								checked={allSelected}
								onchange={(event) => {
									selectedIds = event.currentTarget.checked ? [...loadedIds] : [];
								}}
							/>
						</th>
					{/if}
					{#each gridItems as item, index}{@const title =
							item.kind === 'action'
								? actions.find((a) => a.id === item.id)?.label
								: item.id === properties[0]?.col && !actionLayout
									? 'Record'
									: label(properties.find((p) => p.col === item.id)!)}{@const sorted =
							item.kind === 'column' ? sortOf(item.id) : null}<th
							role="columnheader"
							class:pinned={index === 0}
							aria-sort={sorted === 'asc'
								? 'ascending'
								: sorted === 'desc'
									? 'descending'
									: undefined}
						>
							{#if columnMenu && item.kind === 'column'}<button
									type="button"
									class="column-menu"
									aria-haspopup="menu"
									aria-label={`${title} column options`}
									popovertarget={`${gridId}-header-menu`}
									onclick={(e) => {
										headerColumn = item.id;
										headerAnchor = e.currentTarget;
									}}
								>
									<span>{title}</span>{#if sorted === 'asc'}<IconArrowUp
											size={14}
											aria-hidden="true"
										/>{:else if sorted === 'desc'}<IconArrowDown
											size={14}
											aria-hidden="true"
										/>{/if}
								</button>{:else}{title}{/if}
						</th>{/each}
				</tr>
			</thead>
			<Virtualizer
				{scrollRef}
				bind:this={virtualizer}
				data={rows}
				getKey={(row) => String(row.id)}
				as="tbody"
				item="tr"
				itemSize={44}
				ssrCount={browser ? undefined : 5}
				startMargin={40}
				keepMounted={activeIndex < 0 ? [] : [activeIndex]}
				itemProps={({ index }) => ({
					role: 'row',
					oncontextmenu: (event: MouseEvent) => rowContext(event, String(rows[index]?.id)),
					'aria-rowindex': index + 2,
					'aria-selected': selectionEnabled
						? selectedIds!.includes(String(rows[index]?.id))
						: undefined,
					style: { display: 'grid', 'grid-template-columns': layout, width: '100%' }
				})}
			>
				{#snippet children(row)}
					{#if selectionEnabled}<td role="gridcell" class="selection">
							<input
								type="checkbox"
								aria-label={`Select ${(properties[0] && format(properties[0], row[properties[0].col])) || row.id}`}
								disabled={busy || !!edit || typeof row.id !== 'string'}
								checked={selectedIds?.includes(String(row.id))}
								onchange={(event) => {
									if (typeof row.id === 'string') selectRow(row.id, event.currentTarget.checked);
								}}
							/>
						</td>
					{/if}
					{#each gridItems as item, columnIndex (`${item.kind}:${item.id}`)}
						{#if item.kind === 'action'}
							{@const action = actions.find((a) => a.id === item.id)!}
							<td role="gridcell" class:pinned={columnIndex === 0}>
								<button
									type="button"
									aria-label={action.label}
									disabled={busy || runningAction || !canRunAction || cellState.phase === 'saving'}
									onclick={() => runAction(action.id, row)}
								>
									{action.label}
								</button>
							</td>
						{:else}
							{@const property = properties.find((p) => p.col === item.id)!}
							{@const cell = { rowId: String(row.id), column: property.col }}
							{@const active = edit?.cell.rowId === cell.rowId && edit.cell.column === cell.column}
							<td
								role="gridcell"
								data-row={cell.rowId}
								data-column={cell.column}
								aria-label={`${label(property)}: ${format(property, row[property.col])}`}
								aria-readonly={!canEdit(property)}
								tabindex={cursor
									? cursor.rowId === cell.rowId && cursor.column === cell.column
										? 0
										: -1
									: rows[0] === row && property.col === columns[0]
										? 0
										: -1}
								class:pinned={columnIndex === 0}
								class:wrap={wrapped.includes(property.col)}
								class:active
								class:cursor={cursor?.rowId === cell.rowId && cursor.column === cell.column}
								onclick={(event) => {
									if (
										!(event.target as HTMLElement).closest(
											'button,input,textarea,select,[contenteditable]'
										)
									)
										void begin(cell);
								}}
								onkeydown={(event) => keyboard(event, cell)}
							>
								{#if property.col === properties[0]?.col}<div class="title-cell">
										<span class="cell-value record-link">
											{format(property, row[property.col]) || cell.rowId}
										</span><button
											class="record-open"
											tabindex="-1"
											aria-label={format(property, row[property.col]) || cell.rowId}
											title="Open record"
											onclick={() => open(cell.rowId)}
										>
											<IconArrowsDiagonal size={14} aria-hidden="true" /><span aria-hidden="true">
												Open
											</span>
										</button>

										>
									</div>
								{:else if isFlag(property) && flagValue(row[property.col]) !== null}{@const on =
										flagValue(row[property.col])}<span class="cell-value cell-flag" class:on>
										{#if on}<IconSquareCheckFilled size={18} aria-hidden="true" />{:else}<IconSquare
												size={18}
												aria-hidden="true"
											/>{/if}<span class="sr-only">{on ? 'Yes' : 'No'}</span>
									</span>
								{:else if chipValues(property, row[property.col])}<span
										class="cell-value cell-chips"
									>
										{#each chipValues(property, row[property.col]) ?? [] as value, index (index)}{#if index}
												<!-- A word break between chips (the flex gap spaces them): the cell's
												     name then contains its visible text. -->{' '}
											{/if}<OptionChip {property} {value} />
										{/each}
									</span>
								{:else}
									<span class="cell-value">{format(property, row[property.col])}</span>
								{/if}
							</td>
						{/if}{/each}
				{/snippet}
			</Virtualizer>
		</table>
		{#if loading && !rows.length}<div class="placeholder" style:width={`${totalWidth}px`}>
				<Skeleton
					shape="grid"
					rows={6}
					columns={[...(selectionEnabled ? [44] : []), ...gridItems.map(itemWidth)]}
					label="Loading records"
				/>
			</div>{/if}
	</div>
	{#if edit}
		{@const property = properties.find((p) => p.col === edit?.cell.column)}
		{#if property}{@render editor(property, edit)}{:else}<div class="retained">
				<pre>{edit.raw}</pre>
				<button onclick={discardCell}>Discard</button>
			</div>{/if}
	{/if}
	{#if cellState.error && !edit}<p role="alert">{cellState.error}</p>{/if}
	{#if cellState.phase === 'loading'}<Skeleton shape="pill" label="Opening cell" />{/if}
	<div class="grid-actions">
		<button
			type="button"
			aria-label="New record at bottom"
			disabled={busy || !canCreate}
			onclick={() => onnew()}
		>
			<IconPlus size={16} />New record
		</button><button
			type="button"
			disabled={busy || !canCreate || !cursor}
			onclick={() => cursor && onduplicate(cursor.rowId)}
		>
			<IconCopy size={16} />Duplicate record
		</button>
		<button
			type="button"
			disabled={busy || !canTrash || !cursor}
			onclick={() => cursor && ontrash(cursor.rowId)}
		>
			{#if trash}
				<IconRestore size={16} />Restore record
			{:else}
				<IconTrash size={16} />Move to trash
			{/if}
		</button>
	</div>
</div>

<style>
	.cell-editor {
		position: fixed;
		inset: auto;
		margin: 0;
		width: min(360px, calc(100vw - 16px));
		padding: 8px;
		border: 1px solid var(--color-rule);
		border-radius: 8px;
		background: var(--color-paper);
		color: var(--color-ink);
		box-shadow: 0 8px 28px #0003;
		overflow: auto;
	}

	.record-grid {
		min-width: 0;
		margin-top: 12px;
	}
	.grid-scroll {
		overflow: auto;
		max-height: min(60vh, 640px);
		min-height: 84px;
		border-top: 1px solid var(--color-rule);
		overflow-anchor: none;
	}
	table {
		border-collapse: separate;
		border-spacing: 0;
		text-align: left;
	}
	thead {
		position: sticky;
		top: 0;
		z-index: 3;
		display: block;
		background: var(--color-bone);
	}
	thead tr {
		display: grid;
		height: 40px;
	}
	:global(.record-grid tbody) {
		display: block;
	}
	th,
	td {
		min-width: 0;
		padding: 7px 9px;
		border-bottom: 1px solid var(--color-rule);
		border-right: 1px solid var(--color-rule);
	}
	th {
		font-size: 12px;
		color: var(--color-muted);
		font-weight: 600;
	}
	td {
		min-height: 36px;
		font-size: 14px;
		background: var(--color-paper);
	}
	.pinned {
		position: sticky;
		left: 0;
		z-index: 1;
		background: var(--color-paper);
	}
	th.pinned {
		background: var(--color-bone);
	}
	th:has(.column-menu) {
		padding: 0;
	}
	.column-menu {
		display: flex;
		align-items: center;
		gap: 4px;
		width: 100%;
		height: 100%;
		padding: 10px 12px;
		border: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.column-menu span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.column-menu:hover {
		background: color-mix(in srgb, var(--color-ink) 6%, transparent);
	}
	.column-menu :global(svg) {
		flex: none;
		color: var(--color-accent);
	}
	.header-menu {
		position: fixed;
		inset: auto;
		margin: 0;
		min-width: 11rem;
		padding: 4px;
		border: 1px solid var(--color-rule);
		border-radius: 8px;
		background: var(--color-paper);
		color: var(--color-ink);
		box-shadow:
			0 12px 32px -12px rgb(21 24 28 / 0.28),
			0 2px 6px rgb(21 24 28 / 0.08);
	}
	.header-menu button {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		min-height: 36px;
		padding: 0 8px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
	}
	.header-menu button:hover,
	.header-menu button:focus-visible {
		background: var(--color-bone);
	}
	.header-menu :global(svg) {
		color: var(--color-muted);
	}
	.header-menu [aria-checked='true'] {
		color: var(--color-accent);
	}
	.header-menu [aria-checked='true'] :global(svg) {
		color: var(--color-accent);
	}
	.cursor {
		box-shadow: inset 0 0 0 2px var(--color-accent);
	}
	.active {
		padding: 8px;
		min-width: 0;
		z-index: 2;
	}
	.cell-value,
	.record-link {
		display: block;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		max-width: 100%;
	}
	.cell-chips {
		display: flex;
		gap: 4px;
	}
	/* Wrap text: the whole value shows and the row grows to the tallest cell. */
	.wrap .cell-value,
	.wrap .record-link {
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.wrap .cell-chips {
		flex-wrap: wrap;
	}
	.cell-flag {
		display: flex;
		align-items: center;
		color: var(--color-muted);
	}
	.cell-flag.on {
		color: var(--color-accent);
	}
	/* Leading chips stay readable; the rest clip at the cell edge (one long chip still truncates). */
	.cell-chips :global(.option-chip) {
		flex: none;
	}
	.title-cell {
		display: flex;
		align-items: flex-start;
		gap: 6px;
	}
	.title-cell .cell-value {
		flex: 1;
		min-width: 0;
	}
	.record-open {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex: none;
		color: var(--color-muted);
		background: transparent;
		border: 0;
		padding: 1px 4px;
		text-align: left;
		font: inherit;
		font-size: 11px;
		cursor: pointer;
	}
	@media (hover: hover) {
		.record-open,
		.selection input {
			opacity: 0;
		}
		:global(.record-grid tr:hover) .record-open,
		:global(.record-grid tr:focus-within) .record-open,
		tr:hover .selection input,
		tr:focus-within .selection input,
		.selection input:checked,
		.selection input:indeterminate {
			opacity: 1;
		}
	}
	.cell-editor {
		display: grid;
		gap: 6px;
	}
	.grid-actions {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		align-items: center;
	}
	.grid-actions {
		padding-top: 10px;
	}
	button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		border: 1px solid var(--color-rule);
		border-radius: var(--radius-field);
		color: var(--color-ink);
		background: var(--color-paper);
		font: inherit;
		font-size: 13px;
		padding: 6px 8px;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	p {
		font-size: 12px;
		color: var(--color-muted);
	}
	[role='alert'] {
		color: var(--color-violation);
		white-space: normal;
	}
	.retained {
		border: 1px solid var(--color-rule);
		padding: 12px;
		max-width: 560px;
	}
	pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	@media (max-width: 540px) {
		.pinned {
			position: static;
		}
		.grid-scroll {
			max-height: 55vh;
		}
	}
</style>

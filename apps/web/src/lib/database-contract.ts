import type { CoreArgs, CoreResult, Property, Row } from 'iris-core/client';
import type { RejectionSnapshot } from './rejection-inbox';
import type { ReadOnlyCacheStatus, ReadOnlySource } from './read-only-cache';

// Host lifecycle and credentials are local to the browser. Shared operations
// refer to the generated contract, including their argument/result pairing.
export interface WorkspaceSnapshot {
	catalog: CoreResult<'catalog'>;
	status: CoreResult<'status'>;
	lastSync: CoreResult<'status'>['lastSuccessfulSync'];
	skipped: string[];
	rejected: RejectionSnapshot;
	undo: CoreResult<'undoStatus'>['action'];
}
export interface DatabaseOperations {
	saveCatalogProperty: {
		args: CoreArgs<'saveCatalogProperty'>;
		result: CoreResult<'saveCatalogProperty'>;
	};
	saveCatalogRule: { args: CoreArgs<'saveCatalogRule'>; result: CoreResult<'saveCatalogRule'> };
	listSidebarPins: { args: CoreArgs<'listSidebarPins'>; result: CoreResult<'listSidebarPins'> };
	pinTable: { args: CoreArgs<'pinTable'>; result: CoreResult<'pinTable'> };
	unpinTable: { args: CoreArgs<'unpinTable'>; result: CoreResult<'unpinTable'> };
	moveTablePin: { args: CoreArgs<'moveTablePin'>; result: CoreResult<'moveTablePin'> };

	runRowAction: { args: CoreArgs<'runRowAction'>; result: CoreResult<'runRowAction'> };
	enrollmentEndpoint: { args: { endpoint: string }; result: string };
	enrollmentApproval: {
		args: CoreArgs<'enrollmentApproval'>;
		result: CoreResult<'enrollmentApproval'>;
	};
	validateDeviceSession: {
		args: CoreArgs<'validateDeviceSession'>;
		result: CoreResult<'validateDeviceSession'>;
	};
	enrollmentPollResult: {
		args: CoreArgs<'enrollmentPollResult'>;
		result: CoreResult<'enrollmentPollResult'>;
	};
	sessionRevocationResult: {
		args: CoreArgs<'sessionRevocationResult'>;
		result: CoreResult<'sessionRevocationResult'>;
	};
	// existing: reopen only a database this browser still stores, never create one.
	open: {
		args: { demo?: boolean; existing?: boolean };
		result: WorkspaceSnapshot & { hubEndpoint: string | null };
	};
	openReadOnlyCache: {
		args: { workspace: string; existing?: boolean };
		result: ReadOnlyCacheStatus | null;
	};
	refreshReadOnlyCache: { args: ReadOnlySource; result: ReadOnlyCacheStatus };
	readCachedRows: {
		args: { table: string; limit: number; after?: string };
		result: { rows: CoreResult<'rows'>[number]['record'][]; next: string | null };
	};
	readCachedView: {
		args: { view: CoreArgs<'rows'>; properties: Property[] };
		result: CoreResult<'rows'>[number]['record'][];
	};
	forgetReadOnlyCache: { args: Record<string, never>; result: null };
	close: { args: Record<string, never>; result: null };
	/** The table on screen: sync rounds pull it before the others. */
	focus: { args: { table: string }; result: null };
	snapshot: { args: Record<string, never>; result: WorkspaceSnapshot };
	rejections: { args: CoreArgs<'rejections'>; result: CoreResult<'rejections'> };
	recordSyncIssues: {
		args: { table: string; id: string };
		result: { col: string; message: string }[];
	};
	rows: {
		args: { view: CoreArgs<'rows'>; maximum?: number };
		result: CoreResult<'rows'>[number]['record'][];
	};
	groupedRows: { args: CoreArgs<'groupedRows'>; result: CoreResult<'groupedRows'> };
	/** Whether only the hub can compute every row of this SQL view, and whether its rows are kept here. */
	hubView: { args: { table: string }; result: { needed: boolean; stored: boolean } };
	storeHubView: { args: { table: string; rows: Row[] }; result: { changed: boolean } };
	/** What the hub last added up for a chart, or null when its settings were different. */
	hubTotals: { args: { view: string; key: string }; result: Row[] | null };
	storeHubTotals: {
		args: { view: string; key: string; rows: Row[] };
		result: { changed: boolean };
	};
	referenceSources: { args: CoreArgs<'referenceSources'>; result: CoreResult<'referenceSources'> };
	referencedBy: { args: CoreArgs<'referencedBy'>; result: CoreResult<'referencedBy'> };
	resolveSourceLink: {
		args: CoreArgs<'resolveSourceLink'>;
		result: CoreResult<'resolveSourceLink'>;
	};
	search: { args: CoreArgs<'search'>; result: CoreResult<'search'> };
	searchTables: { args: CoreArgs<'searchTables'>; result: CoreResult<'searchTables'> };
	setSearchTable: { args: CoreArgs<'setSearchTable'>; result: CoreResult<'setSearchTable'> };
	mentionedBy: { args: CoreArgs<'mentionedBy'>; result: CoreResult<'mentionedBy'> };
	mentionLabels: { args: CoreArgs<'mentionLabels'>; result: CoreResult<'mentionLabels'> };
	viewEmbed: { args: CoreArgs<'viewEmbed'>; result: CoreResult<'viewEmbed'> };
	remoteRows: {
		args: CoreArgs<'remoteRows'> & { token: string };
		result: CoreResult<'remoteRows'>;
	};
	remoteRow: { args: CoreArgs<'remoteRow'> & { token: string }; result: CoreResult<'remoteRow'> };
	fetchWindowRows: {
		args: CoreArgs<'fetchWindowRows'> & { token: string };
		result: CoreResult<'fetchWindowRows'>;
	};
	fetchWindowRow: {
		args: CoreArgs<'fetchWindowRow'> & { token: string };
		result: CoreResult<'fetchWindowRow'>;
	};
	pinWindowRow: { args: CoreArgs<'pinWindowRow'>; result: CoreResult<'pinWindowRow'> };
	resolveDerived: {
		args: CoreArgs<'resolveDerived'> & { token: string };
		result: CoreResult<'resolveDerived'>;
	};
	resolveViewDefinition: {
		args: CoreArgs<'resolveViewDefinition'>;
		result: CoreResult<'resolveViewDefinition'>;
	};
	listViews: { args: CoreArgs<'listViews'>; result: CoreResult<'listViews'> };
	getRelatedViewDefault: {
		args: CoreArgs<'getRelatedViewDefault'>;
		result: CoreResult<'getRelatedViewDefault'>;
	};
	setRelatedViewDefault: {
		args: CoreArgs<'setRelatedViewDefault'>;
		result: CoreResult<'setRelatedViewDefault'>;
	};
	getViewDefault: { args: CoreArgs<'getViewDefault'>; result: CoreResult<'getViewDefault'> };
	ensureDefaultView: {
		args: CoreArgs<'ensureDefaultView'>;
		result: CoreResult<'ensureDefaultView'>;
	};
	setViewDefault: { args: CoreArgs<'setViewDefault'>; result: CoreResult<'setViewDefault'> };
	saveView: { args: CoreArgs<'saveView'>; result: CoreResult<'saveView'> };
	deleteView: { args: CoreArgs<'deleteView'>; result: CoreResult<'deleteView'> };
	options: { args: CoreArgs<'options'>; result: CoreResult<'options'> };
	write: { args: CoreArgs<'write'>; result: CoreResult<'write'> };
	undo: { args: CoreArgs<'undo'>; result: CoreResult<'undo'> };
	undoStatus: { args: CoreArgs<'undoStatus'>; result: CoreResult<'undoStatus'> };
	status: { args: Record<string, never>; result: CoreResult<'status'> };
	writeability: { args: CoreArgs<'writeability'>; result: CoreResult<'writeability'> };
	sync: { args: CoreArgs<'sync'> & { token: string }; result: CoreResult<'sync'> };
	/** A byte-exact copy of the workspace's OPFS SQLite file. */
	replicaFile: { args: Record<string, never>; result: File };
	exportReplica: {
		args: Record<string, never>;
		result: { file: File; summary: CoreResult<'exportReplica'> };
	};
	/** Copies a chosen or downloaded backup into OPFS; returns its reference. */
	stageBackup: { args: { blob: Blob; name: string }; result: string };
	previewRestore: { args: CoreArgs<'previewRestore'>; result: CoreResult<'previewRestore'> };
	restoreReplica: {
		args: Omit<CoreArgs<'restoreReplica'>, 'recovery'>;
		result: CoreResult<'restoreReplica'> & { recoveryFile: string };
	};
	recoveryBackups: {
		args: Record<string, never>;
		result: { file: string; bytes: number; modified: number }[];
	};
	backupFile: { args: { file: string }; result: File };
	hubBackups: {
		args: CoreArgs<'hubBackups'> & { token: string };
		result: CoreResult<'hubBackups'>;
	};
	createHubBackup: {
		args: CoreArgs<'createHubBackup'> & { token: string };
		result: CoreResult<'createHubBackup'>;
	};
}
export type DatabaseMethod = keyof DatabaseOperations;
export type DatabaseArgs<M extends DatabaseMethod> = DatabaseOperations[M]['args'];
export type DatabaseResult<M extends DatabaseMethod> = DatabaseOperations[M]['result'];
export type DatabaseRequest = {
	[M in DatabaseMethod]: { method: M; args: DatabaseArgs<M> };
}[DatabaseMethod];

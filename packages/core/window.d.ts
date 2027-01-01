import type { Hub, SqlDriver } from './driver.ts';
import type { WindowRowsArgs, WindowRowsPage, WindowedTable } from './contract.generated.ts';
/** Rows fetched from the hub stay this many per table, newest fetch first, outside the window budget. */
export declare const WINDOW_CACHE_ROWS = 500;
export declare function initWindow(db: SqlDriver): Promise<void>;
export declare function windowedTableNames(db: SqlDriver): Promise<string[]>;
/** Keeps a row of a windowed table when the window rolls; a no-op for other tables. */
export declare function pinWindowRow(db: SqlDriver, args: {
    table: string;
    id: string;
}, kind?: 'pinned' | 'cache'): Promise<Record<string, never>>;
/** Drops rows outside the newest `budget` by created_at, except pinned, cached, pending and rejected rows. */
export declare function evictWindow(db: SqlDriver, table: string, budget: number): Promise<number>;
/** The created_at a pulled row needs to enter the window: '' while the window has room. */
export declare function windowFloor(db: SqlDriver, table: string, budget: number): Promise<string>;
/** Counting a window reads a whole index, so only the table named in `counted` is counted. */
export declare function windowedTables(db: SqlDriver, counted?: string): Promise<WindowedTable[]>;
export declare function fetchWindowRows(db: SqlDriver, hub: Hub, args: Omit<WindowRowsArgs, 'endpoint'>): Promise<WindowRowsPage>;
export declare function fetchWindowRow(db: SqlDriver, hub: Hub, args: {
    table: string;
    id: string;
}): Promise<{
    found: boolean;
}>;

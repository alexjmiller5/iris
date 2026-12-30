import type { SqlDriver } from './driver.ts';
export declare const COLUMNS_TABLES = "SELECT name, sql FROM sqlite_master WHERE type IN ('table','trigger') AND name IN ('catalog_properties','catalog_columns','catalog_rules','catalog_rules_updated_at','_schema_log')";
/** The statements that adopt the name, from the rows of COLUMNS_TABLES; empty when there is nothing to do.
 * `ddl` alone belongs in a schema log. `stamp` marks every row as a new arrival (the hub), so replicas pull them.
 * A copy, not ALTER TABLE RENAME: that re-parses every view, and SQLite refuses it on deeply nested ones. */
export declare function adoptColumnsTable(tables: Record<string, unknown>[], stamp: boolean): {
    sql: string[];
    ddl: string[];
};
/** A logged statement as this database must run it: under the current name once adopted. */
export declare function currentDDL(ddl: string, adopted: boolean): string;
/** Adopts the name in a replica, keeping its unsent edits. A savepoint also works inside a write. */
export declare function adoptReplica(db: SqlDriver): Promise<void>;

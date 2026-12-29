import type { GroupedRows, GroupedRowsArgs, TableGrouping } from './contract.generated.ts';
import type { SqlDriver } from './driver.ts';
import { type Property } from './validate.ts';
/** Check one SQL expression and name the columns it reads. */
export declare function groupingExpression(sql: unknown, columns: ReadonlySet<string>): string[];
export interface CompiledLevel {
    key: string;
    options?: string[];
    order: {
        total?: number;
        direction: 'asc' | 'desc';
    };
}
export interface CompiledGrouping {
    levels: CompiledLevel[];
    totals: {
        column: string;
        sql: string;
        list: boolean;
    }[];
    columns: string[];
}
/** Validate a grouping against the table's properties and turn it into SQL expressions. */
export declare function compileGrouping(grouping: TableGrouping, properties: Property[], table: string, timeZone?: string, dayStart?: number): CompiledGrouping;
/** One level of a grouped view: the groups under `path`, or its rows once the path names every
 * level. Counts and totals cover every local row of the view, not only the page returned. */
export declare function readGroupedRows(db: SqlDriver, args: GroupedRowsArgs): Promise<GroupedRows>;

import { type Property, type Row } from "./validate.ts";
import type { CompiledGrouping } from './grouping.ts';
import type { View, CalendarContext, ReadPlanKind, ReadPlanParameter } from './contract.generated.ts';
export type { Filter, FilterGroup, View } from './contract.generated.ts';
/** Compile a catalog-scoped view. Equality is null-safe; contains is literal
 * (ASCII case-insensitive text, exact JSON array membership). Empty includes
 * NULL, empty strings and, for multi-value properties, empty JSON arrays.
 * Nonempty search requires the prepared local FTS index. Prefer readRows(),
 * which drains its queue and queries in the same transaction. A page holds at
 * most 200 rows; a local caller that needs a whole view at once, such as a
 * chart, passes a larger maximum.
 */
export declare function compileView(view: View, properties: Property[], maximum?: number): {
    sql: string;
    params: (string | number | null)[];
};
type IncomingReference = {
    table: string;
    rowId: string;
    column: string;
    type: 'ref' | 'multi_ref';
};
/** The same view compiler with a catalog-checked incoming relation predicate. */
export declare function compileReferenceView(view: View, properties: Property[], reference: IncomingReference): {
    sql: string;
    params: import("./contract.generated.ts").SQLScalar[];
};
/** The groups directly under a path of group keys, or the path's rows when it names every level. */
export declare function compileGroups(view: View, properties: Property[], grouping: CompiledGrouping, path: (string | number | null)[]): {
    sql: string;
    params: import("./contract.generated.ts").SQLScalar[];
};
/** Same compiler, tagged at binding sites. The caller supplies explicit title/id
 * projection and validates the saved definition before count drops its ordering. */
export declare function compileReadQuery(view: View, properties: Property[], kind: ReadPlanKind): {
    sql: string;
    parameters: ReadPlanParameter[];
};
/** Saved definitions validate without a host clock; executing a relative query requires one. */
export declare function validateView(view: View, properties: Property[]): void;
export declare function validateCalendarContext(value: CalendarContext | undefined): CalendarContext | undefined;
/** Use only the configured scalar label, then id; never infer a schema. */
export declare function displayName(row: Row, displayColumn?: string | null): string;

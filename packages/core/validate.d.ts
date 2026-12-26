// Generated from soma-core/src/validate.ts. SHA-256: d87c07234e525ce1d524b4051dd1f830352128a9de85546ad24a6ebbf4af487f
import type { Row, Property, Violation } from './contract.generated.ts';
export type { Row, OptionDef, Property, Violation } from './contract.generated.ts';
export type ValidateOptions = {
    /** Derived columns the hub is filling in this write (derivation runs only). */
    inDerive?: Set<string>;
    /** Does `table` have a live row with this id? null = do not check refs. */
    refOk?: ((table: string, id: unknown) => boolean) | null;
    /** Values an `options_sql` property allows beyond its static options. */
    extraOptions?: ((p: Property) => string[]) | null;
    /** Columns a partial write carries; null = every column. */
    touched?: Set<string> | null;
};
/** An `updated_at` the sync protocol accepts: exact UTC millisecond ISO-8601. */
export declare function validEditTimestamp(value: unknown): boolean;
/** A floating local time, `YYYY-MM-DDTHH:MM`: that wall-clock time wherever
 * the reader is. No seconds, no zone; the date must exist. */
export declare function validLocalTime(value: unknown): boolean;
export declare const empty: (v: unknown) => boolean;
export declare function asList(v: unknown): unknown[] | null;
export declare function same(a: unknown, b: unknown): boolean;
/** The values a select / multi_select property allows. */
export declare function allowed(p: Property, extraOptions?: ((p: Property) => string[]) | null): string[];
/** The refusal every writer gives for a row write to a deleted table
 * (`catalog_tables.deprecated`): its rows and schema are kept until restored. */
export declare const tableDeleted: (table: string) => {
    col: string;
    rule: string;
    message: string;
};
export declare function validateRow(props: Property[], before: Row | null, after: Row, { inDerive, refOk, extraOptions, touched }?: ValidateOptions): Violation[];
export declare function ident(name: string): string;
export declare function qident(name: string): string;

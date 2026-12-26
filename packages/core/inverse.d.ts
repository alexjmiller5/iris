import { type Property, type Row } from './validate.ts';
/** A cataloged reference column that names a mirror column. */
export declare const paired: (p: Property) => boolean;
/** q is p's mirror only when it points straight back. */
export declare const partners: (p: Property, q: Property | null | undefined) => q is Property;
/** Does this side hold one target at most? */
export declare const single: (p: Property) => boolean;
export declare function linkIds(p: Property, value: unknown): string[];
/** Only live rows contribute list entries. Scalar pointers survive target deletion. */
export declare function mirroredIds(p: Property, q: Property, row: Row | null): string[];
/** Stored form shared by every writer: a scalar, or compact JSON. */
export declare function cellValue(p: Property, ids: string[]): string | null;
export type LinkStore = {
    /** The ids a row's cell holds; null when the row does not exist (never mirrored). */
    get(p: Property, id: string): Promise<string[] | null>;
    /** An engine write: no history, no new claim by the writer. */
    set(p: Property, id: string, ids: string[]): Promise<void>;
};
/** Carry one cell's change (row x of p, before -> after) onto the rows it names.
 * A list appends; a single holder is replaced and its previous holder lets go.
 * Returns a message when a counterpart list is full, else null. */
export declare function mirrorChange(store: LinkStore, p: Property, q: Property, x: string, before: string[], after: string[], restoring?: boolean): Promise<string | null>;

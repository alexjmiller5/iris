import type { SqlDriver } from './driver.ts';
import type { Row } from './validate.ts';
export declare const COVERAGE_VERSION = 1;
export declare function initCoverage(db: SqlDriver): Promise<void>;
export declare function coverageSchema(db: SqlDriver): Promise<{
    tables: string[];
    signature: string;
}>;
export declare function validCoverage(proof: Row | undefined, endpoint: string, signature: string, pull: unknown): boolean;
/** Whether a table's pull may continue from its cursor. Unlike validCoverage,
 * only the table's own definition must match: a schema change elsewhere keeps
 * the cursor; replay deletes the proof of every table it touches. */
export declare function incrementalProof(proof: Row | undefined, endpoint: string, signature: string, pull: unknown): boolean;
/** Carries a table's certificate across a replayed column change. Only a certificate for
 * exactly the old definition moves; the schema log in the signature still marks it stale
 * for validation until this round walks the table. */
export declare function redefineCoverage(db: SqlDriver, table: string, before: string, after: string): Promise<void>;
/** Tables that may lack rows the hub holds: recent-row windows and tables pulled on demand. */
export declare function partialTableNames(db: SqlDriver): Promise<string[]>;
/** Tables a bound replica has not finished downloading, and did not exclude. */
export declare function awaitedTableNames(db: SqlDriver): Promise<string[]>;
/** Read-only, transaction-scoped check. Missing metadata never grants trust. */
export declare function coverageProblem(db: SqlDriver, required?: readonly string[]): Promise<string | null>;

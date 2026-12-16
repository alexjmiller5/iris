import type { SqlDriver } from './driver.ts';
import { type Row } from './validate.ts';
export declare function syncDateEvents(db: SqlDriver, post: (route: string, body: Row) => Promise<any>, tables: string[], mark: string, newest: string, count: unknown): Promise<void>;

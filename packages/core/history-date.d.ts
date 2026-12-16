import { type Property } from './validate.ts';
export declare function historySource(table: string, props: Map<string, Property>, used: Set<string> | undefined, bind: (value: string) => string): string;

import { expect, test } from 'vitest';
import { namedSources } from './view-sources';

test('a view lists what it names itself, once, and not what the views below it read', () => {
	const sql = `CREATE VIEW burndown AS -- not feeds
		WITH "Movies" AS (SELECT * FROM main."Movies") /* nor
		shows */ SELECT id, 'it''s books' AS medium FROM changes JOIN "Movies" USING (id)`;
	const reads = ['burndown', 'changes', 'Movies', 'Movies', 'books', 'feeds', 'shows', 'history'];
	expect(namedSources({ name: 'burndown', sql }, reads)).toEqual(['Movies', 'changes']);
});

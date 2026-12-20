import { expect, it } from 'vitest';
import { hubQuery, windowLabel } from './window-merge';

it('keeps supported filters and sorts, widens the rest, and defaults to newest first', () => {
	expect(hubQuery({})).toEqual({ order: [{ column: 'created_at', direction: 'desc' }] });
	expect(
		hubQuery({
			filters: [
				{ column: 'name', op: 'contains', value: 'abc' },
				{ column: 'n', op: 'gt', value: 3 },
				{ column: 'due', op: 'lte', value: 'x', relative: { unit: 'day' } },
				{ column: 'x', op: 'ne', value: 1 },
				{ column: 'y', op: 'empty' },
				{ column: 'z', op: 'not_empty' }
			],
			sort: [
				{ column: 'status', direction: 'asc', mode: 'option' },
				{ column: 'name', direction: 'asc' }
			]
		})
	).toEqual({
		filter: {
			and: [
				{ column: 'name', op: 'contains', value: 'abc' },
				{ column: 'n', op: 'gte', value: 3 },
				{ column: 'z', op: 'is_null', value: false }
			]
		},
		order: [{ column: 'name', direction: 'asc' }]
	});
});

it('labels the window with the hub total when known', () => {
	expect(windowLabel({ local: 5000, total: 1042311 })).toBe('5,000 local of 1,042,311');
	expect(windowLabel({ local: 12, total: null })).toBe('12 local');
});

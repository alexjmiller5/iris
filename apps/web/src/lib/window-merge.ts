/** A local view query turned into a hub query that returns a superset of its rows:
 * unsupported filters are dropped (never narrowed), so the local query still decides. */
type ViewFilter = { column: string; op: string; value?: unknown; relative?: unknown };
type ViewSort = { column: string; direction: 'asc' | 'desc'; mode?: unknown };
type HubFilter = { column: string; op: string; value: unknown };

const scalar = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
export function hubQuery(query: { filters?: ViewFilter[]; sort?: ViewSort[] }) {
	const filters: HubFilter[] = [];
	for (const f of query.filters ?? []) {
		if (f.relative !== undefined) continue;
		const op = { eq: 'eq', contains: 'contains', gte: 'gte', gt: 'gte', lte: 'lte', lt: 'lte' }[
			f.op
		];
		if (op && scalar(f.value) && f.value !== null)
			filters.push({ column: f.column, op, value: f.value });
		else if (f.op === 'not_empty') filters.push({ column: f.column, op: 'is_null', value: false });
	}
	const sorts = (query.sort ?? [])
		.filter((s) => s.mode === undefined && s.column !== 'id')
		.slice(0, 2);
	return {
		...(filters.length
			? { filter: filters.length === 1 ? filters[0] : { and: filters.slice(0, 64) } }
			: {}),
		order: (sorts.length ? sorts : [{ column: 'created_at', direction: 'desc' as const }]).map(
			({ column, direction }) => ({ column, direction })
		)
	};
}

/** "5,000 local of 1,042,311" */
export function windowLabel(window: { local: number; total: number | null }) {
	const n = (v: number) => v.toLocaleString('en-US');
	return window.total === null
		? n(window.local) + ' local'
		: n(window.local) + ' local of ' + n(window.total);
}

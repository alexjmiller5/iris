const emptyRules = { empty: 'Is empty', present: 'Is not empty' };
const comparisons = { gt: 'Greater than', gte: 'At least', lt: 'Less than', lte: 'At most' };
const dateComparisons = { gt: 'After', gte: 'On or after', lt: 'Before', lte: 'On or before' };
const matchOperators = { eq: 'Is', ne: 'Is not' };
const condition = (field, op, value = '') => ({ field, op, value });
const group = (join = 'and', rules = []) => ({ join, rules });

function queryField(id) {
	const col = columns.find((item) => item.id === id);
	if (!col || col.secondary || col.type === 'button' || col.type === 'derived') return null;
	const type = col.type || 'text';
	if (['document', 'attachment', 'json'].includes(type)) return null;
	if (type === 'checkbox' || type === 'bool')
		return {
			col,
			kind: 'boolean',
			ops: matchOperators,
			options: { true: 'Checked', false: 'Unchecked' }
		};
	const choices = Object.fromEntries((options[id] ?? []).map(([value]) => [value, value]));
	if (['multi_select', 'multi_ref'].includes(type) && options[id]?.length) {
		return {
			col,
			kind: 'list',
			ops: { contains: 'Contains', lacks: 'Does not contain', ...emptyRules },
			options: choices
		};
	}
	if (options[id]?.length) {
		return {
			col,
			kind: 'choice',
			ops: { ...matchOperators, ...emptyRules },
			options: choices,
			order: Object.keys(choices)
		};
	}
	if (type === 'number' || type === 'int')
		return { col, kind: 'number', ops: { ...matchOperators, ...comparisons, ...emptyRules } };
	if (['date', 'datetime', 'date_or_datetime'].includes(type)) {
		return { col, kind: 'date', ops: { ...matchOperators, ...dateComparisons, ...emptyRules } };
	}
	return {
		col,
		kind: 'text',
		ops: {
			...matchOperators,
			contains: 'Contains',
			lacks: 'Does not contain',
			starts: 'Starts with',
			...emptyRules
		}
	};
}
function getViewQuery(view) {
	if (view?.queryDefinition) return view.queryDefinition;
	return { filter: group(), sorts: [] };
}
function validCondition(node, spec) {
	if (!spec || !Object.hasOwn(spec.ops, node.op)) return false;
	if (Object.hasOwn(emptyRules, node.op)) return true;
	const value = String(node.value ?? '').trim();
	if (!value) return false;
	if (spec.options) return Object.hasOwn(spec.options, value);
	if (spec.kind === 'number') return Number.isFinite(Number(value));
	if (spec.kind === 'date')
		return (
			/^\d{4}-\d{2}-\d{2}$/.test(value) &&
			Number.isFinite(+localDate(value)) &&
			dateKey(localDate(value)) === value
		);
	return true;
}
const foldASCII = (value) => String(value).replace(/[A-Z]/g, (char) => char.toLowerCase());
const isEmpty = (value) => value == null || value === '' || (Array.isArray(value) && !value.length);
const quoteSQL = (value) => '"' + value.replace(/"/g, '""') + '"';
const sqlCompare = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

function propertyValue(row, spec, forSort = false) {
	const value = row[spec.col.id];
	if (spec.kind === 'list') return propertyList(value);
	if (spec.kind === 'boolean') return Boolean(value);
	if (spec.kind === 'date' && typeof value === 'string')
		return forSort ? value : value.slice(0, 10);
	return value;
}
function listSQL(col) {
	return (
		'CASE WHEN ' +
		col +
		' IS NULL OR ' +
		col +
		" = '' THEN '[]' WHEN json_valid(" +
		col +
		') THEN CASE WHEN json_type(' +
		col +
		") = 'array' THEN " +
		col +
		' ELSE json_array(' +
		col +
		') END ELSE json_array(' +
		col +
		') END'
	);
}
function columnSQL(spec, forSort = false) {
	const col = quoteSQL(spec.col.id);
	if (spec.kind === 'list' || spec.kind === 'files') return '(' + listSQL(col) + ')';
	if (spec.kind === 'boolean') return 'COALESCE(' + col + ', 0)';
	if (spec.kind === 'date' && spec.structured) {
		const date = 'json_extract(' + col + ", '$.due')";
		return forSort
			? date + " || COALESCE('T' || json_extract(" + col + ", '$.dueTime'), '')"
			: date;
	}
	return col;
}
function compileCondition(node) {
	const spec = queryField(node.field);
	if (!validCondition(node, spec)) return null;
	const col = columnSQL(spec),
		op = node.op;
	const list = spec.kind === 'list' || spec.kind === 'files';
	const empty = list
		? 'json_array_length(' + col + ') = 0'
		: '(' + col + ' IS NULL OR ' + col + " = '')";
	if (op === 'empty' || op === 'present')
		return {
			sql: op === 'present' ? 'NOT (' + empty + ')' : empty,
			params: [],
			matches: (row) => isEmpty(propertyValue(row, spec)) === (op === 'empty')
		};
	const input = String(node.value).trim();
	if (spec.kind === 'list')
		return {
			sql:
				(op === 'lacks' ? 'NOT ' : '') +
				'EXISTS (SELECT 1 FROM json_each(' +
				col +
				') WHERE value = ?)',
			params: [input],
			matches: (row) => propertyValue(row, spec).includes(input) === (op !== 'lacks')
		};
	if (op === 'contains' || op === 'starts' || op === 'lacks') {
		const position = 'instr(lower(' + col + '), lower(?))';
		return {
			sql:
				'(NOT ' +
				empty +
				' AND ' +
				position +
				(op === 'starts' ? ' = 1' : op === 'lacks' ? ' = 0' : ' > 0') +
				')',
			params: [input],
			matches: (row) => {
				const value = propertyValue(row, spec);
				if (isEmpty(value)) return false;
				const found = foldASCII(value).indexOf(foldASCII(input));
				return op === 'starts' ? found === 0 : op === 'lacks' ? found < 0 : found >= 0;
			}
		};
	}
	const param =
		spec.kind === 'number'
			? Number(input)
			: spec.kind === 'boolean'
				? input === 'true'
					? 1
					: 0
				: input;
	const nocase = spec.kind === 'text' ? ' COLLATE NOCASE' : '';
	return {
		sql: '(NOT ' + empty + ' AND ' + col + nocase + ' ' + sqlCompare[op] + ' ?)',
		params: [param],
		matches: (row) => {
			const value = propertyValue(row, spec);
			if (isEmpty(value)) return false;
			const left =
				spec.kind === 'text' ? foldASCII(value) : spec.kind === 'boolean' ? Number(value) : value;
			const right = spec.kind === 'text' ? foldASCII(param) : param;
			if (op === 'eq') return left === right;
			if (op === 'ne') return left !== right;
			if (op === 'gt') return left > right;
			if (op === 'gte') return left >= right;
			if (op === 'lt') return left < right;
			return left <= right;
		}
	};
}
function compileFilter(node) {
	if (!Array.isArray(node.rules)) return compileCondition(node);
	const children = node.rules.map(compileFilter).filter(Boolean);
	if (!children.length) return null;
	const any = node.join === 'or';
	return {
		sql:
			children.length === 1
				? children[0].sql
				: '(' + children.map((child) => child.sql).join(any ? ' OR ' : ' AND ') + ')',
		params: children.flatMap((child) => child.params),
		matches: (row) =>
			any
				? children.some((child) => child.matches(row))
				: children.every((child) => child.matches(row))
	};
}
function compareText(left, right) {
	const a = foldASCII(left),
		b = foldASCII(right);
	return a < b ? -1 : a > b ? 1 : 0;
}
function compileSort(sort) {
	const spec = queryField(sort.field);
	if (!spec || ['files', 'list'].includes(spec.kind)) return null;
	const direction = sort.direction === 'desc' ? 'DESC' : 'ASC';
	const nulls = sort.nulls === 'first' ? 'FIRST' : 'LAST';
	const col = columnSQL(spec, true);
	let expr =
		spec.kind === 'date' && spec.structured
			? 'NULLIF((' + col + "), '')"
			: 'NULLIF(' + col + ", '')";
	if (spec.kind === 'text')
		expr = (spec.col.id === 'name' ? quoteSQL(spec.col.id) : expr) + ' COLLATE NOCASE';
	const ranks = spec.order ? new Map(spec.order.map((name, index) => [name, index])) : null;
	const params = [];
	if (ranks) {
		expr =
			'CASE ' +
			col +
			' ' +
			spec.order
				.map((name, index) => {
					params.push(name);
					return 'WHEN ? THEN ' + index;
				})
				.join(' ') +
			' ELSE NULL END';
	}
	return {
		sql: expr + ' ' + direction + ' NULLS ' + nulls,
		params,
		compare(a, b) {
			const av = propertyValue(a, spec, true),
				bv = propertyValue(b, spec, true);
			const left = ranks ? ranks.get(av) : av,
				right = ranks ? ranks.get(bv) : bv;
			if (isEmpty(left) || isEmpty(right)) {
				if (isEmpty(left) && isEmpty(right)) return 0;
				return (isEmpty(left) ? -1 : 1) * (nulls === 'FIRST' ? 1 : -1);
			}
			return (
				(direction === 'DESC' ? -1 : 1) *
				(typeof left === 'number' || typeof left === 'boolean'
					? Number(left) - Number(right)
					: compareText(left, right))
			);
		}
	};
}
function buildViewPlan(view) {
	const definition = getViewQuery(view);
	const roots = [definition.filter];
	if (view?.status) roots.unshift(condition('status', 'eq', view.status));
	const where = compileFilter(group('and', roots));
	const sorts = definition.sorts.map(compileSort).filter(Boolean);
	const sql =
		'SELECT *\nFROM ' +
		quoteSQL(activeTableId ?? '') +
		(where ? '\nWHERE ' + where.sql : '') +
		(sorts.length
			? '\nORDER BY ' + sorts.map((sort) => sort.sql).join(',\n         ') + ',\n         "id" ASC'
			: '') +
		';';
	return {
		where,
		sorts,
		sql,
		params: [...(where?.params ?? []), ...sorts.flatMap((sort) => sort.params)]
	};
}
function manualViewRows(data, view) {
	if (!view?.rowOrder?.length) return data;
	const rank = new Map(view.rowOrder.map((id, index) => [id, index]));
	return [...data].sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
}
function configuredRows(data, view) {
	const { where, sorts } = buildViewPlan(view);
	const result = where ? data.filter(where.matches) : data;
	if (!sorts.length) return manualViewRows(result, view);
	return result.sort((a, b) => {
		for (const sort of sorts) {
			const order = sort.compare(a, b);
			if (order) return order;
		}
		return compareText(a.id, b.id);
	});
}

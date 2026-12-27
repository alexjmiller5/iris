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
			ops: { contains: 'Contains', ...emptyRules },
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
			...emptyRules
		}
	};
}
function getViewQuery(view) {
	const editable = (saved) => ({
		field: saved.field ?? saved.column,
		op: saved.op === 'not_empty' ? 'present' : saved.op,
		value: saved.value ?? '',
		relative: saved.relative,
		saved
	});
	const editableGroup = ({ match, filters, groups = [] }) =>
		group(match === 'any' ? 'or' : 'and', [...filters.map(editable), ...groups.map(editableGroup)]);
	return {
		filter: group('and', [
			...(view?.savedFilters ?? []).map(editable),
			...(view?.savedFilterGroups ?? []).map(editableGroup)
		]),
		sorts:
			view?.queryDefinition?.sorts ??
			(view?.savedSorts ?? []).map((saved) => ({
				field: saved.field ?? saved.column,
				direction: saved.direction,
				nulls: view?.queryDefinition?.sortNulls?.[saved.column] ?? defaultSortNulls(saved),
				saved
			}))
	};
}
function defaultSortNulls(sort) {
	return sort.mode === 'options' || sort.direction === 'desc' ? 'last' : 'first';
}
function savedSortDraft(sorts) {
	const sort = [];
	const sortNulls = {};
	for (const rule of sorts) {
		const spec = queryField(rule.field);
		const column = rule.saved?.column ?? spec?.col.source;
		if (!column) continue;
		const mode = rule.saved
			? rule.saved.mode
			: spec.col.type === 'select' && spec.order
				? 'options'
				: undefined;
		const definition = { column, direction: rule.direction, ...(mode ? { mode } : {}) };
		sort.push(definition);
		if (rule.nulls && rule.nulls !== defaultSortNulls(definition)) sortNulls[column] = rule.nulls;
	}
	return { sort, sortNulls };
}
function hiddenFilter(node) {
	if (Array.isArray(node.rules)) return node.rules.length > 0 && node.rules.every(hiddenFilter);
	return node.saved?.deprecated === true;
}
function savedFilterDraft(root, includeDeprecated = true) {
	// A condition becomes a filter; a group keeps its shape, without empty or single-item groups.
	function clause(node) {
		if (!includeDeprecated && hiddenFilter(node)) return null;
		if (Array.isArray(node.rules)) {
			const match = node.join === 'or' ? 'any' : 'all';
			const seen = new Set();
			const children = node.rules
				.map(clause)
				.filter(Boolean)
				// A group that joins its items the same way as its parent adds nothing.
				.flatMap((child) => (child.match === match ? childrenOf(child) : [child]))
				.filter((child) => !seen.has(JSON.stringify(child)) && seen.add(JSON.stringify(child)));
			if (children.length < 2) return children[0] ?? null;
			const groups = children.filter((child) => child.match);
			return {
				match,
				filters: children.filter((child) => !child.match),
				...(groups.length ? { groups } : {})
			};
		}
		if (node.saved) {
			const { field, label, deprecated, ...filter } = node.saved;
			return filter;
		}
		const spec = queryField(node.field);
		if (!spec?.col.source || !validCondition(node, spec)) return null;
		const filter = { column: spec.col.source, op: node.op === 'present' ? 'not_empty' : node.op };
		if (node.relative) filter.relative = node.relative;
		else if (!Object.hasOwn(emptyRules, node.op)) {
			const value = String(node.value).trim();
			filter.value =
				spec.kind === 'number'
					? Number(value)
					: spec.kind === 'boolean'
						? Number(value === 'true')
						: value;
		}
		return filter;
	}
	const childrenOf = ({ filters, groups = [] }) => [...filters, ...groups];
	const depth = ({ groups = [] }) => 1 + Math.max(0, ...groups.map(depth));
	const count = ({ filters, groups = [] }) =>
		groups.reduce((total, inner) => total + count(inner), filters.length);
	const top = clause(root);
	const all = !top ? [] : top.match === 'all' ? childrenOf(top) : [top];
	const draft = {
		filters: all.filter((child) => !child.match),
		groups: all.filter((child) => child.match)
	};
	if (depth(draft) > 4) throw new Error('Filter groups can be nested up to three deep.');
	if (draft.groups.length > 16 || count(draft) > 128)
		throw new Error('This view has too many filter conditions.');
	return draft;
}
function validCondition(node, spec) {
	if (!spec || !Object.hasOwn(spec.ops, node.op)) return false;
	if (Object.hasOwn(emptyRules, node.op)) return true;
	if (node.relative)
		return (
			spec.kind === 'date' &&
			(node.relative === 'today' ||
				node.relative === 'tomorrow' ||
				(node.relative === 'now' && Object.hasOwn(dateComparisons, node.op)))
		);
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
function viewSortPreview(sorts) {
	const compiled = sorts.map(compileSort).filter(Boolean);
	return {
		sql:
			'SELECT *\nFROM ' +
			quoteSQL(activeTableId ?? '') +
			(compiled.length
				? '\nORDER BY ' +
					compiled.map((sort) => sort.sql).join(',\n         ') +
					',\n         "id" ASC'
				: '') +
			';',
		params: compiled.flatMap((sort) => sort.params)
	};
}
function manualViewRows(data, view) {
	if (!view?.rowOrder?.length) return data;
	const rank = new Map(view.rowOrder.map((id, index) => [id, index]));
	return [...data].sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
}
function configuredRows(data, view) {
	if (
		!view?.queryDefinition?.sorts?.length &&
		!Object.keys(view?.queryDefinition?.sortNulls ?? {}).length
	)
		return view?.savedSorts?.length ? data : manualViewRows(data, view);
	const sorts = getViewQuery(view).sorts.map(compileSort).filter(Boolean);
	if (!sorts.length) return manualViewRows(data, view);
	return [...data].sort((a, b) => {
		for (const sort of sorts) {
			const order = sort.compare(a, b);
			if (order) return order;
		}
		return compareText(a.id, b.id);
	});
}

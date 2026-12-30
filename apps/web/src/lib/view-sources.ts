/** The tables and views a SQL view names itself: what SQLite reported it reads, minus what only
 * the views below it read. */
export function namedSources(view: { name: string; sql: string }, reads: Iterable<string>) {
	const code = view.sql.replace(/--.*|\/\*[^]*?\*\/|'(?:[^']|'')*'/g, ' ').toLowerCase();
	const named = new Set(code.match(/[a-z_][a-z0-9_]*/g));
	return [...new Set(reads)]
		.filter((name) => name !== view.name && named.has(name.toLowerCase()))
		.sort();
}

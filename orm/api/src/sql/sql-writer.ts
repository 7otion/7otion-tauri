import { Statement, type Value } from '../database/statement';
import { QueryError } from '../errors';
import type { LanguageSource } from '../translate/language-source';

export class SqlWriter {
	/** Past this many values a list binds as one JSON array, so no list meets SQLite's limit on params. */
	static readonly LONG_LIST = 1000;

	private readonly params: Value[] = [];
	/** The language tables are read in; null for what they hold themselves. */
	private language: LanguageSource | null = null;

	bind(value: Value): string {
		if (value === undefined) {
			throw new QueryError(
				'[orm] undefined cannot be bound. Bind null to store or match NULL.',
			);
		}
		this.params.push(value);
		return '?';
	}

	/** The right side of an IN: `(?, ?)`, or for a long list a subquery reading one bound JSON array. */
	list(values: readonly Value[]): string {
		if (
			values.length <= SqlWriter.LONG_LIST ||
			!SqlWriter.jsonable(values)
		) {
			return `(${values.map(value => this.bind(value)).join(', ')})`;
		}
		// `+` drops the column's affinity, under which 5 would not match '5' in a TEXT column.
		return `(SELECT +value FROM json_each(${this.bind(JSON.stringify(values))}))`;
	}

	/** The right side of a row-value IN, one tuple per row, read the way `list` reads a long one. */
	tuples(tuples: readonly (readonly Value[])[]): string {
		const values = tuples.flat();
		if (
			values.length <= SqlWriter.LONG_LIST ||
			!SqlWriter.jsonable(values)
		) {
			const rows = tuples.map(
				tuple => `(${tuple.map(value => this.bind(value)).join(', ')})`,
			);
			return `(VALUES ${rows.join(', ')})`;
		}
		const width = tuples[0]!.length;
		const columns = Array.from(
			{ length: width },
			(_, at) => `value ->> ${at}`,
		);
		return `(SELECT ${columns.join(', ')} FROM json_each(${this.bind(JSON.stringify(tuples))}))`;
	}

	raw(sql: string, params: readonly Value[]): string {
		for (const value of params) this.bind(value);
		return sql;
	}

	/** A dotted name with each segment quoted; `*` stays bare. */
	identifier(name: string): string {
		return name
			.split('.')
			.map(segment => {
				if (segment === '*') return '*';
				if (segment === '') {
					throw new QueryError(
						`[orm] Empty identifier in ${JSON.stringify(name)}.`,
					);
				}
				return SqlWriter.quote(segment);
			})
			.join('.');
	}

	/** What `write` gives, its tables read in `language`; null leaves them in that of what is around it. */
	in(language: LanguageSource | null, write: () => string): string {
		const around = this.language;
		this.language = language ?? around;
		try {
			return write();
		} finally {
			this.language = around;
		}
	}

	/** What a FROM or a JOIN reads the table `name` from. */
	table(name: string): string {
		return this.language?.write(name, this) ?? this.identifier(name);
	}

	identifiers(names: readonly string[]): string {
		return names.map(name => this.identifier(name)).join(', ');
	}

	/** Parts are joined in the order given, which must be the order they bound in. */
	statement(parts: readonly string[]): Statement {
		return new Statement(
			parts.filter(part => part !== '').join(' '),
			this.params,
		);
	}

	/** JSON holds no bytes, and writes undefined and a number that is not finite as null. */
	private static jsonable(values: readonly Value[]): boolean {
		return values.every(value =>
			typeof value === 'number'
				? Number.isFinite(value)
				: value !== undefined && !(value instanceof Uint8Array),
		);
	}

	/** Backticks: SQLite reads a double-quoted name it cannot resolve as a string literal, and matches it. */
	private static quote(segment: string): string {
		return `\`${segment.replaceAll('`', '``')}\``;
	}
}

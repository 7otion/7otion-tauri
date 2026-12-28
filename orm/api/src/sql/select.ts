import type { Statement, StatementSource, Value } from '../database/statement';
import { QueryError } from '../errors';
import type { LanguageSource } from '../translate/language-source';
import {
	Conditions,
	type CellReader,
	type CompareOperator,
	type ConditionGroup,
	type RawReads,
	type Truth,
} from './conditions';
import { Filtered } from './filtered';
import { SqlWriter } from './sql-writer';
import { SqliteValues } from './sqlite-values';

export type AggregateFunction = 'count' | 'sum' | 'avg' | 'min' | 'max';

const AGGREGATES: ReadonlySet<string> = new Set<AggregateFunction>([
	'count',
	'sum',
	'avg',
	'min',
	'max',
]);

type Selection =
	| { kind: 'column'; name: string; alias: string | null }
	| { kind: 'raw'; sql: string; params: readonly Value[] }
	| {
			kind: 'aggregate';
			fn: AggregateFunction;
			column: string;
			alias: string;
	  };

interface Join {
	type: 'inner' | 'left' | 'right';
	table: string;
	left: string;
	operator: CompareOperator;
	right: string;
}

type Order =
	| { kind: 'column'; column: string; direction: 'asc' | 'desc' }
	| { kind: 'raw'; sql: string; params: readonly Value[]; reads?: RawReads };

interface SelectParts {
	table: string;
	/** The language its tables are read in; null for that of the statement it is in. */
	language: LanguageSource | null;
	distinct: boolean;
	/** Empty selects every column. */
	columns: readonly Selection[];
	joins: readonly Join[];
	where: Conditions;
	groupBy: readonly string[];
	having: Conditions;
	orderBy: readonly Order[];
	limit: number | null;
	offset: number | null;
}

export type Direction = 'asc' | 'desc' | 'ASC' | 'DESC';

export class SelectBuilder extends Filtered implements StatementSource {
	private constructor(private readonly parts: SelectParts) {
		super();
	}

	static from(table: string): SelectBuilder {
		return new SelectBuilder({
			table,
			language: null,
			distinct: false,
			columns: [],
			joins: [],
			where: Conditions.none,
			groupBy: [],
			having: Conditions.none,
			orderBy: [],
			limit: null,
			offset: null,
		});
	}

	/** @internal Its tables, the joined ones and those of its conditions too, are read in `language`. */
	in(language: LanguageSource): this {
		return this.with({ language });
	}

	/** @internal */
	get language(): LanguageSource | null {
		return this.parts.language;
	}

	/** Adds columns to select; none selected means every column. */
	select(...columns: string[]): this {
		return this.addColumns(
			columns.map(name => ({ kind: 'column', name, alias: null })),
		);
	}

	selectAs(column: string, alias: string): this {
		return this.addColumns([{ kind: 'column', name: column, alias }]);
	}

	selectRaw(sql: string, params: readonly Value[] = []): this {
		return this.addColumns([{ kind: 'raw', sql, params: [...params] }]);
	}

	selectAggregate(
		fn: AggregateFunction,
		column: string,
		alias: string,
	): this {
		if (!AGGREGATES.has(fn)) {
			throw new QueryError(
				`[orm] Unknown aggregate ${JSON.stringify(fn)}: use one of ${[...AGGREGATES].join(', ')}.`,
			);
		}
		return this.addColumns([{ kind: 'aggregate', fn, column, alias }]);
	}

	selectNothing(): this {
		return this.with({ columns: [] });
	}

	distinct(distinct = true): this {
		return this.with({ distinct });
	}

	join(
		table: string,
		left: string,
		operator: CompareOperator,
		right: string,
	): this {
		return this.addJoin('inner', table, left, operator, right);
	}

	leftJoin(
		table: string,
		left: string,
		operator: CompareOperator,
		right: string,
	): this {
		return this.addJoin('left', table, left, operator, right);
	}

	rightJoin(
		table: string,
		left: string,
		operator: CompareOperator,
		right: string,
	): this {
		return this.addJoin('right', table, left, operator, right);
	}

	groupBy(...columns: string[]): this {
		return this.with({ groupBy: [...this.parts.groupBy, ...columns] });
	}

	/** Adds a group, in parentheses, to the HAVING conditions already there. */
	having(group: ConditionGroup): this {
		return this.with({ having: this.parts.having.where(group) });
	}

	havingRaw(sql: string, params: readonly Value[] = []): this {
		return this.with({ having: this.parts.having.whereRaw(sql, params) });
	}

	orderBy(column: string, direction: Direction = 'asc'): this {
		const normalized = String(direction).toLowerCase();
		if (normalized !== 'asc' && normalized !== 'desc') {
			throw new QueryError(
				`[orm] Order direction must be 'asc' or 'desc', got ${JSON.stringify(direction)}.`,
			);
		}
		return this.with({
			orderBy: [
				...this.parts.orderBy,
				{ kind: 'column', column, direction: normalized },
			],
		});
	}

	/** Without `reads`, a live value cannot tell which columns the fragment reads, and asks again after any write to its table. */
	orderByRaw(
		sql: string,
		params: readonly Value[] = [],
		reads?: RawReads,
	): this {
		const order: Order = reads
			? { kind: 'raw', sql, params: [...params], reads }
			: { kind: 'raw', sql, params: [...params] };
		return this.with({ orderBy: [...this.parts.orderBy, order] });
	}

	unordered(): this {
		return this.with({ orderBy: [] });
	}

	limit(limit: number | null): this {
		return this.with({ limit: SelectBuilder.count(limit, 'limit') });
	}

	/** Keeps a lower limit already set. */
	atMost(count: number): this {
		const { limit } = this.parts;
		return this.limit(limit === null ? count : Math.min(limit, count));
	}

	offset(offset: number | null): this {
		return this.with({ offset: SelectBuilder.count(offset, 'offset') });
	}

	get hasSelection(): boolean {
		return this.parts.columns.length > 0;
	}

	/** Exact name only; raw selections are not looked into. */
	selects(column: string): boolean {
		return this.parts.columns.some(
			selection =>
				selection.kind === 'column' && selection.name === column,
		);
	}

	/** The name `alias` is written with where a raw or aggregate selection is given it, as in `SUM(amount) AS amount`; null where none is. */
	computed(alias: string): string | null {
		const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		// Not `CAST(… AS text)`, which names a type.
		const named = new RegExp(
			`\\bAS\\s+["\`[]?(${escaped})(?!\\w|["\`\\]]?\\s*\\))`,
			'i',
		);
		for (const selection of this.parts.columns) {
			if (selection.kind === 'aggregate' && selection.alias === alias)
				return alias;
			const written =
				selection.kind === 'raw' ? named.exec(selection.sql) : null;
			if (written) return written[1]!;
		}
		return null;
	}

	/** @internal What is selected beside the table's own columns and answered under the name of one of `columns`; null where nothing is. */
	imposed(columns: readonly string[]): string | null {
		for (const selection of this.parts.columns) {
			if (selection.kind !== 'column') continue;
			const { name, alias } = selection;
			const dot = name.lastIndexOf('.');
			const isOwn =
				dot === -1 ||
				name.slice(0, dot).toLowerCase() ===
					this.parts.table.toLowerCase();
			const answered = alias ?? name.slice(dot + 1);
			if (!isOwn && (answered === '*' || columns.includes(answered)))
				return name;
		}
		return columns.find(column => this.computed(column) === column) ?? null;
	}

	/** @internal How many values each row holds; 0 when every column is selected. */
	get selectionWidth(): number {
		return this.parts.columns.length;
	}

	/** @internal The plain columns selected; null when a raw or aggregate selection hides what it reads. */
	selectedColumns(): string[] | null {
		const columns: string[] = [];
		for (const selection of this.parts.columns) {
			if (selection.kind !== 'column') return null;
			columns.push(selection.name);
		}
		return columns;
	}

	get isDistinct(): boolean {
		return this.parts.distinct;
	}

	get isGrouped(): boolean {
		return this.parts.groupBy.length > 0;
	}

	get hasJoins(): boolean {
		return this.parts.joins.length > 0;
	}

	get hasLimitOrOffset(): boolean {
		return this.parts.limit !== null || this.parts.offset !== null;
	}

	/** Whether rows come before the first one read. */
	get skipsRows(): boolean {
		return (this.parts.offset ?? 0) > 0;
	}

	/** @internal Columns whose change can change which rows match or their order; null when a join, a group or raw SQL that names no reads hides them. */
	decidingColumns(): string[] | null {
		const where = this.filterColumns();
		if (where === null) return null;

		const order: string[] = [];
		for (const entry of this.parts.orderBy) {
			if (entry.kind === 'column') order.push(entry.column);
			else if (entry.reads) order.push(...entry.reads.columns);
			else return null;
		}
		return [...where, ...order];
	}

	/** @internal The other tables, and their deciding columns, that the conditions and the order read. */
	others(): object[] {
		return [
			...this.parts.where.others(),
			...this.parts.having.others(),
			...this.parts.orderBy.flatMap(entry =>
				entry.kind === 'raw' ? [...(entry.reads?.others ?? [])] : [],
			),
		];
	}

	filterColumns(): string[] | null {
		const { parts } = this;
		if (
			parts.joins.length > 0 ||
			parts.groupBy.length > 0 ||
			!parts.having.isEmpty
		) {
			return null;
		}
		return parts.where.columns();
	}

	judge(read: CellReader): Truth {
		const { parts } = this;
		if (
			parts.distinct ||
			parts.joins.length > 0 ||
			parts.groupBy.length > 0 ||
			!parts.having.isEmpty
		) {
			return undefined;
		}
		return parts.where.judge(read);
	}

	get isOrdered(): boolean {
		return this.parts.orderBy.length > 0;
	}

	order(a: CellReader, b: CellReader): number | undefined {
		for (const entry of this.parts.orderBy) {
			if (entry.kind === 'raw') return undefined;
			const x = a(entry.column);
			const y = b(entry.column);
			if (!x || !y) return undefined;
			const order = SqliteValues.order(x.value, y.value, x.nocase);
			if (order !== 0) {
				return entry.direction.toLowerCase() === 'desc'
					? -order
					: order;
			}
		}
		return 0;
	}

	toStatement(): Statement {
		const writer = new SqlWriter();
		return writer.statement([this.write(writer)]);
	}

	write(writer: SqlWriter): string {
		return writer.in(this.parts.language, () => this.writeParts(writer));
	}

	private writeParts(writer: SqlWriter): string {
		const { parts } = this;

		// Each part binds as it is written, so they are written in the order they appear.
		return [
			'SELECT',
			parts.distinct ? 'DISTINCT' : '',
			SelectBuilder.writeSelection(parts.columns, writer),
			`FROM ${writer.table(parts.table)}`,
			...parts.joins.map(join => SelectBuilder.writeJoin(join, writer)),
			SelectBuilder.clause('WHERE', parts.where.write(writer)),
			parts.groupBy.length > 0
				? `GROUP BY ${writer.identifiers(parts.groupBy)}`
				: '',
			SelectBuilder.clause('HAVING', parts.having.write(writer)),
			SelectBuilder.writeOrderBy(parts.orderBy, writer),
			SelectBuilder.writeLimit(parts),
		]
			.filter(part => part !== '')
			.join(' ');
	}

	/** @internal */
	get conditions(): Conditions {
		return this.parts.where;
	}

	protected withConditions(conditions: Conditions): this {
		return this.with({ where: conditions });
	}

	private addColumns(columns: Selection[]): this {
		return this.with({ columns: [...this.parts.columns, ...columns] });
	}

	private addJoin(
		type: Join['type'],
		table: string,
		left: string,
		operator: CompareOperator,
		right: string,
	): this {
		return this.with({
			joins: [
				...this.parts.joins,
				{
					type,
					table,
					left,
					operator: Conditions.operator(operator),
					right,
				},
			],
		});
	}

	private with(patch: Partial<SelectParts>): this {
		return new SelectBuilder({ ...this.parts, ...patch }) as this;
	}

	private static clause(keyword: string, conditions: string): string {
		return conditions === '' ? '' : `${keyword} ${conditions}`;
	}

	private static writeSelection(
		columns: readonly Selection[],
		writer: SqlWriter,
	): string {
		if (columns.length === 0) return '*';
		return columns
			.map(selection => {
				if (selection.kind === 'raw') {
					return writer.raw(selection.sql, selection.params);
				}
				if (selection.kind === 'aggregate') {
					return (
						`${selection.fn.toUpperCase()}(${writer.identifier(selection.column)}) ` +
						`AS ${writer.identifier(selection.alias)}`
					);
				}
				const column = writer.identifier(selection.name);
				return selection.alias === null
					? column
					: `${column} AS ${writer.identifier(selection.alias)}`;
			})
			.join(', ');
	}

	private static writeJoin(join: Join, writer: SqlWriter): string {
		return (
			`${join.type.toUpperCase()} JOIN ${writer.table(join.table)} ` +
			`ON ${writer.identifier(join.left)} ${join.operator} ${writer.identifier(join.right)}`
		);
	}

	private static writeOrderBy(
		orders: readonly Order[],
		writer: SqlWriter,
	): string {
		if (orders.length === 0) return '';
		const list = orders.map(order =>
			order.kind === 'raw'
				? writer.raw(order.sql, order.params)
				: `${writer.identifier(order.column)} ${order.direction.toUpperCase()}`,
		);
		return `ORDER BY ${list.join(', ')}`;
	}

	/** An OFFSET needs a LIMIT; -1 is SQLite's "no limit". */
	private static writeLimit({ limit, offset }: SelectParts): string {
		if (limit === null && offset === null) return '';
		const clause = `LIMIT ${limit ?? -1}`;
		return offset === null ? clause : `${clause} OFFSET ${offset}`;
	}

	/** Written into the SQL, not bound, so only a count passes. */
	private static count(value: number | null, what: string): number | null {
		if (value === null) return null;
		if (!Number.isSafeInteger(value) || value < 0) {
			throw new QueryError(
				`[orm] A ${what} must be a non-negative integer, got ${value}.`,
			);
		}
		return value;
	}
}

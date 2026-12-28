import type { Value } from '../database/statement';
import { OrmError, QueryError } from '../errors';
import type { Model } from '../model/model';
import type {
	ColumnKey,
	ColumnRef,
	ColumnsOf,
	ModelClass,
	PrimaryKeyOf,
	ValueOf,
} from '../model/types';
import type {
	ModelAtPath,
	RelationPath,
	RelationsAtPath,
} from '../relations/paths';
import type { EagerConstraint } from '../relations/relation';
import type { Table } from '../schema/table';
import type { CompareOperator, Conditions, WhereArgs } from '../sql/conditions';
import type { TranslationState } from '../translate/layout';
import { StateCondition } from '../translate/state-condition';
import type { ModelQuery } from './model-query';
import { rawReads, type RawOptions } from './reads';

/** Operators that compare with null, as IS and IS NOT. */
type Equality = '=' | '!=' | '<>';

type Ordering =
	| Exclude<CompareOperator, Equality | Matching>
	| Lowercase<Exclude<CompareOperator, Equality | Matching>>;

type Matching = 'LIKE' | 'NOT LIKE';

type Pattern = Matching | Lowercase<Matching>;

export type ModelGroup<M extends Model, R = any> = (
	conditions: ModelConditions<M, R>,
) => ModelConditions<M, R>;

export type HasConstraint<R, K extends string> = (
	query: ModelQuery<ModelAtPath<R, K> & Model, RelationsAtPath<R, K>>,
) => ModelQuery<any, any>;

/** Each value is compared as its column stores it. Immutable: every method returns a new object. */
export abstract class ModelFilter<M extends Model, R = any> {
	protected abstract readonly modelClass: ModelClass<M>;
	protected abstract readonly table: Table;
	protected abstract get conditions(): Conditions;
	protected abstract withConditions(conditions: Conditions): this;

	where(group: ModelGroup<M, R>): this;
	where<K extends ColumnRef<M>>(column: K, value: ValueOf<M, K>): this;
	where<K extends ColumnRef<M>>(
		column: K,
		operator: Equality,
		value: ValueOf<M, K>,
	): this;
	where<K extends ColumnRef<M>>(
		column: K,
		operator: Ordering,
		value: NonNullable<ValueOf<M, K>>,
	): this;
	where<K extends ColumnRef<M>>(
		column: K,
		operator: Pattern,
		value: string,
	): this;
	where(...args: unknown[]): this {
		return this.withConditions(this.conditions.where(...this.stored(args)));
	}

	orWhere(group: ModelGroup<M, R>): this;
	orWhere<K extends ColumnRef<M>>(column: K, value: ValueOf<M, K>): this;
	orWhere<K extends ColumnRef<M>>(
		column: K,
		operator: Equality,
		value: ValueOf<M, K>,
	): this;
	orWhere<K extends ColumnRef<M>>(
		column: K,
		operator: Ordering,
		value: NonNullable<ValueOf<M, K>>,
	): this;
	orWhere<K extends ColumnRef<M>>(
		column: K,
		operator: Pattern,
		value: string,
	): this;
	orWhere(...args: unknown[]): this {
		return this.withConditions(
			this.conditions.orWhere(...this.stored(args)),
		);
	}

	whereNot(group: ModelGroup<M, R>): this;
	whereNot<K extends ColumnRef<M>>(column: K, value: ValueOf<M, K>): this;
	whereNot<K extends ColumnRef<M>>(
		column: K,
		operator: Equality,
		value: ValueOf<M, K>,
	): this;
	whereNot<K extends ColumnRef<M>>(
		column: K,
		operator: Ordering,
		value: NonNullable<ValueOf<M, K>>,
	): this;
	whereNot<K extends ColumnRef<M>>(
		column: K,
		operator: Pattern,
		value: string,
	): this;
	whereNot(...args: unknown[]): this {
		return this.withConditions(
			this.conditions.whereNot(...this.stored(args)),
		);
	}

	orWhereNot(group: ModelGroup<M, R>): this;
	orWhereNot<K extends ColumnRef<M>>(column: K, value: ValueOf<M, K>): this;
	orWhereNot<K extends ColumnRef<M>>(
		column: K,
		operator: Equality,
		value: ValueOf<M, K>,
	): this;
	orWhereNot<K extends ColumnRef<M>>(
		column: K,
		operator: Ordering,
		value: NonNullable<ValueOf<M, K>>,
	): this;
	orWhereNot<K extends ColumnRef<M>>(
		column: K,
		operator: Pattern,
		value: string,
	): this;
	orWhereNot(...args: unknown[]): this {
		return this.withConditions(
			this.conditions.orWhereNot(...this.stored(args)),
		);
	}

	/** `values` may be a query that selects one column, written as `IN (SELECT …)`. */
	whereIn<K extends ColumnRef<M>>(
		column: K,
		values: readonly ValueOf<M, K>[] | ModelQuery<any, any>,
	): this {
		return this.withConditions(
			Array.isArray(values)
				? this.inList('and', column, values, false)
				: this.inQuery('and', column, values as ModelQuery<any, any>),
		);
	}

	orWhereIn<K extends ColumnRef<M>>(
		column: K,
		values: readonly ValueOf<M, K>[] | ModelQuery<any, any>,
	): this {
		return this.withConditions(
			Array.isArray(values)
				? this.inList('or', column, values, false)
				: this.inQuery('or', column, values as ModelQuery<any, any>),
		);
	}

	/** `values` may be a query that selects one column, written as `NOT IN (SELECT …)`. */
	whereNotIn<K extends ColumnRef<M>>(
		column: K,
		values: readonly ValueOf<M, K>[] | ModelQuery<any, any>,
	): this {
		return this.withConditions(
			Array.isArray(values)
				? this.inList('and', column, values, true)
				: this.inQuery(
						'and',
						column,
						values as ModelQuery<any, any>,
						true,
					),
		);
	}

	orWhereNotIn<K extends ColumnRef<M>>(
		column: K,
		values: readonly ValueOf<M, K>[] | ModelQuery<any, any>,
	): this {
		return this.withConditions(
			Array.isArray(values)
				? this.inList('or', column, values, true)
				: this.inQuery(
						'or',
						column,
						values as ModelQuery<any, any>,
						true,
					),
		);
	}

	whereNull(column: ColumnRef<M>): this {
		return this.withConditions(this.conditions.whereNull(column));
	}

	orWhereNull(column: ColumnRef<M>): this {
		return this.withConditions(this.conditions.orWhereNull(column));
	}

	whereNotNull(column: ColumnRef<M>): this {
		return this.withConditions(this.conditions.whereNotNull(column));
	}

	orWhereNotNull(column: ColumnRef<M>): this {
		return this.withConditions(this.conditions.orWhereNotNull(column));
	}

	/** `reads` names what the fragment reads, so a live value asks again only when that changes. */
	whereRaw(
		sql: string,
		params: readonly Value[] = [],
		options?: RawOptions<M>,
	): this {
		return this.withConditions(
			this.conditions.whereRaw(sql, params, rawReads(options)),
		);
	}

	orWhereRaw(
		sql: string,
		params: readonly Value[] = [],
		options?: RawOptions<M>,
	): this {
		return this.withConditions(
			this.conditions.orWhereRaw(sql, params, rawReads(options)),
		);
	}

	whereHas<K extends RelationPath<R>>(
		relation: K,
		constraint?: HasConstraint<R, K>,
	): this {
		return this.has('and', false, relation, constraint);
	}

	orWhereHas<K extends RelationPath<R>>(
		relation: K,
		constraint?: HasConstraint<R, K>,
	): this {
		return this.has('or', false, relation, constraint);
	}

	whereDoesntHave<K extends RelationPath<R>>(
		relation: K,
		constraint?: HasConstraint<R, K>,
	): this {
		return this.has('and', true, relation, constraint);
	}

	orWhereDoesntHave<K extends RelationPath<R>>(
		relation: K,
		constraint?: HasConstraint<R, K>,
	): this {
		return this.has('or', true, relation, constraint);
	}

	/** The rows whose translation in `language` is in `state`: that of `column`, or without one that of any translated column. */
	whereTranslation(
		language: string,
		state: TranslationState,
		column?: ColumnKey<M>,
	): this {
		return this.translation('and', language, state, column);
	}

	orWhereTranslation(
		language: string,
		state: TranslationState,
		column?: ColumnKey<M>,
	): this {
		return this.translation('or', language, state, column);
	}

	/** A composite key takes its values in declaration order. */
	whereKey(primaryKey: PrimaryKeyOf<M>): this {
		const columns = this.table.primaryKey.columns;
		const values = Array.isArray(primaryKey) ? primaryKey : [primaryKey];

		if (values.length !== columns.length) {
			throw new QueryError(
				`[orm] ${this.table.name} is keyed on ${columns.join(', ')}, ` +
					`but ${values.length} value(s) were given.`,
			);
		}
		return this.withConditions(
			this.matchColumns(this.conditions, columns, values),
		);
	}

	/** A null matches with IS NULL. */
	whereAttributes(attributes: Partial<ColumnsOf<M>>): this {
		const entries = Object.entries(attributes);
		return this.withConditions(
			this.matchColumns(
				this.conditions,
				entries.map(([column]) => column),
				entries.map(([, value]) => value),
			),
		);
	}

	/** @internal */
	whereAnyOf(
		columns: readonly string[],
		tuples: readonly (readonly unknown[])[],
	): this {
		const qualified = columns.map(column => this.table.qualified(column));

		if (columns.length === 1) {
			const column = columns[0]!;
			return this.withConditions(
				this.conditions.whereIn(
					qualified[0]!,
					tuples.map(tuple => this.storedValue(column, tuple[0])),
				),
			);
		}

		return this.withConditions(
			this.conditions.whereTuplesIn(
				qualified,
				tuples.map(tuple =>
					columns.map((column, index) =>
						this.storedValue(column, tuple[index]),
					),
				),
			),
		);
	}

	private has(
		connector: 'and' | 'or',
		negated: boolean,
		path: string,
		constraint: EagerConstraint | undefined,
	): this {
		const [name, ...rest] = path.split('.') as [string, ...string[]];
		const relation = this.modelClass.$relation(name);
		if (!relation.existence) {
			throw new OrmError(
				`[orm] '${name}' is polymorphic, so ${this.modelClass.name} cannot be asked ` +
					'whether it has one: there is no single related table to look in.',
			);
		}

		const beneath = rest.join('.');
		const inner: EagerConstraint | undefined =
			rest.length === 0
				? constraint
				: query => query.whereHas(beneath, constraint);
		const { subquery, columns, others } = relation.existence(name, inner);
		return this.withConditions(
			this.conditions.exists(
				connector,
				negated,
				subquery,
				columns,
				others,
			),
		);
	}

	private translation(
		connector: 'and' | 'or',
		language: string,
		state: TranslationState,
		column: string | undefined,
	): this {
		const condition = new StateCondition(
			this.modelClass,
			language,
			state,
			column ?? null,
		);
		return this.withConditions(
			this.conditions.exists(
				connector,
				false,
				condition,
				this.table.primaryKey.columns,
				[condition],
			),
		);
	}

	/** A live value follows the subquery's table through the columns that decide its rows, and the tables it reads. */
	private inQuery(
		connector: 'and' | 'or',
		column: string,
		subquery: ModelQuery<any, any>,
		negated = false,
	): Conditions {
		const { builder } = subquery;
		if (builder.selectionWidth !== 1) {
			throw new QueryError(
				`[orm] whereIn on ${this.table.name}.${column} was given a query on ` +
					`${subquery.model.table.name} that selects ${builder.selectionWidth || 'every'} ` +
					"column(s); it must select one, as in query.select('id').",
			);
		}
		const deciding = builder.decidingColumns();
		const selected = builder.selectedColumns();
		const others = [
			{
				modelClass: subquery.model,
				columns:
					deciding === null || selected === null
						? null
						: [...deciding, ...selected],
			},
			...builder.others(),
		];
		if (negated)
			return connector === 'and'
				? this.conditions.whereNotInQuery(column, builder, others)
				: this.conditions.orWhereNotInQuery(column, builder, others);
		return connector === 'and'
			? this.conditions.whereInQuery(column, builder, others)
			: this.conditions.orWhereInQuery(column, builder, others);
	}

	/** A null in the list is tested for apart; IN alone never matches one. */
	private inList(
		connector: 'and' | 'or',
		column: string,
		values: readonly unknown[],
		negated: boolean,
	): Conditions {
		const method = negated
			? connector === 'and'
				? 'whereNotIn'
				: 'orWhereNotIn'
			: connector === 'and'
				? 'whereIn'
				: 'orWhereIn';

		return this.conditions[method](
			column,
			values.map(value => this.storedValue(column, value)),
		);
	}

	private matchColumns(
		conditions: Conditions,
		columns: readonly string[],
		values: readonly unknown[],
	): Conditions {
		return columns.reduce(
			(matched, column, index) =>
				matched.where(
					this.table.qualified(column),
					this.storedValue(column, values[index]),
				),
			conditions,
		);
	}

	private stored(args: unknown[]): WhereArgs {
		if (args.length === 1) {
			const group = args[0] as ModelGroup<M, R>;
			return [
				conditions =>
					group(
						new ModelConditions<M, R>(this.modelClass, conditions),
					).untyped,
			];
		}

		const column = args[0] as string;
		if (args.length === 2) {
			return [column, this.storedValue(column, args[1])];
		}

		const operator = args[1] as CompareOperator;
		// A pattern is text to match against the stored text, whatever the column's logical type.
		const pattern =
			/^\s*(not\s+)?like\s*$/i.test(operator) &&
			typeof args[2] === 'string';
		return [
			column,
			operator,
			pattern ? (args[2] as string) : this.storedValue(column, args[2]),
		];
	}

	private storedValue(column: string, value: unknown): Value {
		const prefix = `${this.table.name}.`;
		const name = column.startsWith(prefix)
			? column.slice(prefix.length)
			: column;
		// Undefined is no value; read as NULL it would hide the bug that produced it.
		if (value === undefined) {
			throw new QueryError(
				`[orm] ${this.table.name}.${name} was compared with undefined. ` +
					'Compare with null to match a missing value.',
			);
		}
		return this.table.column(this.table.shownAs(name)).encode(value);
	}
}

export class ModelConditions<M extends Model, R = any> extends ModelFilter<
	M,
	R
> {
	/** @internal */
	constructor(
		protected readonly modelClass: ModelClass<M>,
		readonly untyped: Conditions,
	) {
		super();
	}

	protected get table(): Table {
		return this.modelClass.table;
	}

	protected get conditions(): Conditions {
		return this.untyped;
	}

	protected withConditions(conditions: Conditions): this {
		return new ModelConditions<M, R>(this.modelClass, conditions) as this;
	}
}

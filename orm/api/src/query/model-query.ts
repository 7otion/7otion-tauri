import {
	Statement,
	type Row,
	type StatementSource,
	type StoredValue,
	type Value,
} from '../database/statement';
import type { Transaction } from '../database/transaction';
import { ModelNotFoundError, OrmError, QueryError } from '../errors';
import type { Model } from '../model/model';
import type {
	ColumnKey,
	ColumnRef,
	ColumnsOf,
	ModelClass,
	NumericKey,
	UpdatePatch,
} from '../model/types';
import type {
	ModelAtPath,
	RelationPath,
	RelationsAtPath,
} from '../relations/paths';
import type { EagerConstraint } from '../relations/relation';
import type { Table } from '../schema/table';
import { Chunks } from '../sql/chunks';
import {
	Conditions,
	type CellReader,
	type CompareOperator,
} from '../sql/conditions';
import {
	SelectBuilder,
	type AggregateFunction,
	type Direction,
} from '../sql/select';
import { StateCondition } from '../translate/state-condition';
import { VersionLoader } from '../translate/version-loader';
import { QueryWriter } from '../write/query-writer';
import {
	Collection,
	LiveCollection,
	type Decider,
	type Judge,
} from './collection.svelte';
import { EagerLoader, type EagerPaths } from './eager-loader';
import { Hydrator } from './hydrator';
import { LiveRegistry } from './live';
import { LiveValue, type ValueSource } from './live-value';
import { ModelConditions, ModelFilter, type ModelGroup } from './model-filter';
import { rawReads, type RawOptions } from './reads';

export type EagerConstraints<R> = {
	[K in RelationPath<R>]?: (
		query: ModelQuery<ModelAtPath<R, K> & Model, RelationsAtPath<R, K>>,
	) => ModelQuery<any, any>;
};

/** Immutable: every method returns a new query, so a base query can branch. */
export class ModelQuery<M extends Model, R = any>
	extends ModelFilter<M, R>
	implements StatementSource
{
	/** @internal A query starts from `Model.query()`. */
	constructor(
		/** @internal */
		readonly modelClass: ModelClass<M>,
		/** @internal */
		readonly builder: SelectBuilder,
		/** @internal */
		readonly eager: EagerPaths,
		/** @internal Inherited by every query derived from this one, never read afresh. */
		readonly generation: number,
		/** @internal The languages to load the rows in, beside the one they are read in. */
		readonly languages: readonly string[] = [],
		/** Read again for a live value, whose languages were found to be there: it goes on without one removed since. */
		private readonly isFollowed = false,
	) {
		super();
	}

	/** @internal The constraint is grouped, so an OR in it cannot escape the keys. */
	static forLoad<M extends Model>(
		modelClass: ModelClass<M>,
		keyColumns: readonly string[],
		constraint: EagerConstraint | undefined,
		relation: string,
	): ModelQuery<M> {
		const base = modelClass.query();
		const shaped: unknown = constraint ? constraint(base) : base;
		if (!(shaped instanceof ModelQuery)) {
			throw new OrmError(
				`[orm] The constraint on '${relation}' returned ${shaped === undefined ? 'nothing' : 'something other than a query'}. ` +
					'A query is immutable, so the callback returns the one it built: query => query.where(…).',
			);
		}
		return (shaped as ModelQuery<M>).grouped().including(keyColumns);
	}

	/** @internal The rows whose `columns` hold one of `keys`. An order or a limit holds over all of them, so they are read in one statement, which only a long list holding bytes does not fit. */
	async getForKeys(
		columns: readonly string[],
		keys: readonly (readonly unknown[])[],
		tx?: Transaction,
	): Promise<M[]> {
		if (keys.length === 0) return [];
		if (this.builder.isOrdered || this.builder.hasLimitOrOffset) {
			const whole = this.whereAnyOf(columns, keys);
			if (whole.toStatement().params.length <= Statement.MAX_PARAMS)
				return whole.getArray(tx);
		}

		const carried = this.toStatement().params.length;
		const models: M[] = [];
		for (const chunk of Chunks.of(keys, columns.length, carried)) {
			const found = await this.whereAnyOf(columns, chunk).getArray(tx);
			for (const model of found) models.push(model);
		}
		return models;
	}

	toStatement(): Statement {
		return this.builder.toStatement();
	}

	/** The model whose rows this query reads; its table is `model.table.name`. */
	get model(): ModelClass<M> {
		return this.modelClass;
	}

	// shape

	/** Adds to what is already selected. */
	select(...columns: ColumnRef<M>[]): this {
		return this.withBuilder(
			this.builder.select(
				...columns.map(column => this.ofThisTable(column)),
			),
		);
	}

	selectRaw(sql: string, params: readonly Value[] = []): this {
		return this.withBuilder(this.builder.selectRaw(sql, params));
	}

	distinct(): this {
		return this.withBuilder(this.builder.distinct());
	}

	join(
		table: string,
		left: string,
		operator: CompareOperator,
		right: string,
	): this {
		return this.withBuilder(
			this.builder.join(table, left, operator, right),
		);
	}

	leftJoin(
		table: string,
		left: string,
		operator: CompareOperator,
		right: string,
	): this {
		return this.withBuilder(
			this.builder.leftJoin(table, left, operator, right),
		);
	}

	rightJoin(
		table: string,
		left: string,
		operator: CompareOperator,
		right: string,
	): this {
		return this.withBuilder(
			this.builder.rightJoin(table, left, operator, right),
		);
	}

	groupBy(...columns: ColumnRef<M>[]): this {
		return this.withBuilder(this.builder.groupBy(...columns));
	}

	having(group: ModelGroup<M, R>): this {
		return this.withBuilder(
			this.builder.having(
				conditions =>
					group(
						new ModelConditions<M, R>(this.modelClass, conditions),
					).untyped,
			),
		);
	}

	havingRaw(sql: string, params: readonly Value[] = []): this {
		return this.withBuilder(this.builder.havingRaw(sql, params));
	}

	orderBy(column: ColumnRef<M>, direction: Direction = 'asc'): this {
		return this.withBuilder(this.builder.orderBy(column, direction));
	}

	/** `reads` names what the fragment reads, so a live query asks again only when that changes. */
	orderByRaw(
		sql: string,
		params: readonly Value[] = [],
		options?: RawOptions<M>,
	): this {
		return this.withBuilder(
			this.builder.orderByRaw(sql, params, rawReads(options)),
		);
	}

	limit(limit: number | null): this {
		return this.withBuilder(this.builder.limit(limit));
	}

	offset(offset: number | null): this {
		return this.withBuilder(this.builder.offset(offset));
	}

	with(
		// An object, so a stray name is not taken for an empty set of constraints.
		...relations: (RelationPath<R> | (EagerConstraints<R> & object))[]
	): this {
		const eager = new Map(this.eager);

		for (const relation of relations) {
			if (Array.isArray(relation)) {
				throw new QueryError(
					'[orm] with() takes relation names, not an array of them: spread it, as in with(...names).',
				);
			}
			if (typeof relation === 'string') {
				// A bare path keeps a constraint given for it earlier.
				eager.set(relation, eager.get(relation));
				continue;
			}
			for (const [path, constraint] of Object.entries(relation) as [
				string,
				EagerConstraint | undefined,
			][]) {
				eager.set(path, constraint ?? eager.get(path));
			}
		}

		return this.derived({ eager });
	}

	/** Loads each row in `languages` too, for `row.in('fr')` to give: one statement per language. */
	withLanguages(...languages: string[]): this {
		return this.derived({
			languages: [...new Set([...this.languages, ...languages])],
		});
	}

	// reads

	/**
	 * The matching rows as a collection that stays correct after every commit. Read under a
	 * transaction, the collection is a plain snapshot: what it holds may never be committed.
	 */
	async get(tx?: Transaction): Promise<Collection<M>> {
		if (tx) return new Collection(await this.toArray(tx));
		if (this.asksLanguages) await this.assertLanguages();

		const { builder } = this;
		// Read without its key, a row is a copy no write reaches: every write asks for them again.
		const keyed = this.selectsKey();
		// Read and registered between two commits, so none lands unseen in between.
		return LiveRegistry.of(this.modelClass.database).shared(
			async () =>
				new LiveCollection<M>(
					{
						modelClass: this.modelClass,
						fetch: () => this.getArray(undefined, true),
						decidingColumns: keyed
							? builder.decidingColumns()
							: null,
						also: this.also(),
						bounded: builder.hasLimitOrOffset || !keyed,
						shifts: builder.skipsRows,
						// A row that joins without a query lacks what a raw selection computes.
						judge:
							keyed && builder.selectedColumns()
								? this.judge()
								: undefined,
					},
					await this.getArray(),
				),
		);
	}

	liveCount(): Promise<LiveValue<number>> {
		return this.live(query => query.count(), null, {
			moved: (count, kind) =>
				kind === 'created' ? count + 1 : count - 1,
		});
	}

	liveSum(column: NumericKey<M>): Promise<LiveValue<number>> {
		return this.live(query => query.sum(column), column);
	}

	liveAvg(column: NumericKey<M>): Promise<LiveValue<number | null>> {
		return this.live(query => query.avg(column), column);
	}

	liveMin<K extends ColumnKey<M>>(
		column: K,
	): Promise<LiveValue<ColumnsOf<M>[K] | null>> {
		return this.live(query => query.min(column), column, {
			same: (a, b) => this.table.column(column).same(a, b),
		});
	}

	liveMax<K extends ColumnKey<M>>(
		column: K,
	): Promise<LiveValue<ColumnsOf<M>[K] | null>> {
		return this.live(query => query.max(column), column, {
			same: (a, b) => this.table.column(column).same(a, b),
		});
	}

	private async live<T>(
		read: (query: this) => Promise<T>,
		column: string | null,
		options: Pick<ValueSource<T>, 'moved' | 'same'> = {},
	): Promise<LiveValue<T>> {
		if (this.asksLanguages) await this.assertLanguages();
		const { builder } = this;
		const filter = builder.filterColumns();
		const followed = this.derived({ isFollowed: true });
		return LiveRegistry.of(this.modelClass.database).shared(
			async () =>
				new LiveValue<T>(
					{
						...options,
						modelClass: this.modelClass,
						fetch: () => read(followed),
						decidingColumns:
							filter === null || column === null
								? filter
								: [...filter, column],
						also: this.also(),
						matches: row => {
							const truth = builder.judge(this.cells(row as M));
							return truth === undefined
								? undefined
								: truth === true;
						},
					},
					await read(followed),
				),
		);
	}

	private also(): Decider[] {
		return this.builder.others() as Decider[];
	}

	private judge(): Judge<M> {
		const { builder, eager, languages, modelClass } = this;
		const shown = this.shownColumns();
		return {
			isWhole: row => {
				const values = row.$attributes.all();
				return shown.every(column => column in values);
			},
			matches: row => {
				const truth = builder.judge(this.cells(row));
				return truth === undefined ? undefined : truth === true;
			},
			ordered: builder.isOrdered,
			order: (a, b) => builder.order(this.cells(a), this.cells(b)),
			load: async rows => {
				await new EagerLoader(eager, undefined, 'kept').load(
					rows,
					modelClass,
				);
				await new VersionLoader(languages, undefined, 'kept').load(
					rows,
					modelClass,
				);
			},
		};
	}

	/** The columns of its own each row is read with. */
	private shownColumns(): string[] {
		const { builder, table } = this;
		const columns = [...table.columns.keys()];
		return !builder.hasSelection ||
			builder.selects('*') ||
			builder.selects(`${table.name}.*`)
			? columns
			: columns.filter(column =>
					builder.selects(this.ofThisTable(column)),
				);
	}

	private cells(model: M): CellReader {
		const prefix = `${this.table.name}.`;
		return column => {
			const name = column.startsWith(prefix)
				? column.slice(prefix.length)
				: column;
			return this.table.has(name)
				? model.$attributes.cell(this.table.shownAs(name))
				: undefined;
		};
	}

	/** @internal The matching rows as a plain array that does not follow the database, for the ORM's own reads. */
	async getArray(tx?: Transaction, keepLoaded = false): Promise<M[]> {
		this.assertUngrouped('get');
		this.assertOwnColumns();
		this.assertCurrent();
		const models = await new Hydrator(
			this.modelClass,
			this.generation,
			tx,
		).hydrate(this.send(this.rowsOfModel(), tx));

		const held = keepLoaded ? 'kept' : 'anew';
		await new EagerLoader(this.eager, tx, held).load(
			models,
			this.modelClass,
		);
		await new VersionLoader(this.languages, tx, held).load(
			models,
			this.modelClass,
		);
		return models;
	}

	async toArray(tx?: Transaction): Promise<M[]> {
		if (this.asksLanguages) await this.assertLanguages(tx);
		return this.getArray(tx);
	}

	async first(tx?: Transaction): Promise<M | null> {
		const [first] = await this.atMostOne().toArray(tx);
		return first ?? null;
	}

	async firstOrFail(tx?: Transaction): Promise<M> {
		const found = await this.first(tx);
		if (found === null) {
			throw new ModelNotFoundError(
				this.modelClass.name,
				'matches the query',
			);
		}
		return found;
	}

	/** A row is keyed by column name, so of two columns sharing one the last is kept. */
	async rows<T = Row>(tx?: Transaction): Promise<T[]> {
		return (await this.run(this.builder, tx)) as unknown as T[];
	}

	async exists(tx?: Transaction): Promise<boolean> {
		// The selection stays: a HAVING may name one of its aliases.
		// So does a distinct query's own, since `1` makes one row of them all, which an offset skips.
		const selected =
			this.builder.hasSelection || this.builder.isDistinct
				? this.rowsOfModel()
				: this.builder.selectRaw('1');
		const rows = await this.run(selected.unordered().atMost(1), tx);
		return rows.length > 0;
	}

	async count(tx?: Transaction): Promise<number> {
		return Number((await this.aggregate('count', '*', tx)) ?? 0);
	}

	/** Zero when nothing matches, as an empty sum is. */
	async sum(column: NumericKey<M>, tx?: Transaction): Promise<number> {
		return Number((await this.aggregate('sum', column, tx)) ?? 0);
	}

	async avg(column: NumericKey<M>, tx?: Transaction): Promise<number | null> {
		const value = await this.aggregate('avg', column, tx);
		return value === null ? null : Number(value);
	}

	/** Read as the column reads, so a date column returns a Date. */
	async min<K extends ColumnKey<M>>(
		column: K,
		tx?: Transaction,
	): Promise<ColumnsOf<M>[K] | null> {
		return this.table
			.column(column)
			.decode(await this.aggregate('min', column, tx)) as
			ColumnsOf<M>[K] | null;
	}

	async max<K extends ColumnKey<M>>(
		column: K,
		tx?: Transaction,
	): Promise<ColumnsOf<M>[K] | null> {
		return this.table
			.column(column)
			.decode(await this.aggregate('max', column, tx)) as
			ColumnsOf<M>[K] | null;
	}

	async pluck<K extends ColumnKey<M>>(
		column: K,
		tx?: Transaction,
	): Promise<ColumnsOf<M>[K][]> {
		// Added to the selection, which an ORDER BY or HAVING may name, rather than replacing it,
		// unless the selection computes a value under that name, which is then the one asked for.
		const { builder } = this;
		const computed = builder.computed(column);
		const rows = await this.run(
			!builder.hasSelection
				? builder.select(this.ofThisTable(column))
				: computed !== null
					? builder
					: this.including([column]).builder,
			tx,
		);
		const type = this.table.column(column);
		return rows.map(
			row => type.decode(row[computed ?? column]) as ColumnsOf<M>[K],
		);
	}

	async value<K extends ColumnKey<M>>(
		column: K,
		tx?: Transaction,
	): Promise<ColumnsOf<M>[K] | null> {
		const [first] = await this.atMostOne().pluck(column, tx);
		return first ?? null;
	}

	/** Pages count from 1. The page is a live collection: a row that moves onto it appears. */
	async paginate(
		page = 1,
		perPage = 20,
		tx?: Transaction,
	): Promise<{ data: Collection<M>; total: number }> {
		for (const [name, value] of [
			['page', page],
			['perPage', perPage],
		] as const) {
			if (!Number.isInteger(value) || value < 1) {
				throw new QueryError(
					`[orm] paginate() takes a ${name} of 1 or more, got ${JSON.stringify(value)}.`,
				);
			}
		}
		if (this.builder.isDistinct) {
			throw new OrmError(
				'[orm] paginate() cannot count the rows of a distinct query. Page it with ' +
					'limit() and offset(), and count the distinct rows another way.',
			);
		}
		const total = await this.count(tx);
		const data = await this.limit(perPage)
			.offset((page - 1) * perPage)
			.get(tx);
		return { data, total };
	}

	// writes

	async update(patch: UpdatePatch<M>, tx?: Transaction): Promise<number> {
		this.assertCurrent();
		if (this.asksLanguages) await this.assertLanguages(tx);
		return new QueryWriter(this).update(patch, tx);
	}

	async delete(tx?: Transaction): Promise<number> {
		this.assertCurrent();
		if (this.asksLanguages) await this.assertLanguages(tx);
		return new QueryWriter(this).delete(tx);
	}

	// internals

	protected get table(): Table {
		return this.modelClass.table;
	}

	protected get conditions(): Conditions {
		return this.builder.conditions;
	}

	protected withConditions(conditions: Conditions): this {
		return this.withBuilder(this.builder.matching(conditions));
	}

	private withBuilder(builder: SelectBuilder): this {
		return this.derived({ builder });
	}

	private derived({
		builder = this.builder,
		eager = this.eager,
		languages = this.languages,
		isFollowed = this.isFollowed,
	}: {
		builder?: SelectBuilder;
		eager?: EagerPaths;
		languages?: readonly string[];
		isFollowed?: boolean;
	}): this {
		return new ModelQuery<M, R>(
			this.modelClass,
			builder,
			eager,
			this.generation,
			languages,
			isFollowed,
		) as this;
	}

	/** @internal */
	grouped(): this {
		const { conditions } = this.builder;
		if (conditions.isEmpty) return this;
		return this.withConditions(Conditions.none.where(() => conditions));
	}

	/** @internal Adds nothing when no selection was made, since every column is read. */
	including(columns: readonly string[]): this {
		if (!this.builder.hasSelection) return this;

		const missing = columns
			.map(column => this.ofThisTable(column))
			.filter(column => !this.builder.selects(column));
		return missing.length === 0
			? this
			: this.withBuilder(this.builder.select(...missing));
	}

	/** @internal Also drops distinct, and the relations and languages to load. */
	withoutSelection(): this {
		return this.derived({
			builder: this.builder.selectNothing().distinct(false),
			eager: new Map(),
			languages: [],
		});
	}

	/** A model shows its row to the whole page, and saves by it. */
	private assertOwnColumns(): void {
		const selected = this.builder.imposed([...this.table.columns.keys()]);
		if (selected === null) return;

		const { name } = this.modelClass;
		throw new QueryError(
			`[orm] Selecting '${selected}' would put another value in a column of ${name}. Give it ` +
				"a name of its own, as selectRaw('posts.id AS post_id') does, or read the rows with rows().",
		);
	}

	/** @internal */
	assertUngrouped(method: string): void {
		if (this.builder.isGrouped) {
			throw new OrmError(
				`[orm] ${method}() is unavailable on a grouped query, whose rows are not ` +
					`${this.modelClass.name} rows. Read them with rows().`,
			);
		}
	}

	private atMostOne(): this {
		return this.withBuilder(this.builder.atMost(1));
	}

	private async run(
		statement: StatementSource,
		tx?: Transaction,
	): Promise<Row[]> {
		if (this.asksLanguages) await this.assertLanguages(tx);
		return this.send(statement, tx);
	}

	private async send(
		statement: StatementSource,
		tx?: Transaction,
	): Promise<Row[]> {
		this.assertCurrent();
		return (await this.modelClass.database.run(statement, tx)).rows;
	}

	/** Whether it names a language not yet looked for: to load the rows in, or in a condition. */
	private get asksLanguages(): boolean {
		return (
			!this.isFollowed &&
			(this.languages.length > 0 || this.states().length > 0)
		);
	}

	/** The conditions on translations, those of the queries within it too. */
	private states(): StateCondition[] {
		return this.builder
			.others()
			.filter(other => other instanceof StateCondition);
	}

	/**
	 * Opens the file, whose names those conditions are written with, and refuses a language it has
	 * not, before anything is read. Rows read again for a value that follows them go without a
	 * language removed since: the write that has them read stands.
	 */
	private async assertLanguages(tx?: Transaction): Promise<void> {
		this.assertCurrent();
		await VersionLoader.assertLoadable(this.modelClass, this.languages, tx);
		for (const state of this.states()) await state.assertAskable(tx);
	}

	private assertCurrent(): void {
		if (this.generation === this.modelClass.$generation) return;
		throw new OrmError(
			`[orm] This ${this.modelClass.name} query was built against a database that is ` +
				'no longer connected, so running it now would reach the one that is. ' +
				'Build it again from the database in use.',
		);
	}

	/** Written with the table's name, so a join, added before or after, cannot make it ambiguous. */
	private ofThisTable(column: string): string {
		return this.table.qualified(column);
	}

	/** @internal Whether each row read is the shared instance of its row. */
	selectsKey(): boolean {
		const { builder } = this;
		return (
			!builder.hasSelection ||
			builder.selects('*') ||
			builder.selects(`${this.table.name}.*`) ||
			this.table.primaryKey.columns.every(column =>
				builder.selects(this.ofThisTable(column)),
			)
		);
	}

	/** With a join and no chosen columns, only this table's columns make a model. */
	private rowsOfModel(): SelectBuilder {
		return this.builder.hasSelection || !this.builder.hasJoins
			? this.builder
			: this.builder.select(`${this.table.name}.*`);
	}

	/** Order, limit and offset do not apply to an aggregate. */
	private async aggregate(
		fn: AggregateFunction,
		column: string,
		tx?: Transaction,
	): Promise<StoredValue> {
		this.assertUngrouped(fn);
		if (this.builder.isDistinct) {
			throw new OrmError(
				`[orm] ${fn}() is unavailable on a distinct query: it would aggregate every ` +
					'row, not the distinct ones. Read them with rows() and aggregate those.',
			);
		}

		const rows = await this.run(
			this.builder
				.selectNothing()
				.selectAggregate(fn, this.ofThisTable(column), 'aggregate')
				.unordered()
				.limit(null)
				.offset(null),
			tx,
		);
		return rows[0]?.aggregate ?? null;
	}
}

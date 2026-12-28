import type { Database } from '../database/database';
import { Transaction } from '../database/transaction';
import { ModelNotFoundError, OrmError } from '../errors';
import { DraftReaders } from './draft-readers';
import { ModelSignals } from './signals';
import { StandIns } from './stand-ins';
import {
	EventRegistry,
	IN_WRITE,
	INSERT_VERBS,
	type EventHandler,
	type ModelEvent,
	type ModelEvents,
} from '../events/events';
import type { Collection } from '../query/collection.svelte';
import { ModelQuery } from '../query/model-query';
import { readingOf, type Reading } from '../query/reads';
import { BelongsTo, type BelongsToKeys } from '../relations/belongs-to';
import {
	BelongsToMany,
	type BelongsToManyKeys,
} from '../relations/belongs-to-many';
import {
	HasMany,
	HasOne,
	MorphMany,
	type HasKeys,
	type MorphManyKeys,
} from '../relations/has';
import { DeleteRules } from '../relations/delete-rules';
import type { Related } from '../relations/keyed-relation';
import { MorphTo, type MorphToKeys } from '../relations/morph-to';
import type { AnyRelations } from '../relations/paths';
import type { AnyRelation } from '../relations/relation';
import type { Column } from '../schema/column';
import { Table, type TableDefinition } from '../schema/table';
import { SelectBuilder } from '../sql/select';
import type { LanguageSource } from '../translate/language-source';
import {
	requireTranslated,
	type TranslatedColumn,
	type TranslationState,
} from '../translate/layout';
import { LoadedVersions } from '../translate/loaded-versions';
import { refuseRelation, requireVersion } from '../translate/refusals';
import { VersionLoader } from '../translate/version-loader';
import { ModelDelete } from '../write/model-delete';
import { ModelInsert, type InsertOrIgnoreOptions } from '../write/model-insert';
import { ModelUpdate } from '../write/model-update';
import { FreshModels } from '../write/fresh-models';
import {
	RelationWriter,
	type RelationMember,
	type SyncOptions,
	type SyncResult,
} from '../write/relation-writer';
import { RowFinder } from '../write/row-finder';
import { SecondInstances } from '../write/second-instances';
import { TextConfirmation } from '../write/text-confirmation';
import { VersionWrites } from '../write/version-writes';
import { WriteLifecycle } from '../write/write-lifecycle';
import { Accessors } from './accessors';
import { Attributes, type Checkpoint } from './attributes';
import { Drafts } from './draft';
import { IdentityMap } from './identity-map';
import { LoadedRelations } from '../relations/loaded-relations';
import { ConnectedModels } from '../history/connected-models';
import type {
	Changes,
	ColumnKey,
	Draft,
	HeadOf,
	PrimaryKeyOf,
	LoadPath,
	ModelClass,
	ModelRef,
	ModelSchema,
	Mutators,
	Patch,
	RelatedOf,
	SchemaInstance,
	TimestampsOption,
	ToManyKey,
} from './types';

abstract class BaseModel {
	/** @internal */
	static $default: Database | null = null;

	/** @internal Counts `Model.connect` calls; an instance or query made under an earlier count is stale. */
	static $generation = 0;

	/**
	 * Gives every model `database`. Models and queries made before are refused from now on, and
	 * what lived with the database connected before ends.
	 */
	static connect(database: Database): void {
		this.assertEveryModel('connect(database)');
		BaseModel.switchTo(database);
	}

	/** Closes the database the models are connected to, and leaves them with none. */
	static async disconnect(): Promise<void> {
		this.assertEveryModel('disconnect()');
		const database = BaseModel.$default;
		BaseModel.switchTo(null);
		await database?.close();
	}

	private static assertEveryModel(call: string): void {
		if (this === BaseModel) return;
		throw new OrmError(
			`[orm] ${this.name}.${call} would act on every model: all of them share one ` +
				`database. Call Model.${call}.`,
		);
	}

	private static switchTo(database: Database | null): void {
		const previous = BaseModel.$default;
		if (previous === database) return;
		BaseModel.$default = database;
		BaseModel.$generation++;
		if (database) {
			database.$checkBeforeUse((send, recorded) =>
				DeleteRules.check(database, send, recorded),
			);
			database.history.$connect(new ConnectedModels(database));
			database.languages.$connect(new VersionWrites(database));
		}
		if (previous) IdentityMap.of(previous).unpin();
		previous?.left();
	}

	declare static readonly schema?: ModelSchema;

	static relations: {} = {};

	private static readonly eventRegistries = new WeakMap<
		object,
		EventRegistry
	>();
	declare static readonly events?: ModelEvents<any, any>;

	declare static readonly mutators?: Mutators<any>;

	/** New models whose INSERT `save()` is running, and a promise that settles when it is done. */
	private static readonly inserting = new WeakMap<Model, Promise<void>>();

	// declaring

	static define<
		const C extends Record<string, Column<any, boolean>>,
		const T extends TimestampsOption = false,
	>(definition: TableDefinition<C> & { timestamps?: T }): ModelSchema<C, T> {
		for (const column of Object.keys(definition.columns)) {
			Accessors.assertFree(
				column,
				BaseModel.prototype,
				`Table ${definition.table}`,
			);
		}
		const table = new Table(definition, this.name);

		if (this === BaseModel) {
			throw new OrmError(
				`[orm] Table ${definition.table} is defined on Model itself. Define it inside ` +
					'its model class: static readonly schema = this.define({ … }).',
			);
		}
		Accessors.columns(this as unknown as ModelRef, table);
		Object.defineProperty(this, 'table', { value: table });
		DeleteRules.register(this as unknown as ModelClass);
		return definition;
	}

	/** Mutators typed by this class's columns: `static readonly mutators = this.mutate({ … })`. */
	static mutate<M extends Model>(
		this: abstract new () => M,
		mutators: Mutators<M>,
	): Mutators<M> {
		return mutators;
	}

	/**
	 * This model with the columns whose change decides a value, for `reads`: a commit that only
	 * updated its rows in other columns is passed over. A model over a view is named alone.
	 */
	static reading<M extends Model>(
		this: ModelRef<M>,
		...columns: ColumnKey<M>[]
	): Reading<M> {
		return readingOf(this, columns, false);
	}

	/**
	 * As `reading`, where rows of this model that come and go decide nothing: for one reached
	 * only through a row of another model in `reads` that points at it.
	 */
	static updating<M extends Model>(
		this: ModelRef<M>,
		...columns: ColumnKey<M>[]
	): Reading<M> {
		return readingOf(this, columns, true);
	}

	/** Set on the class by `define`; a subclass of a model shares its parent's. */
	static get table(): Table {
		throw new OrmError(
			`[orm] ${this.name} has no schema. Declare static readonly schema = ` +
				'this.define({ table, columns }), before its other statics.',
		);
	}

	static get database(): Database {
		const database = BaseModel.$default;
		if (!database) {
			throw new OrmError(
				`[orm] ${this.name} has no database. Call Model.connect(database) first.`,
			);
		}
		return database;
	}

	/** @internal The language its rows are read in; null for a model itself, whose rows are in the main one. */
	static readonly $language: LanguageSource | null = null;

	/** @internal */
	static get $events(): EventRegistry {
		let events = BaseModel.eventRegistries.get(this);
		if (!events) {
			events = new EventRegistry(this);
			BaseModel.eventRegistries.set(this, events);
		}
		return events;
	}

	/** @internal The relation this class declares as `name`. Own keys only, so `toString` is not a relation. */
	static $relation(name: string): AnyRelation {
		const relations = this.relations as Readonly<
			Record<string, AnyRelation>
		>;
		if (!Object.hasOwn(relations, name)) {
			throw new OrmError(
				`[orm] ${this.name} declares no relation named '${name}'.`,
			);
		}
		return relations[name]!;
	}

	// reading

	static query<M extends Model, R = AnyRelations>(
		this: ModelClass<M> & { readonly relations: R },
	): ModelQuery<M, R> {
		return new ModelQuery<M, R>(
			this,
			SelectBuilder.from(this.table.name, this.$language),
			new Map(),
			this.$generation,
		);
	}

	/** A composite key takes its values as an array, in declaration order. */
	static async find<M extends Model>(
		this: ModelClass<M>,
		primaryKey: PrimaryKeyOf<M>,
		tx?: Transaction,
	): Promise<M | null> {
		return this.query().whereKey(primaryKey).first(tx);
	}

	static async findOrFail<M extends Model>(
		this: ModelClass<M>,
		primaryKey: PrimaryKeyOf<M>,
		tx?: Transaction,
	): Promise<M> {
		const found = await this.query().whereKey(primaryKey).first(tx);
		if (found !== null) return found;

		const values = Array.isArray(primaryKey) ? primaryKey : [primaryKey];
		const detail = this.table.primaryKey.columns
			.map((column, i) => `${column} = ${JSON.stringify(values[i])}`)
			.join(', ');
		throw new ModelNotFoundError(this.name, `with ${detail}`);
	}

	static all<M extends Model>(
		this: ModelClass<M>,
		tx?: Transaction,
	): Promise<Collection<M>> {
		return this.query().get(tx);
	}

	// writing

	static create<M extends Model>(
		this: ModelClass<M>,
		data: NoInfer<Patch<M>>,
		tx?: Transaction,
	): Promise<M> {
		return FreshModels.around(this, fresh =>
			fresh.make().fill(data).save(tx),
		);
	}

	/** Each returned model carries its key, in the order given. */
	static createMany<M extends Model>(
		this: ModelClass<M>,
		rows: readonly NoInfer<Patch<M>>[],
		tx?: Transaction,
	): Promise<M[]> {
		return FreshModels.around(this, async fresh =>
			new ModelInsert(this).write(
				rows.map(row => fresh.make().fill(row)),
				tx,
			),
		);
	}

	static createManyOrIgnore<M extends Model>(
		this: ModelClass<M>,
		rows: readonly NoInfer<Patch<M>>[],
		options: InsertOrIgnoreOptions<ColumnKey<M>> = {},
		tx?: Transaction,
	): Promise<M[]> {
		return FreshModels.around(this, async fresh =>
			new ModelInsert(this, options).write(
				rows.map(row => fresh.make().fill(row)),
				tx,
			),
		);
	}

	static updateMany<M extends Model>(
		this: ModelClass<M>,
		models: readonly M[],
		tx?: Transaction,
	): Promise<M[]> {
		// Every model given, the ones with nothing to write included.
		return new ModelUpdate(this).write(models, tx, () => [...models]);
	}

	static deleteMany<M extends Model>(
		this: ModelClass<M>,
		models: readonly M[],
		tx?: Transaction,
	): Promise<number> {
		return new ModelDelete(this).write(
			models,
			tx,
			removed => removed.length,
		);
	}

	static firstOrCreate<M extends Model>(
		this: ModelClass<M>,
		attributes: NoInfer<Patch<M>>,
		values: NoInfer<Patch<M>> = {} as Patch<M>,
		tx?: Transaction,
	): Promise<M> {
		return new RowFinder(this, attributes).firstOrCreate(values, tx);
	}

	static updateOrCreate<M extends Model>(
		this: ModelClass<M>,
		attributes: NoInfer<Patch<M>>,
		values: NoInfer<Patch<M>>,
		tx?: Transaction,
	): Promise<M> {
		return new RowFinder(this, attributes).updateOrCreate(values, tx);
	}

	/** Every instance with unsaved edits, of any model; what to ask before closing the database. */
	static unsaved(): Model[] {
		return IdentityMap.of(this.database).unsaved();
	}

	// events

	/**
	 * Replaces this class's handler for `event`; null removes it, and the one `events`
	 * declares applies again. On `Model` it runs for every model, before the model's own.
	 */
	static registerEvent<
		M extends Model,
		E extends ModelEvent,
		S extends object = {},
	>(
		this: abstract new () => M,
		event: E,
		handler: EventHandler<M, E, S> | null,
	): void {
		(this as unknown as typeof BaseModel).$events.register(
			event,
			handler as never,
		);
	}

	// relations

	static hasOne<RC extends ModelRef<any>>(
		related: Related<RC>,
		keys: HasKeys,
	): HasOne<InstanceType<RC>, RC> {
		return new HasOne(this as unknown as ModelRef, related, keys);
	}

	static hasMany<RC extends ModelRef<any>>(
		related: Related<RC>,
		keys: HasKeys,
	): HasMany<InstanceType<RC>, RC> {
		return new HasMany(this as unknown as ModelRef, related, keys);
	}

	static belongsTo<RC extends ModelRef<any>>(
		related: Related<RC>,
		keys: BelongsToKeys,
	): BelongsTo<InstanceType<RC>, RC> {
		return new BelongsTo(this as unknown as ModelRef, related, keys);
	}

	static belongsToMany<RC extends ModelRef<any>>(
		related: Related<RC>,
		keys: BelongsToManyKeys,
	): BelongsToMany<InstanceType<RC>, RC> {
		return new BelongsToMany(this as unknown as ModelRef, related, keys);
	}

	static morphMany<RC extends ModelRef<any>>(
		related: Related<RC>,
		keys: MorphManyKeys,
	): MorphMany<InstanceType<RC>, RC> {
		return new MorphMany(this as unknown as ModelRef, related, keys);
	}

	static morphTo<R extends Model = Model>(keys: MorphToKeys): MorphTo<R> {
		return new MorphTo<R>(this as unknown as ModelRef, keys);
	}

	// instances

	/** @internal */
	declare readonly $attributes: Attributes;

	/** @internal */
	declare readonly $relations: LoadedRelations;

	/** @internal */
	declare readonly $versions: LoadedVersions;

	/** @internal */
	declare $exists: boolean;

	/** @internal The transaction that made `$exists` what it is, whose rollback takes it back. */
	declare $standsBy: Transaction | null;

	/** @internal The `Model.connect()` count this instance belongs to; a read sets its query's. */
	declare $generation: number;

	/** @internal The transaction this instance was read in, whose uncommitted rows it may show; null for a shared instance. */
	declare $scope: Transaction | null;

	/** @internal The draft, once asked for. */
	declare $draft: Model | null;

	/** @internal Set once nobody holds it: see `$abandon`. */
	declare $isAbandoned: boolean;

	/** @internal What a read of the row depends on. */
	declare readonly $signals: ModelSignals;

	constructor() {
		const modelClass = new.target as unknown as ModelClass;

		// Not enumerable, so an instance shows no own keys; configurable for `StandIns`.
		Object.defineProperties(this, {
			$attributes: {
				value: new Attributes(modelClass.table, modelClass.name),
				configurable: true,
			},
			$relations: {
				value: new LoadedRelations(this),
				configurable: true,
			},
			$versions: {
				value: new LoadedVersions(this),
				configurable: true,
			},
			$exists: { value: false, writable: true, configurable: true },
			$standsBy: { value: null, writable: true, configurable: true },
			$generation: {
				value: BaseModel.$generation,
				writable: true,
				configurable: true,
			},
			$scope: { value: null, writable: true, configurable: true },
			$draft: { value: null, writable: true, configurable: true },
			$isAbandoned: {
				value: false,
				writable: true,
				configurable: true,
			},
			$signals: { value: new ModelSignals(), configurable: true },
		});

		Accessors.prepare(modelClass, BaseModel.prototype);
	}

	get exists(): boolean {
		this.$signals.readExists();
		return this.$exists;
	}

	/** The language it shows its texts in: the database's main one, but for a version of a row; null where the database has none. */
	get language(): string | null {
		const { $language } = this.constructor as unknown as ModelClass;
		return $language
			? $language.code
			: (BaseModel.$default?.languages.main ?? null);
	}

	/**
	 * The row in `language`, as `withLanguages` on its query or `loadLanguages` loaded it; the
	 * model itself for the language it is in. A text with no translation shows the base text.
	 */
	in(language: string): this {
		this.$assertReadable();
		if (language === this.language) return this;
		return this.$versions.read(language) as this;
	}

	/** Loads the row in `languages`, for `in` to give; reads again those it has. */
	async loadLanguages(
		...args: [Transaction | undefined, ...string[]] | string[]
	): Promise<void> {
		const { tx, names: languages } = BaseModel.handled(args);
		const modelClass = this.constructor as unknown as ModelClass<this>;
		this.$assertCurrent();
		this.$assertReadable();
		if (this.$scope && this.$scope !== tx) {
			throw new OrmError(
				`[orm] This ${modelClass.name} was read inside a transaction, so its languages are ` +
					"loaded with that transaction's handle: loadLanguages(tx, 'fr').",
			);
		}
		this.$assertStored('load the languages of');
		await VersionLoader.assertLoadable(modelClass, languages, tx);
		await new VersionLoader(languages, tx).load([this], modelClass);

		const isLoaded = (language: string) =>
			language === this.language ||
			this.$versions.get(language) !== undefined;
		if (!languages.every(isLoaded)) throw this.$goneError();
	}

	/** Of a version of the row, whether it has a translation of `column`, made from the base text as it is now. */
	state(column: ColumnKey<this>): TranslationState {
		return this.$ofTranslation(column, 'state') as TranslationState;
	}

	/** Of a version of the row, the base text its translation of `column` was made from; null where it has none. */
	madeFrom(column: ColumnKey<this>): string | null {
		return this.$ofTranslation(column, 'from') as string | null;
	}

	/** @internal */
	$ofTranslation(
		column: string,
		what: keyof Pick<TranslatedColumn, 'state' | 'from'>,
	): unknown {
		this.$assertReadable();
		const held = this.$translated(column)[what];
		this.$signals.readColumn(held);
		return this.$attributes.committedValue(held);
	}

	/** @internal The names a version holds its translation of `column` under. */
	$translated(column: string): TranslatedColumn {
		const modelClass = this.constructor as unknown as ModelClass;
		const { layout } = requireVersion(modelClass, column);
		return requireTranslated(layout, modelClass, column);
	}

	/**
	 * Of a version of the row, says its translation of `column` is right for the base text as it is
	 * now. Where it has none, the words of the base text become it. No event runs.
	 */
	async confirm(column: ColumnKey<this>, tx?: Transaction): Promise<this> {
		await new TextConfirmation(this, column).ofVersion(tx);
		return this;
	}

	/** Of a version of the row, takes its translation of `column` away, as saving nothing does, and an unsaved edit of it. */
	async clear(column: ColumnKey<this>, tx?: Transaction): Promise<this> {
		this.$translated(column);
		this.$assertWritable(tx);
		this.$assertStored('update');
		const before = this.$attributes.pendingSnapshot();
		await this.update({ [column]: null } as Patch<this>, tx);
		// Typed since, it is another edit.
		if (!this.$attributes.pendingChangedSince(before).includes(column))
			this.$discard([column]);
		return this;
	}

	/** Says the translations of `column` in every language are right for the base text as it is now. A missing one stays missing. No event runs. */
	async confirmTranslations(
		column: ColumnKey<this>,
		tx?: Transaction,
	): Promise<this> {
		await new TextConfirmation(this, column).ofRow(tx);
		return this;
	}

	/** Whether the draft holds edits not yet saved. Depends on the edits and the row both: a save takes an edit without changing what the draft shows. */
	get isDirty(): boolean {
		this.$signals.readEdits();
		this.$signals.readRow();
		return this.$attributes.dirty().length > 0;
	}

	/**
	 * The row's one draft, shared by everyone editing it: reads show the pending values over
	 * the committed ones, and assignments record pending values. `save()` commits them.
	 */
	draft(): Draft<this> {
		return Drafts.of(this, BaseModel.prototype) as Draft<this>;
	}

	/** Drops pending edits: those columns, or every one. */
	discard(...columns: ColumnKey<this>[]): this {
		this.$discard(columns.length > 0 ? columns : undefined);
		return this;
	}

	hold(): () => void {
		return DraftReaders.hold(this);
	}

	$discard(columns?: readonly string[]): void {
		const before = this.$attributes.shownSnapshot();
		this.$attributes.discard(columns);
		this.$edited(this.$attributes.shownChangedSince(before));
	}

	/** @internal Nobody holds it: what its draft says is no unsaved edit, even when a rollback puts it back. */
	$abandon(): void {
		this.$discard();
		this.$isAbandoned = true;
	}

	/** @internal The other instance of this row a write in `tx` may have gone through: the transaction's own, or for that one the shared one. */
	$otherIn(tx: Transaction): Model | undefined {
		const signature = this.$attributes.persistedKeySignature();
		if (signature === null || !tx.ownsReads) return undefined;
		const modelClass = this.constructor as unknown as ModelClass;
		const other = IdentityMap.of(
			this.$scope ? modelClass.database : tx,
		).get(modelClass, signature);
		return other?.$exists ? other : undefined;
	}

	/** @internal What the row holds in `column` as far as `tx` knows. */
	$heldIn(tx: Transaction, column: string): unknown {
		const other = this.$otherIn(tx);
		if (!other) return this.$attributes.get(column);
		const own = this.$scope ? this : other;
		return this.$attributes.heldIn(
			tx,
			column,
			other.$attributes,
			own.$attributes,
		);
	}

	/** @internal Pins while dirty, and tells at once the columns the draft now shows differently. What a write saved or dropped is told with its commit. */
	$edited(columns: readonly string[]): void {
		this.$repin();
		if (columns.length > 0) this.$signals.edited(columns);
	}

	/**
	 * @internal A read that `began` then, in `tx`, found the row, which `isThere` still unless it
	 * left since; `isTold` for one written elsewhere. Whether the model shows something it did not.
	 */
	$refreshed(
		values: Readonly<Record<string, unknown>>,
		{
			tx,
			began,
			isThere = true,
			isTold,
		}: {
			tx?: Transaction;
			began?: number;
			isThere?: boolean;
			isTold?: boolean;
		} = {},
	): boolean {
		const columns = this.$attributes.refreshed(values, tx, began, isTold);
		const found = isThere && !this.$exists;
		if (found) {
			this.$stands(true, tx);
			this.$signals.created();
		}
		if (columns.length > 0) this.$signals.committed(columns);
		return found || columns.length > 0;
	}

	/** @internal The row is in the database, or is not, as `tx` left it when given. */
	$stands(exists: boolean, tx?: Transaction): void {
		this.$exists = exists;
		this.$standsBy = tx ?? null;
	}

	/** @internal Whether the database it was read from is the one connected, and open. */
	get $isConnected(): boolean {
		return (
			this.$generation === BaseModel.$generation &&
			BaseModel.$default?.isOpen === true
		);
	}

	/** @internal */
	$assertCurrent(): void {
		if (this.$generation === BaseModel.$generation) return;

		const { name } = this.constructor as unknown as ModelClass;
		throw new OrmError(
			`[orm] This ${name} was read from a database that is no longer connected, so it ` +
				'cannot be used with the one that is: its key names a row of the database it ' +
				'came from. Read it again from the database in use.',
		);
	}

	/** @internal Held by the map while it has unsaved edits, so a half-edited row is never collected. */
	$repin(): void {
		const database = BaseModel.$default;
		if (
			this.$scope ||
			this.$isAbandoned ||
			!database ||
			this.$generation !== BaseModel.$generation
		)
			return;
		IdentityMap.of(database).pin(this, this.$attributes.dirty().length > 0);
	}

	/**
	 * @internal The model as it is now, to put back if `tx` rolls back: its values and pending
	 * edits, whether it exists, and the key the identity map holds it under.
	 */
	$checkpoint(tx: Transaction): Checkpoint {
		const values = this.$attributes.checkpoint(tx);
		const [existed, by] = [this.$exists, this.$standsBy];
		// Taken now: by the rollback the models may read another database, or none.
		const map = IdentityMap.holding(this);
		return {
			sending: () => values.sending(),
			restore: () => {
				const signature = this.$attributes.persistedKeySignature();
				const before = this.$attributes.shownSnapshot();
				values.restore();
				if (this.$standsBy === tx)
					this.$stands(existed, by ?? undefined);
				// Gone meanwhile by another write, it has no row to save its edits on.
				else if (existed && !this.$exists) this.$attributes.discard();
				const second = map.moved(this, signature);
				this.$edited(this.$attributes.shownChangedSince(before));
				// The committed values a handle showed at once are back, with no commit to say so.
				const { table } = this.constructor as unknown as ModelClass;
				this.$signals.gone(table.columns.keys());
				// Read while the write had the row gone, or under another key.
				if (!second || this.$generation !== BaseModel.$generation)
					return;
				// Nothing outside follows a transaction's own instances.
				if (this.$scope) return () => second.$standFor(this);
				return () => SecondInstances.settle(this, second);
			},
		};
	}

	/** @internal A transaction's instance lives only inside it. */
	$assertReadable(): void {
		if (!this.$scope || this.$scope.isOpen) return;

		const { name } = this.constructor as unknown as ModelClass;
		throw new OrmError(
			`[orm] This ${name} was read inside a transaction that has ended, so it shows ` +
				'nothing now. Fetch it again, or hold the instance read outside the transaction.',
		);
	}

	/**
	 * @internal Refuses a model read before the last `Model.connect()`, one read in a transaction
	 * other than `tx`, and one whose class declares a field with a column's name.
	 */
	$assertWritable(tx?: Transaction): void {
		this.$assertCurrent();
		if (this.$scope && this.$scope !== tx) {
			const { name } = this.constructor as unknown as ModelClass;
			throw new OrmError(
				this.$scope.isOpen
					? `[orm] This ${name} was read inside a transaction, so it is written with that ` +
							"transaction's handle: save(tx), update(…, tx), delete(tx)."
					: `[orm] This ${name} was read inside a transaction that has ended, so it cannot ` +
							'be written. Read it again from the database.',
			);
		}
		Accessors.assertUnshadowed(this);
	}

	/** @internal From here on this instance answers for `model`, the one of the same row. */
	$standFor(model: Model): void {
		StandIns.make(this, model, BaseModel.prototype);
	}

	/** @internal Refuses a model that is not in the database, or was read without its key, which `action` needs to find its row. */
	$assertStored(action: 'update' | 'delete' | 'load the languages of'): void {
		const { name, table } = this.constructor as unknown as ModelClass;
		if (!this.$exists) {
			throw new OrmError(
				`[orm] Cannot ${action} a ${name} that is not in the database.`,
			);
		}
		if (this.$attributes.persistedKeySignature() === null) {
			throw new OrmError(
				`[orm] Cannot ${action} a ${name} without its primary key; ` +
					`it was selected without ${table.primaryKey.columns.join(', ')}.`,
			);
		}
	}

	getDirty(): string[] {
		this.$signals.readEdits();
		this.$signals.readRow();
		return this.$attributes.dirty();
	}

	/** The draft's unsaved edits, each column from its committed value to its pending one. */
	getPending(): Changes<this> {
		this.$signals.readEdits();
		this.$signals.readRow();
		return this.$attributes.pendingChanges() as Changes<this>;
	}

	/** Stages `data` on the draft through the mutators; columns `fillable`/`guarded` refuse and timestamps are skipped. */
	fill(data: Patch<this>): this {
		const { table } = this.constructor as unknown as ModelClass;
		for (const [column, value] of Object.entries(data)) {
			if (value === undefined || !table.fillable(column)) continue;
			Accessors.assign(this, column, value);
		}
		return this;
	}

	/**
	 * Writes `patch` now through the mutators, past the draft, whose edits stay pending. On a
	 * row never saved, `patch` is filled in and the row inserted.
	 */
	async update(patch: Patch<this>, tx?: Transaction): Promise<this> {
		const modelClass = this.constructor as unknown as ModelClass<this>;
		if (!this.$exists) {
			for (const [column, value] of Object.entries(patch)) {
				if (value !== undefined) Accessors.assign(this, column, value);
			}
			return this.save(tx);
		}

		const staged = Drafts.staged(this, patch);
		const values = Object.fromEntries(
			Object.entries(staged).filter(([column, value]) =>
				tx
					? !modelClass.table
							.column(column)
							.storesAs(value, this.$heldIn(tx, column))
					: this.$attributes.changes(column, value),
			),
		);
		if (Object.keys(values).length > 0) {
			await new ModelUpdate(modelClass, { values: () => values }).write(
				[this],
				tx,
			);
		}
		return this;
	}

	/**
	 * Inserts the model when it is new, updates it otherwise. With `columns`, only those pending
	 * edits are saved and the rest stay pending.
	 */
	save(
		...args:
			[Transaction | undefined, ...ColumnKey<this>[]] | ColumnKey<this>[]
	): Promise<this> {
		return DraftReaders.writing(() => this.saveNow(args));
	}

	/** What a call was given: names, and before them the handle of a transaction, if any. */
	private static handled<N extends string>(
		args: readonly (Transaction | N | undefined)[],
	): { tx: Transaction | undefined; names: N[] } {
		return {
			tx: args[0] instanceof Transaction ? args[0] : undefined,
			names: args.filter((arg): arg is N => typeof arg === 'string'),
		};
	}

	private async saveNow(
		args: readonly (Transaction | ColumnKey<this> | undefined)[],
	): Promise<this> {
		const { tx, names: columns } = BaseModel.handled(args);

		this.$assertWritable(tx);
		const modelClass = this.constructor as unknown as ModelClass<this>;
		const only = columns.length > 0 ? columns : undefined;
		const update = (on?: Transaction) =>
			new ModelUpdate(modelClass, { only }).write([this], on, () => this);

		// A second save of a new model waits for the first's INSERT, then updates. Not with
		// `:before`/`:after` handlers, which may be where it was called from: it checks below instead.
		const running = BaseModel.inserting.get(this);
		if (running && !modelClass.$events.has(INSERT_VERBS, IN_WRITE)) {
			await running;
			return this.save(tx, ...columns);
		}
		if (this.$exists) return update(tx);

		let settle!: () => void;
		const inserting = new Promise<void>(resolve => (settle = resolve));
		BaseModel.inserting.set(this, inserting);

		// Releases a save waiting on this INSERT, before the `:committed` handlers, which may save it.
		const inserted = () => {
			if (BaseModel.inserting.get(this) === inserting) {
				BaseModel.inserting.delete(this);
			}
			settle();
		};

		return WriteLifecycle.around(
			modelClass,
			'created',
			{ tx, models: [this], oneStatement: true },
			async lifecycle => {
				try {
					// A save that did not wait is inserted by the first one by now.
					if (this.$exists) return await update(lifecycle.tx);
					await new ModelInsert(modelClass).within(lifecycle, [this]);
					return this;
				} finally {
					inserted();
				}
			},
		).finally(inserted); // also when the write failed before its work began
	}

	/**
	 * False when nothing was deleted: the row was already missing, or a delete that has not
	 * finished yet is already removing it (an event handler deleting back what deleted it).
	 */
	delete(tx?: Transaction): Promise<boolean> {
		return new ModelDelete(
			this.constructor as unknown as ModelClass<this>,
		).write([this], tx, removed => removed.length > 0);
	}

	load<P extends LoadPath<this>>(
		path: P,
		tx?: Transaction,
	): Promise<this[HeadOf<P> & keyof this]> {
		try {
			this.$assertCurrent();
			refuseRelation(this.constructor as unknown as ModelClass, path);
		} catch (error) {
			return Promise.reject(error);
		}
		return this.$relations.load(path, tx) as Promise<
			this[HeadOf<P> & keyof this]
		>;
	}

	/**
	 * Also reads the versions loaded for it again, and reloads the loaded relations, or only
	 * `paths`, under the constraints they were loaded with.
	 */
	async refresh(
		paths?: readonly LoadPath<this>[],
		tx?: Transaction,
	): Promise<void> {
		this.$assertCurrent();
		const modelClass = this.constructor as unknown as ModelClass<this>;
		const signature = this.$attributes.persistedKeySignature();
		if (signature === null) {
			throw new OrmError(
				`[orm] Cannot refresh a ${modelClass.name} without its primary key.`,
			);
		}

		const map = IdentityMap.holding(this);
		const held = map.get(modelClass, signature);
		const fresh = await modelClass
			.query()
			.whereKey(this.$attributes.persistedKey() as PrimaryKeyOf<this>)
			.first(tx);
		if (!fresh) throw this.$goneError();

		// Read as itself, the shared instance already holds the fresh values.
		if (fresh !== this) {
			const checkpoint = tx && this.$checkpoint(tx);
			this.$refreshed(fresh.$attributes.all(), { tx });
			// What was read inside a transaction that rolls back was never committed.
			tx?.onRollback(() => checkpoint!.restore());
			// Deleted, its row was made again: one instance is held for it.
			if (!fresh.$scope && !this.$scope) {
				if (held) {
					this.$standFor(held);
				} else {
					map.register(this);
					fresh.$standFor(this);
				}
			}
		}
		await new VersionLoader(this.$versions.languages, tx).load(
			[this],
			modelClass,
		);
		await this.$relations.replay(this.$relations.recorded(paths), tx);
	}

	/** @internal */
	$goneError(): OrmError {
		const { name, table } = this.constructor as unknown as ModelClass;
		return new OrmError(
			`[orm] The ${name} with ${table.primaryKey.columns.join('/')} = ` +
				`${this.$attributes.persistedKey().join('/')} no longer exists.`,
		);
	}

	async sync<
		K extends ToManyKey<this>,
		const C extends ColumnKey<RelatedOf<this, K> & Model> = never,
	>(
		name: K,
		members: readonly RelationMember<RelatedOf<this, K> & Model, C>[],
		options: SyncOptions<C> = {},
		tx?: Transaction,
	): Promise<SyncResult> {
		return new RelationWriter<RelatedOf<this, K> & Model>(this, name).sync(
			members,
			options,
			tx,
		);
	}

	/** Copies of the column values; relations are left out. */
	toObject(): Record<string, unknown> {
		const { table } = this.constructor as unknown as ModelClass;
		this.$signals.readRow();
		return Object.fromEntries(
			Object.entries(table.shown(this.$attributes.all())).map(
				([column, value]) => [column, table.column(column).copy(value)],
			),
		);
	}

	toJSON(): Record<string, unknown> {
		return this.toObject();
	}
}

/**
 * A model class names its own schema: `class Post extends Model<typeof Post.schema>`.
 * The type argument exists for the types only; at runtime every model extends the same class.
 */
type ModelConstructor = Omit<typeof BaseModel, 'prototype'> & {
	readonly prototype: BaseModel;
} & (abstract new <S = {}>() => BaseModel & SchemaInstance<S>);

export type Model = BaseModel;
export const Model = BaseModel as unknown as ModelConstructor;

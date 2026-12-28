import { Clock } from '../database/clock';
import type { Database } from '../database/database';
import type { Transaction } from '../database/transaction';
import { AfterCommitError, OrmError, Unawaited } from '../errors';
import type { CommitHandler, EventVerb } from '../events/events';
import type { Checkpoint } from '../model/attributes';
import type { Model } from '../model/model';
import type { Changes, ModelClass, Written } from '../model/types';
import type { Entry, WriteKind } from '../query/live';
import { refuseVersions } from '../translate/refusals';
import { Settlement } from './settlement';
import { WriteHandlers } from './write-handlers';
import { WriteOrder } from './write-order';

/**
 * A model a write landed, and the change each column it wrote was. `finish` reloads the
 * model's loaded relations that depend on those columns: writing `post.author_id` reloads
 * `post.author`.
 */
export interface Landed<M> {
	model: M;
	changes: Changes<M>;
	/** The instance held for the row's new key until the write landed. */
	replaced?: Model;
}

/**
 * One write while it runs, and everything around its SQL: the transaction it runs in, if
 * any, its events, and what it hands to the settlement after the commit. `ModelInsert`,
 * `ModelUpdate` and `ModelDelete` each begin with `start` and, when rows landed, end with `finish`.
 */
export class WriteLifecycle<M extends Model> {
	private readonly queued: ReturnType<Settlement['queue']>[] = [];
	private readonly recorded: Entry[] = [];
	private readonly tracked = new Map<M, Checkpoint>();
	/** Handed to every handler of this write, and to no other write's. */
	private readonly shared: object = {};
	/** On `Clock`, when its statements went out. */
	private sentAt = 0;

	private constructor(
		private readonly modelClass: ModelClass<M>,
		private readonly kind: WriteKind,
		private readonly handlers: WriteHandlers,
		readonly tx: Transaction | undefined,
		private readonly settlement: Settlement,
		/** Tells that this write has the writer, for those of its models waiting behind it. */
		private readonly taken: () => void = () => {},
	) {}

	/**
	 * Runs `work`, one write of `models`: in a transaction of its own (a savepoint inside `tx`) when a
	 * `:before`/`:after` handler exists or it takes more than one statement; else in `tx`, or none.
	 */
	static async around<M extends Model, T>(
		modelClass: ModelClass<M>,
		kind: WriteKind,
		/** `oneStatement` as a function is asked only when no handler has already decided on a transaction. */
		options: {
			tx?: Transaction;
			models: readonly M[];
			oneStatement: boolean | (() => boolean);
			/** Left out, those of the kind of write. */
			handlers?: WriteHandlers;
		},
		work: (lifecycle: WriteLifecycle<M>) => Promise<T>,
	): Promise<T> {
		const {
			tx,
			models,
			oneStatement,
			handlers = WriteHandlers.of(modelClass, kind),
		} = options;
		if (modelClass.table.isView) {
			throw new OrmError(
				`[orm] ${modelClass.name} is read from a view, which SQLite computes from other ` +
					'tables, so its rows cannot be written. Write the tables it reads.',
			);
		}
		refuseVersions(modelClass, kind, models);
		const { database } = modelClass;
		const isOneStatement = () =>
			!handlers.has('before', 'after') &&
			(typeof oneStatement === 'function'
				? oneStatement()
				: oneStatement);
		const inTransaction = (taken: () => void) =>
			WriteLifecycle.transaction(database, tx, inner => {
				taken();
				return work(
					new WriteLifecycle(
						modelClass,
						kind,
						handlers,
						inner,
						Settlement.of(database, inner),
					),
				);
			});

		if (!tx) {
			return WriteOrder.inTurn(models, taken =>
				isOneStatement()
					? new WriteLifecycle(
							modelClass,
							kind,
							handlers,
							undefined,
							Settlement.immediate(database),
							taken,
						).alone(work)
					: inTransaction(taken),
			);
		}
		if (!isOneStatement()) return inTransaction(() => {});
		return tx.during(() =>
			new WriteLifecycle(
				modelClass,
				kind,
				handlers,
				tx,
				Settlement.of(database, tx),
			).beside(tx, work),
		);
	}

	/** A write that is a part of another one in `tx`: it stays or is undone with that one, so it needs no savepoint of its own. */
	static partOf<M extends Model>(
		modelClass: ModelClass<M>,
		kind: WriteKind,
		tx: Transaction,
	): WriteLifecycle<M> {
		return new WriteLifecycle(
			modelClass,
			kind,
			WriteHandlers.of(modelClass, kind),
			tx,
			Settlement.of(modelClass.database, tx),
		);
	}

	/** Runs `work`, one statement in the caller's transaction. */
	private async beside<T>(
		tx: Transaction,
		work: (lifecycle: WriteLifecycle<M>) => Promise<T>,
	): Promise<T> {
		const savepoints = tx.savepointCount;
		try {
			return await work(this);
		} catch (error) {
			// No savepoint of its own to roll back; what landed stays, and is settled with the rest.
			if (this.recorded.length === 0)
				this.settlement.withdraw(this.queued);
			throw error;
		} finally {
			// A savepoint opened meanwhile may hold this write's statements: two writes ran unawaited.
			if (tx.savepointCount !== savepoints) tx.overlapped();
		}
	}

	/** Runs `work`, one statement with no transaction. */
	private async alone<T>(
		work: (lifecycle: WriteLifecycle<M>) => Promise<T>,
	): Promise<T> {
		let result: T;
		try {
			result = await work(this);
		} catch (error) {
			// Failed after its row landed, as by a relation it could not load again: still settled.
			if (this.recorded.length > 0) {
				for (const failure of await this.settlement.run())
					Unawaited.hand(failure.error);
				throw error;
			}
			this.settlement.drop();
			await this.settlement.rolledBack();
			throw error;
		}

		// No transaction to settle after: the write's own statement was its commit.
		const failures = await this.settlement.run();
		if (failures.length > 0) throw new AfterCommitError(result, failures);
		return result;
	}

	/**
	 * A transaction for one of the ORM's own writes: `tx` when the caller gave one, otherwise
	 * one opened here and marked the ORM's, so rows read inside it are the shared instances.
	 */
	static transaction<T>(
		database: Database,
		tx: Transaction | undefined,
		work: (inner: Transaction) => Promise<T>,
	): Promise<T> {
		return database.transaction(inner => {
			if (!tx) inner.openedByOrm = true;
			return work(inner);
		}, tx);
	}

	/**
	 * Every write begins here: takes each model's checkpoint, queues its `:committed` handlers,
	 * then fires `:before` with `announced`, which a delete narrows to the rows it removes.
	 */
	async start(models: readonly M[], announced: Written<M>): Promise<void> {
		this.track(models);
		this.settlement.concerns(models);
		// Queued before any `:before` handler runs: a write a handler makes queues its own
		// `:committed` handlers after this write's, in the order the writes began.
		for (const verb of [...this.handlers.verbs].reverse()) {
			for (const handler of this.handlers.of(verb, 'committed')) {
				this.queued.push(
					this.settlement.queue(
						`${verb}:committed on ${this.modelClass.name}`,
						handler as CommitHandler<M, object>,
						this.shared,
					),
				);
			}
		}
		for (const verb of this.handlers.verbs)
			await this.fire(verb, 'before', announced);
	}

	/** The statement has answered, so this write has the writer: those of its models waiting behind it go on. */
	answered(): void {
		this.taken();
	}

	/** Whether a `:before` handler ran, which may have changed what a query matches. */
	get hadBeforeHandler(): boolean {
		return this.handlers.has('before');
	}

	/** Right before the statements go out: the values each model is about to send are noted, so a failure keeps what the app assigned since. */
	sending(models: readonly M[]): void {
		this.sentAt = Clock.now();
		for (const model of models) this.tracked.get(model)?.sending();
	}

	/**
	 * Every write whose rows landed ends here: records what changed for the settlement, fires
	 * `:after`, then reloads the loaded relations keyed off the columns written. Without a
	 * transaction, what the reload changes is told with the settlement.
	 */
	async finish(landed: readonly Landed<M>[]): Promise<void> {
		if (landed.length === 0) return;
		const { table } = this.modelClass;
		const written: Written<M> = landed.map(
			({ model, changes }) =>
				[model, table.own(changes) as Changes<M>] as const,
		);
		const { kind } = this;
		const at = Clock.now();
		const entries: Entry[] = landed.map(({ model, changes, replaced }) => ({
			model,
			kind,
			changes,
			was:
				kind === 'deleted' ? { ...model.$attributes.all() } : undefined,
			key: WriteLifecycle.keyBefore(model, changes),
			at,
			...this.heldBefore(replaced),
		}));
		for (const entry of entries) {
			this.recorded.push(entry);
			for (const queued of this.queued) queued.entries.push(entry);
		}
		this.settlement.record(entries);

		for (const verb of [...this.handlers.verbs].reverse())
			await this.fire(verb, 'after', written);

		if (!this.tx) {
			for (const { model } of landed) model.$signals.landed();
		}
		for (const { model, changes } of landed) {
			await model.$relations.refreshAffected(
				Object.keys(changes),
				this.tx,
			);
		}
	}

	/** Read since the statement went out, it is the row's: nobody else sees what a transaction writes. */
	private heldBefore(
		replaced: Model | undefined,
	): Pick<Entry, 'second' | 'ousted'> {
		if (!replaced) return {};
		return !this.tx && replaced.$attributes.wasReadSince(this.sentAt)
			? { second: replaced }
			: { ousted: replaced };
	}

	/** The signature of the key `model`'s row had before `changes`; a created row's own. */
	private static keyBefore<M extends Model>(
		model: M,
		changes: Changes<M>,
	): string | null {
		const { table } = model.constructor as ModelClass;
		const { columns } = table.primaryKey;
		const written = changes as Record<
			string,
			{ from: unknown } | undefined
		>;
		return table.signature(
			columns,
			columns.map(
				column =>
					written[column]?.from ?? model.$attributes.get(column),
			),
		);
	}

	/** Runs the `:before` or `:after` handlers, inside the write's transaction. */
	private async fire(
		verb: EventVerb,
		moment: 'before' | 'after',
		written: Written<M>,
	): Promise<void> {
		// A write with no transaction had no handler to give one to.
		if (written.length === 0 || !this.tx) return;

		for (const handler of this.handlers.of(verb, moment)) {
			await handler(written, this.tx, this.shared);
		}
	}

	/**
	 * If the transaction rolls back, each model goes back to what it was when the write began.
	 * Without one there is nothing to put back: a statement that failed changed no model.
	 */
	private track(models: readonly M[]): void {
		const { tx } = this;
		if (!tx) return;
		for (const model of models) {
			const checkpoint = model.$checkpoint(tx);
			this.tracked.set(model, checkpoint);
			tx.onRollback(() => checkpoint.restore());
		}
	}
}

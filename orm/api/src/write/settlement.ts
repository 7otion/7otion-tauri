import type { Database } from '../database/database';
import type { AfterCommitTask, Transaction } from '../database/transaction';
import { Unawaited, type AfterCommitFailure } from '../errors';
import type { CommitHandler } from '../events/events';
import { IdentityMap } from '../model/identity-map';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import { LiveRegistry, type Entry } from '../query/live';
import { Adoption } from './adoption';
import { VersionWrites } from './version-writes';

/** A `:committed` handler, queued when its write began; `entries` are filled in once the write landed. */
export interface QueuedHandler {
	source: string;
	handler: CommitHandler<any, any>;
	shared: object;
	entries: Entry[];
}

const ENTRIES = { journal: 'settlement entries' };
const HANDLERS = { journal: 'settlement handlers' };

/**
 * After a commit: the models are made true and shown at once, in a turn; then the
 * `:committed` handlers run. Journaled on the transaction, so a savepoint rollback drops its part.
 */
export class Settlement {
	private static readonly ofTransaction = new WeakMap<
		Transaction,
		Settlement
	>();
	/** Those not yet done, per database. They may finish in another order than their writes landed. */
	private static readonly underWay = new WeakMap<Database, Set<Settlement>>();

	private task: AfterCommitTask | null = null;
	/** This write's number, taken before its first statement. */
	private readonly write: number;
	/** Lets go of who held which key since before its first write landed. */
	private forgetKeys = () => {};
	/** The rows it writes, and the versions of rows. */
	private readonly rows = new Set<string>();
	/** What to do in its turn once it is over, whether it commits or not. */
	private readonly afterwards = new Set<
		() => Promise<AfterCommitFailure[]>
	>();

	private constructor(
		private readonly database: Database,
		private readonly entries: Entry[],
		private readonly handlers: QueuedHandler[],
	) {
		this.write = LiveRegistry.of(database).begin();
	}

	/** The transaction's settlement, run after its COMMIT. */
	static of(database: Database, tx: Transaction): Settlement {
		let settlement = Settlement.ofTransaction.get(tx);
		if (!settlement) {
			settlement = new Settlement(
				database,
				tx.journal<Entry>(ENTRIES),
				tx.journal<QueuedHandler>(HANDLERS),
			);
			Settlement.ofTransaction.set(tx, settlement);
		}
		// Queued again when a savepoint that rolled back took it with the writes made inside it.
		if (!settlement.task || !tx.queued(settlement.task)) {
			const queued = settlement;
			settlement.task = tx.onCommit('settle', () => queued.settle());
			settlement.begin();
			tx.onRollback(() => {
				queued.drop();
				return () => queued.rolledBack();
			});
		}
		return settlement;
	}

	/** For a write with no transaction: `run` right after its statement. */
	static immediate(database: Database): Settlement {
		const settlement = new Settlement(database, [], []);
		settlement.begin();
		return settlement;
	}

	private begin(): void {
		const others = Settlement.underWay.get(this.database) ?? new Set();
		Settlement.underWay.set(this.database, others);
		others.add(this);
		this.forgetKeys = IdentityMap.of(this.database).keep();
	}

	/** Nothing is left to settle. */
	drop(): void {
		this.leave();
		this.forgetKeys();
	}

	private leave(): void {
		Settlement.underWay.get(this.database)?.delete(this);
	}

	/** Notes the rows a write of it changes. */
	concerns(models: readonly Model[]): void {
		for (const model of models) {
			const signature = model.$attributes.persistedKeySignature();
			if (signature === null) continue;
			const modelClass = model.constructor as ModelClass;
			this.rows.add(Settlement.rowOf(modelClass, signature));
		}
	}

	/** A version of a row is written apart from the row, and from its other versions. */
	private static rowOf(
		{ table, $language }: ModelClass<any>,
		signature: string,
	): string {
		return JSON.stringify([table.name, $language?.code ?? null, signature]);
	}

	/** Runs `work` in the turn of every settlement under way that writes the row `signature` of `modelClass`, once it is over. */
	static after(
		database: Database,
		modelClass: ModelClass<any>,
		signature: string,
		work: () => Promise<AfterCommitFailure[]>,
	): void {
		const row = Settlement.rowOf(modelClass, signature);
		for (const settlement of Settlement.underWay.get(database) ?? []) {
			if (settlement.rows.has(row)) settlement.afterwards.add(work);
		}
	}

	/** A write that failed, or a transaction rolled back, leaves nobody to hear of a failure here. */
	async rolledBack(): Promise<void> {
		if (this.afterwards.size === 0) return;
		const failures = await LiveRegistry.of(this.database).commit(() =>
			this.finish(),
		);
		for (const { error } of failures) Unawaited.hand(error);
	}

	private async finish(): Promise<AfterCommitFailure[]> {
		const failures: AfterCommitFailure[] = [];
		for (const work of this.afterwards) failures.push(...(await work()));
		this.afterwards.clear();
		return failures;
	}

	record(entries: readonly Entry[]): void {
		// Under the keys the rows have now.
		this.concerns(entries.map(({ model }) => model));
		for (const entry of entries) this.entries.push(entry);
	}

	queue(
		source: string,
		handler: CommitHandler<any, any>,
		shared: object,
	): QueuedHandler {
		const queued = { source, handler, shared, entries: [] };
		this.handlers.push(queued);
		return queued;
	}

	/** Takes back the handlers a write that failed had queued, when no savepoint rollback will. */
	withdraw(handlers: readonly QueuedHandler[]): void {
		for (const handler of handlers) {
			const index = this.handlers.indexOf(handler);
			if (index !== -1) this.handlers.splice(index, 1);
		}
	}

	/** Settles a write with no transaction. */
	async run(): Promise<AfterCommitFailure[]> {
		const handle = await LiveRegistry.of(this.database).commit(() => {
			for (const { model } of this.entries) model.$signals.settled();
			return this.settle();
		});
		return handle();
	}

	/** Makes the models true, in the commit's turn; what it returns runs the `:committed` handlers. */
	async settle(): Promise<() => Promise<AfterCommitFailure[]>> {
		// What is read from here on has its writes.
		this.leave();
		const failures: AfterCommitFailure[] = [];
		const handlers = this.handlers.splice(0);
		const { shared } = await this.madeTrue(failures).finally(() =>
			this.drop(),
		);

		return async () => {
			for (const queued of handlers) {
				const { source, handler, entries: told } = queued;
				if (told.length === 0) continue;
				try {
					await handler(
						told.map(entry => {
							const { model, changes } = shared(entry);
							const { table } = model.constructor as ModelClass;
							return [model, table.own(changes)] as const;
						}),
						queued.shared,
					);
				} catch (error) {
					failures.push({ source, error });
				}
			}
			return failures;
		};
	}

	/** Makes the shared instances, loaded relations and collections show this commit. */
	private async madeTrue(
		failures: AfterCommitFailure[],
	): Promise<{ shared: (entry: Entry) => Entry }> {
		const written = this.entries.splice(0);
		const adoption = new Adoption(this.database, written);
		const shared = (entry: Entry) => adoption.shared(entry);
		const entries = [
			...written.map(shared),
			...adoption.strays,
			...adoption.seconds.strays,
		];

		for (const entry of entries) {
			const signals = entry.model.$signals;
			const { table } = entry.model.constructor as ModelClass;
			if (entry.kind === 'deleted') {
				signals.gone(table.columns.keys());
				signals.dropped();
			} else if (entry.kind === 'created')
				signals.created(Object.keys(entry.changes));
			else signals.committed(Object.keys(entry.changes));
		}

		// A write loaded its model's relations again as it landed. The shared instance a
		// transaction's own one stands for saw no write, so its relations follow here.
		for (const [index, entry] of entries.entries()) {
			if (
				entry.kind === 'deleted' ||
				!entry.model.$exists ||
				entry.model === written[index]!.model
			)
				continue;
			try {
				await entry.model.$relations.followKeys(
					Object.keys(entry.changes),
				);
			} catch (error) {
				failures.push({ source: 'loaded relations', error });
			}
		}
		const registry = LiveRegistry.of(this.database);
		failures.push(...(await adoption.seconds.loadRelations()));
		failures.push(
			...(await new VersionWrites(this.database).written(
				written.map(shared),
			)),
		);
		for (const error of await registry.reconcile(entries, this.write)) {
			failures.push({ source: 'collections', error });
		}
		failures.push(...(await this.finish()));
		return { shared };
	}
}

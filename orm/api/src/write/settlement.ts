import { tick } from 'svelte';

import { Clock } from '../database/clock';
import type { Database } from '../database/database';
import type { AfterCommitTask, Transaction } from '../database/transaction';
import type { AfterCommitFailure } from '../errors';
import type { CommitHandler } from '../events/events';
import { IdentityMap } from '../model/identity-map';
import type { ModelClass } from '../model/types';
import { LiveRegistry, type Entry } from '../query/live';
import { Notices } from '../reactivity/notices';
import { Adoption } from './adoption';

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
 * After a commit: the models are made true, in a turn, while the notices are held; then the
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
	/** On `Clock`, a moment before its first write landed. */
	private since = 0;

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
			tx.onRollback(() => queued.drop());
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
		this.since = Clock.now();
	}

	/** Nothing is left to settle: who held which key is kept only for the writes of the others. */
	drop(): void {
		const others = Settlement.underWay.get(this.database);
		others?.delete(this);
		const oldest = Math.min(
			...[...(others ?? [])].map(({ since }) => since),
		);
		IdentityMap.of(this.database).settled(oldest);
	}

	record(entries: readonly Entry[]): void {
		this.entries.push(...entries);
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

	/** Settles a write with no transaction, whose lifecycle held the notices once it had landed. */
	async run(): Promise<AfterCommitFailure[]> {
		let handle: () => Promise<AfterCommitFailure[]>;
		try {
			handle = await this.settle();
		} finally {
			Notices.release();
		}
		// What reads the models has run again before a handler does.
		await tick();
		return handle();
	}

	/** Makes the models true, with the notices held by the caller; what it returns runs the `:committed` handlers. */
	async settle(): Promise<() => Promise<AfterCommitFailure[]>> {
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
						told.map(
							entry =>
								[shared(entry).model, entry.changes] as const,
						),
						queued.shared,
					);
				} catch (error) {
					failures.push({ source, error });
				}
			}
			return failures;
		};
	}

	/** Makes the shared instances, loaded relations and collections show this commit, after every earlier commit of the database. */
	private madeTrue(
		failures: AfterCommitFailure[],
	): Promise<{ shared: (entry: Entry) => Entry }> {
		const registry = LiveRegistry.of(this.database);
		return registry.turn(async () => {
			const written = this.entries.splice(0);
			const adoption = new Adoption(this.database, written);
			const shared = (entry: Entry) => adoption.shared(entry);
			const entries = [...written.map(shared), ...adoption.strays];

			for (const entry of entries) {
				const signals = entry.model.$signals;
				const { table } = entry.model.constructor as ModelClass;
				if (entry.kind === 'deleted')
					signals.gone(table.columns.keys());
				else if (entry.kind === 'created') signals.created();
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
			for (const error of await registry.reconcile(entries, this.write)) {
				failures.push({ source: 'collections', error });
			}
			return { shared };
		});
	}
}

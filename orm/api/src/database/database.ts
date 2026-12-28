import {
	AfterCommitError,
	DatabaseError,
	OrmError,
	QueryError,
	Unawaited,
} from '../errors';
import { History } from '../history/history';
import type { WireNotice } from '../history/wire';
import { DraftReaders } from '../model/draft-readers';
import { Languages } from '../translate/languages';
import { Bridge, type BridgeOptions } from './bridge';
import { Clock } from './clock';
import {
	Statement,
	type StatementResult,
	type StatementSource,
} from './statement';
import { StatementLogger } from './statement-logger';
import { Transaction } from './transaction';

export interface DatabaseOptions extends BridgeOptions {
	/** Relative to the app's data directory unless absolute. */
	path: string;
	loggerEnabled?: boolean;
	/** What the stores living with this database begin the keys of their stored values with. Defaults to the path. */
	namespace?: string;
}

type CheckBeforeUse = (
	send: (statement: Statement) => Promise<StatementResult>,
	recorded: ReadonlySet<string>,
) => Promise<void>;

const FORGOTTEN_HANDLE =
	'A transaction of this database was open meanwhile. If this statement was made inside its ' +
	'callback, or inside a :before or :after event, it is missing the tx handle: it waited for the transaction, ' +
	'which waited for it. Pass the handle, as in save(tx), create(data, tx), delete(tx), ' +
	'transaction(fn, tx). Otherwise the other transaction simply held the writer too long.';

/** One SQLite file, opened through the Rust crate at first use. */
export class Database {
	private readonly options: BridgeOptions;
	readonly path: string;
	readonly namespace: string;
	/** The steps its recorded tables went through: undo, redo, and back to any of them. */
	readonly history = new History(this);
	/** The languages the file's translated columns are in. */
	readonly languages = new Languages(this);
	private readonly logger = new StatementLogger();
	private readonly leaving: (() => void)[] = [];

	private connection: Promise<Bridge> | null = null;
	private closed = false;
	private openTransactions = 0;
	private check: CheckBeforeUse | null = null;
	private checking: Promise<void> | null = null;
	private unlisten: (() => void) | null = null;

	constructor(options: DatabaseOptions) {
		const { path, loggerEnabled, namespace, ...bridge } = options;
		if (bridge.mainLanguage === '') {
			throw new OrmError(
				"[orm] mainLanguage is empty. Name the language the rows are written in, such as 'en', " +
					'or leave the option out.',
			);
		}
		this.path = path;
		this.namespace = namespace ?? path;
		this.options = bridge;
		this.logger.enabled = loggerEnabled ?? false;
	}

	get isOpen(): boolean {
		return !this.closed;
	}

	/** @internal Runs once, when the models connect to another database or this one closes, whichever is first; returns what takes it back. */
	onLeave(work: () => void): () => void {
		this.leaving.push(work);
		return () => {
			const index = this.leaving.indexOf(work);
			if (index !== -1) this.leaving.splice(index, 1);
		};
	}

	/** @internal What lived with this database ends, the last made first; the first failure is thrown after all of it ran. */
	left(): void {
		let failed = false;
		let first: unknown;
		for (const work of this.leaving.splice(0).reverse()) {
			try {
				work();
			} catch (error) {
				if (!failed) first = error;
				failed = true;
			}
		}
		if (failed) throw first;
	}

	$checkBeforeUse(check: CheckBeforeUse): void {
		this.check = check;
		this.checking = null;
	}

	async $ready(): Promise<void> {
		await this.bridge();
	}

	/** @internal Runs a command of the history, logged by `name` as a statement is. */
	$ask<T>(
		name: string,
		call: (bridge: Bridge) => Promise<T>,
		tx?: Transaction,
	): Promise<T> {
		// An edit nobody shows is kept while the rows under it change, as beside any write.
		return DraftReaders.writing(async () => {
			const bridge = await this.bridge();
			const asked = new Statement(name);
			if (!tx) return this.attempt(asked, null, () => call(bridge));

			tx.assertBelongsTo(this);
			return tx.during(() =>
				tx.send(() => this.attempt(asked, tx.id, () => call(bridge))),
			);
		});
	}

	get loggerEnabled(): boolean {
		return this.logger.enabled;
	}

	set loggerEnabled(enabled: boolean) {
		this.logger.enabled = enabled;
	}

	async run(
		statement: Statement | StatementSource,
		tx?: Transaction,
	): Promise<StatementResult> {
		const prepared =
			statement instanceof Statement
				? statement
				: statement.toStatement();

		const { length } = prepared.params;
		if (length > Statement.MAX_PARAMS) {
			throw new QueryError(
				`[orm] The statement binds ${length} values, and SQLite takes at most ` +
					`${Statement.MAX_PARAMS} in one statement. A whereIn binds a long list as one value; ` +
					`these come from raw SQL's params or a list holding bytes.\n  while running: ${prepared.sql.slice(0, 200)}`,
			);
		}

		if (tx) return tx.during(() => this.runIn(tx, prepared));

		const bridge = await this.bridge();
		return this.attempt(prepared, null, () => bridge.send(prepared, null));
	}

	private async runIn(
		tx: Transaction,
		prepared: Statement,
	): Promise<StatementResult> {
		const bridge = await this.bridge();
		tx.assertBelongsTo(this);
		return tx.send(async () => {
			try {
				const result = await this.attempt(prepared, tx.id, () =>
					bridge.send(prepared, tx.id),
				);
				if (result.transactionEnded) tx.endedByDatabase();
				return result;
			} catch (error) {
				if (error instanceof DatabaseError && error.transactionEnded) {
					tx.endedByDatabase();
				}
				throw error;
			}
		});
	}

	transaction<T>(
		work: (tx: Transaction) => Promise<T>,
		inside?: Transaction,
	): Promise<T> {
		return DraftReaders.writing(() => this.transactionNow(work, inside));
	}

	private async transactionNow<T>(
		work: (tx: Transaction) => Promise<T>,
		inside?: Transaction,
	): Promise<T> {
		if (inside) {
			inside.assertBelongsTo(this);
			return inside.savepoint(() => work(inside));
		}

		const bridge = await this.bridge();

		let step: number | null = null;
		const id = await this.attempt(
			new Statement('BEGIN IMMEDIATE'),
			null,
			async () => {
				const begun = await bridge.begin();
				step = begun.step;
				return begun.tx;
			},
		);
		const tx = new Transaction(this, id, step);

		let result: T;
		let committing = false;
		this.openTransactions++;
		try {
			try {
				result = await work(tx);
			} finally {
				await tx.close();
			}
			tx.assertIntact();

			committing = true;
			await this.attempt(new Statement('COMMIT'), id, async () => {
				const position = await bridge.commit(id);
				tx.notify(() => this.history.$stand(position));
			});
			tx.settledAt = Clock.tick();
		} catch (error) {
			// A failed COMMIT, and a transaction SQLite ended, are already rolled back.
			if (!committing && !tx.wasEndedByDatabase) {
				await this.rollback(bridge, tx);
			}
			tx.settledAt = Clock.tick();
			await tx.undo();
			throw error;
		} finally {
			this.openTransactions--;
		}

		const failures = await tx.runAfterCommit();
		if (failures.length > 0) throw new AfterCommitError(result, failures);

		return result;
	}

	/**
	 * Refuses further use. Ends what lived with it, then rolls back whatever it left open and
	 * closes the file. One failure stops none of it; the first is thrown after.
	 */
	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;

		let failed = false;
		let first: unknown;
		try {
			this.left();
		} catch (error) {
			first = error;
			failed = true;
		}

		this.unlisten?.();
		this.unlisten = null;
		const connection = this.connection;
		this.connection = null;
		try {
			// A load still in flight is waited for, so the file it opens is not left open behind this.
			const bridge = connection
				? await connection.catch(() => null)
				: null;
			await bridge?.close();
		} catch (error) {
			if (!failed) first = error;
			failed = true;
		}
		if (failed) throw first;
	}

	private async attempt<T>(
		statement: Statement,
		tx: number | null,
		call: () => Promise<T>,
	): Promise<T> {
		const started = performance.now();
		try {
			const result = await call();
			this.logger.succeeded(statement, tx, result, started);
			return result;
		} catch (error) {
			const failure = this.failureFrom(error, statement, tx);
			this.logger.failed(statement, tx, failure, started);
			throw failure;
		}
	}

	private failureFrom(
		error: unknown,
		statement: Statement,
		tx: number | null,
	): OrmError {
		if (error instanceof OrmError && !(error instanceof DatabaseError)) {
			return error;
		}

		const reported = error instanceof DatabaseError ? error : null;
		const code = reported?.code ?? 'unknown';
		const reason =
			reported?.message ??
			(error instanceof Error ? error.message : String(error));
		const forgotHandle =
			code === 'busy' && tx === null && this.openTransactions > 0;

		return new DatabaseError(
			`${reason}\n  while running: ${statement.sql}` +
				(forgotHandle ? `\n  ${FORGOTTEN_HANDLE}` : ''),
			code,
			reported?.cause ?? error,
			statement,
			reported?.transactionEnded ?? false,
			reported?.columns,
		);
	}

	/** A failed rollback is reported, not thrown, so the error that caused it survives. */
	private async rollback(bridge: Bridge, tx: Transaction): Promise<void> {
		try {
			await this.attempt(new Statement('ROLLBACK'), tx.id, () =>
				bridge.rollback(tx.id),
			);
		} catch (error) {
			console.error('[orm] ROLLBACK failed.', error);
		}
	}

	private bridge(): Promise<Bridge> {
		const { check } = this;
		if (!check || this.closed) return this.loaded();

		if (!this.checking) {
			const loaded = this.loaded();
			const checking = loaded.then(bridge =>
				check(
					statement =>
						this.attempt(statement, null, () =>
							bridge.send(statement, null),
						),
					bridge.recorded,
				),
			);
			this.checking = checking;
			loaded.catch(() => {
				if (this.checking === checking) this.checking = null;
			});
			checking.then(
				() => {
					if (this.check !== check) return;
					this.check = null;
					this.checking = null;
				},
				error => {
					// The database did not answer, which says nothing of the models: asked again.
					if (
						error instanceof DatabaseError &&
						this.checking === checking
					)
						this.checking = null;
				},
			);
		}
		// Made after the check: made before, its rejection on a closed database would wait unheld, for ever if the check failed.
		return this.checking.then(() => this.loaded());
	}

	private loaded(): Promise<Bridge> {
		if (this.closed) {
			return Promise.reject(
				new OrmError(
					`[orm] The database ${this.path} is closed. Make a new Database to open it again.`,
				),
			);
		}

		if (!this.connection) {
			const connection = this.open().catch(error => {
				if (this.connection === connection) this.connection = null;
				throw error;
			});
			this.connection = connection;
		}
		return this.connection;
	}

	/** Listens before the file is open, so no write made elsewhere falls in between. */
	private async open(): Promise<Bridge> {
		let bridge: Bridge | null = null;
		const early: WireNotice[] = [];
		const unlisten = await Bridge.listen(notice => {
			if (bridge) this.hear(notice, bridge);
			else early.push(notice);
		});
		try {
			bridge = await Bridge.load(this.path, this.options, position =>
				this.history.$stand(position),
			);
		} catch (error) {
			unlisten();
			throw error;
		}
		this.languages.$open(bridge.translations);
		if (this.closed) unlisten();
		else this.unlisten = unlisten;
		for (const notice of early) this.hear(notice, bridge);
		return bridge;
	}

	private hear(notice: WireNotice, bridge: Bridge): void {
		if (
			this.closed ||
			notice.database !== bridge.path ||
			notice.by === bridge.handle
		)
			return;
		const fail = (error: unknown): void => {
			if (!this.closed) Unawaited.hand(error);
		};
		this.history.$show(notice.rows, notice.position).then(failures => {
			for (const { error } of failures) fail(error);
		}, fail);
	}
}

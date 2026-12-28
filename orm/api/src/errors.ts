import type { Statement } from './database/statement';
import type { Clash } from './history/types';

export class OrmError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = new.target.name;
	}
}

/** A statement the builders cannot write as SQL. */
export class QueryError extends OrmError {}

export type ErrorCode =
	| 'unique'
	| 'foreign_key'
	| 'not_null'
	| 'check'
	| 'busy'
	| 'read_only'
	| 'value'
	| 'protocol'
	| 'misuse'
	| 'unknown';

export class DatabaseError extends OrmError {
	constructor(
		message: string,
		readonly code: ErrorCode,
		cause: unknown,
		/** Its params stay out of the message: they may be personal data. */
		readonly statement: Statement | null = null,
		/** SQLite ended the statement's transaction by itself. */
		readonly transactionEnded = false,
		/** The columns a `unique` or `not_null` failed on; empty where SQLite names none. */
		readonly columns: readonly string[] = [],
	) {
		super(message, { cause });
	}
}

export class TransactionError extends OrmError {}

export class ModelNotFoundError extends OrmError {
	constructor(
		readonly model: string,
		detail: string,
	) {
		super(`[orm] No ${model} ${detail}.`);
	}
}

export interface AfterCommitFailure {
	/** What failed, such as `save:committed on User`. */
	source: string;
	error: unknown;
}

export class AfterCommitError extends OrmError {
	readonly committed = true as const;

	constructor(
		/** What the write returned, so a committed `create()` still hands back its model. */
		readonly result: unknown,
		readonly failures: readonly AfterCommitFailure[],
	) {
		super(
			`[orm] The write committed, but ${failures.length} step(s) after it failed: ` +
				failures
					.map(
						({ source, error }) =>
							`${source}: ${error instanceof Error ? error.message : String(error)}`,
					)
					.join('; '),
		);
	}
}

export class ClashError extends OrmError {
	constructor(readonly clashes: readonly Clash[]) {
		super(
			`[orm] The history cannot go there as it was: ${clashes.length} change(s) no longer fit, in ` +
				`${[...new Set(clashes.map(({ table }) => table))].join(', ')}. Go on without them ` +
				'with { leaveOut: true }, or put right what is in their way.',
		);
	}
}

/** A misuse of the store layer: a store made with `new`, one asked for with no database open, one used after its database closed. */
export class StoreError extends OrmError {}

/**
 * Where a failure goes that no caller awaits: a load a store or a live value began by itself.
 * Set `report` once at startup to show or log it; `uncaught` is the default, to go back to.
 */
export class Unawaited {
	static report: (error: unknown) => void = Unawaited.uncaught;

	/** Leaves `error` as a rejection nobody handles, which reaches the window's `unhandledrejection` listeners. */
	static uncaught(this: void, error: unknown): void {
		void Promise.reject(error);
	}

	/** @internal Hands `error` to `report`; a hook that throws leaves both uncaught, and never stops what failed. */
	static hand(this: void, error: unknown): void {
		try {
			Unawaited.report(error);
		} catch (thrown) {
			Unawaited.uncaught(error);
			Unawaited.uncaught(thrown);
		}
	}
}

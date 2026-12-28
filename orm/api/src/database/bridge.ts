import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import { DatabaseError, OrmError, type ErrorCode } from '../errors';
import type { Step } from '../history/types';
import {
	decodeWire,
	encodeBytes,
	type Destination,
	type Direction,
	type Keep,
	type Position,
	type Wire,
	type WireDifference,
	type WireMoved,
	type WireNotice,
	type WireRelations,
} from '../history/wire';
import type { TranslationLayout } from '../translate/layout';
import type { Row, Statement, StatementResult, Value } from './statement';

const PLUGIN = 'plugin:7otion-sqlite';

/** The crate's event for rows written by anyone but the page it reaches. */
const WRITTEN = '7otion-sqlite://written';

/** `protocol` is this file's own, for an answer it cannot read. */
const CODES: ReadonlySet<string> = new Set<ErrorCode>([
	'unique',
	'foreign_key',
	'not_null',
	'check',
	'busy',
	'read_only',
	'value',
	'misuse',
	'unknown',
]);

type Command =
	| 'load'
	| 'run'
	| 'begin'
	| 'commit'
	| 'rollback'
	| 'close'
	| 'travel'
	| 'repeat'
	| 'compare'
	| 'changes'
	| 'steps'
	| 'clear'
	| 'change_main_language';

export interface BridgeOptions {
	/** The migration set the file runs when it opens, by the name the plugin registered it under. */
	migrations?: string;
	/** The language the texts of the rows themselves are in. For a new file, which keeps it from then on. */
	mainLanguage?: string;
	/** SQLCipher key. One passed from JavaScript crosses IPC and stays in webview memory. */
	key?: string;
	/** Run in order after the crate's defaults; one naming a default replaces it. */
	pragmas?: Record<string, string | number | boolean>;
	/** How long a write waits for the writer connection. Defaults to 10000. */
	writerWaitMs?: number;
	/** Read-only connections kept for reads outside a transaction. Defaults to 4. */
	readers?: number;
}

interface WireAnswer {
	columns: string[];
	rows: Wire[][];
	rowsAffected: number;
	transactionEnded: boolean;
	/** Absent inside a transaction, and for a file that keeps no history. */
	position?: Position;
	waitedMs: number;
	ranMs: number;
	pluginMs: number;
}

interface Loaded {
	handle: number;
	path: string;
	recorded: string[];
	position: Position | null;
	translations: TranslationLayout | null;
}

export class Bridge {
	private constructor(
		readonly handle: number,
		readonly path: string,
		/** The tables the file keeps the changes of. */
		readonly recorded: ReadonlySet<string>,
		/** Null for a file that translates nothing. */
		readonly translations: TranslationLayout | null,
		private readonly stand: (position: Position | null) => void,
	) {}

	/**
	 * Without options it attaches to whatever the file was opened with; options must match that
	 * exactly. `stand` is told where the file's history stands, now and after every statement.
	 */
	static async load(
		path: string,
		options: BridgeOptions,
		stand: (position: Position | null) => void,
	): Promise<Bridge> {
		if (options.key !== undefined) {
			console.warn(
				'[orm] An encryption key passed from JavaScript crosses IPC and stays in webview ' +
					'memory, so it is not safe. Supply it from Rust with app.sqlite().load() instead.',
			);
		}

		const loaded = await Bridge.call<Loaded>('load', {
			path,
			migrations: options.migrations ?? null,
			mainLanguage: options.mainLanguage ?? null,
			config: Bridge.config(options),
		});
		stand(loaded.position);
		return new Bridge(
			loaded.handle,
			loaded.path,
			new Set(loaded.recorded),
			loaded.translations,
			stand,
		);
	}

	/**
	 * Hears of the writes others make, to any database, until the function it answers is called.
	 * Without the permission to listen, they show at the next read.
	 */
	static async listen(
		hear: (notice: WireNotice) => void,
	): Promise<() => void> {
		try {
			const stop = await listen<WireNotice>(WRITTEN, ({ payload }) =>
				hear(payload),
			);
			return () => void stop();
		} catch (error) {
			console.warn(
				'[orm] Rows written by Rust will not show by themselves: the page may not listen to ' +
					"events. Add 'core:event:default' to its capability.",
				error,
			);
			return () => {};
		}
	}

	async send(
		statement: Statement,
		tx: number | null,
	): Promise<StatementResult> {
		const params = statement.params.map(Bridge.encode);
		let answer: WireAnswer;
		try {
			answer = await Bridge.call<WireAnswer>('run', {
				handle: this.handle,
				sql: statement.sql,
				params,
				tx,
			});
		} catch (error) {
			// A script that failed keeps what its statements before that wrote.
			this.stand(Bridge.positionAfter(error));
			throw error;
		}
		this.stand(answer.position ?? null);
		return {
			rows: Bridge.rows(answer),
			affected: answer.rowsAffected,
			transactionEnded: answer.transactionEnded,
			timing: {
				waitedMs: answer.waitedMs,
				ranMs: answer.ranMs,
				pluginMs: answer.pluginMs,
			},
		};
	}

	/** The transaction, and the step it makes once it changes a recorded row. */
	begin(): Promise<{ tx: number; step: number | null }> {
		return Bridge.call('begin', { handle: this.handle });
	}

	/** Where the history stands after it. */
	async commit(tx: number): Promise<Position | null> {
		const { position } = await Bridge.call<{ position: Position | null }>(
			'commit',
			{ handle: this.handle, tx },
		);
		return position;
	}

	async rollback(tx: number): Promise<void> {
		await Bridge.call('rollback', { handle: this.handle, tx });
	}

	async close(): Promise<void> {
		await Bridge.call('close', { handle: this.handle });
	}

	travel(
		to: Destination,
		relations: WireRelations,
		leavesOut: boolean,
	): Promise<WireMoved> {
		return Bridge.call('travel', {
			handle: this.handle,
			to,
			relations,
			leavesOut,
		});
	}

	repeat(
		step: number,
		direction: Direction,
		relations: WireRelations,
		choices: Readonly<Record<string, Keep>>,
	): Promise<WireMoved> {
		return Bridge.call('repeat', {
			handle: this.handle,
			step,
			direction,
			relations,
			choices,
		});
	}

	compare(from: number, to: number): Promise<WireDifference[]> {
		return Bridge.call('compare', { handle: this.handle, from, to });
	}

	changes(step: number): Promise<WireDifference[]> {
		return Bridge.call('changes', { handle: this.handle, step });
	}

	steps(): Promise<Step[]> {
		return Bridge.call('steps', { handle: this.handle });
	}

	/** Where the history stands after it; null within `tx`, whose commit answers it. */
	clear(tx: number | null): Promise<Position | null> {
		return Bridge.call('clear', { handle: this.handle, tx });
	}

	changeMainLanguage(language: string): Promise<WireMoved> {
		return Bridge.call('change_main_language', {
			handle: this.handle,
			language,
		});
	}

	private static async call<T>(
		command: Command,
		args: Record<string, unknown>,
	): Promise<T> {
		try {
			return await invoke<T>(`${PLUGIN}|${command}`, args);
		} catch (error) {
			throw Bridge.failure(error);
		}
	}

	private static failure(error: unknown): DatabaseError {
		if (typeof error === 'object' && error !== null && 'message' in error) {
			const { code, columns, message, transactionEnded } = error as {
				code?: unknown;
				columns?: readonly string[];
				message: unknown;
				transactionEnded?: unknown;
			};
			return new DatabaseError(
				String(message),
				typeof code === 'string' && CODES.has(code)
					? (code as ErrorCode)
					: 'unknown',
				error,
				null,
				transactionEnded === true,
				columns,
			);
		}
		return new DatabaseError(String(error), 'unknown', error);
	}

	/** Null inside a transaction, and for a file that keeps no history. */
	private static positionAfter(failure: unknown): Position | null {
		if (!(failure instanceof DatabaseError)) return null;
		const wire = failure.cause as
			{ position?: Position } | null | undefined;
		return wire?.position ?? null;
	}

	private static config(options: BridgeOptions): object | null {
		const { key, pragmas, writerWaitMs, readers } = options;
		if (
			key === undefined &&
			pragmas === undefined &&
			writerWaitMs === undefined &&
			readers === undefined
		) {
			return null;
		}

		return {
			key: key ?? null,
			pragmas: Object.entries(pragmas ?? {}).map(([name, value]) => [
				name,
				String(value),
			]),
			writerWaitMs: writerWaitMs ?? null,
			readers: readers ?? null,
		};
	}

	private static encode(value: Value): Wire {
		if (value instanceof Uint8Array) return encodeBytes(value);

		// JSON writes these as null, which would store NULL without a word.
		if (typeof value === 'number' && !Number.isFinite(value)) {
			throw new OrmError(
				`[orm] ${value} cannot be stored: SQLite holds finite numbers only.`,
			);
		}

		const kind = typeof value;
		if (
			value === null ||
			kind === 'boolean' ||
			kind === 'number' ||
			kind === 'string'
		) {
			return value;
		}
		throw new OrmError(
			`[orm] A ${kind} cannot be sent to the database. A column holding one needs a codec.`,
		);
	}

	/** On a column name shared by two result columns, the later one wins. */
	private static rows({ columns, rows }: WireAnswer): Row[] {
		return rows.map(values => {
			if (values.length !== columns.length) {
				throw new DatabaseError(
					`[orm] The crate answered ${values.length} values for ${columns.length} columns.`,
					'protocol',
					{ columns, values },
				);
			}

			const row: Row = {};
			columns.forEach((column, index) => {
				const value = decodeWire(values[index]!);
				if (column !== '__proto__') {
					row[column] = value;
					return;
				}
				// Defined, not assigned: assigning `__proto__` would change the row's prototype.
				Object.defineProperty(row, column, {
					value,
					enumerable: true,
					writable: true,
					configurable: true,
				});
			});
			return row;
		});
	}
}

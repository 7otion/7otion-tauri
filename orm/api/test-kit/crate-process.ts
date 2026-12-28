import { Database as Sqlite } from 'bun:sqlite';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
	bodyOf,
	fromBase64,
	headersOf,
	toJson,
	type InvokeOptions,
} from '../../../ipc/shim/src/body';
import type { Call, CrateFailure } from './crate';

const PREFIX = 'plugin:7otion-sqlite|';
/** What the crate emits of the rows Rust writes. */
const WRITTEN = '7otion-sqlite://written';
const ORIGIN = 'http://localhost:1420';
const BunWebSocket = WebSocket as unknown as new (
	url: string,
	options: Bun.WebSocketOptions,
) => WebSocket;
const LISTENING = /ws:\/\/[^\s/]+\/ipc/;
const READY = '[harness] ready';
const ENDED = '[test] The harness process ended.';
/** A run's root in the temp folder: this, its process id, `-` and random letters. */
const ROOT_PREFIX = '7otion-tauri-orm-';
const ROOT = new RegExp(`^${ROOT_PREFIX}(\\d+)-`);

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Removes the roots of earlier runs whose process is gone: a run killed before it could remove its own. */
function sweepEnded(): void {
	for (const name of readdirSync(tmpdir())) {
		const pid = Number(ROOT.exec(name)?.[1] ?? Number.NaN);
		if (Number.isNaN(pid) || pid === process.pid || isRunning(pid))
			continue;
		try {
			rmSync(join(tmpdir(), name), { recursive: true, force: true });
		} catch {
			// Its harness may still hold the files; the next run tries again.
		}
	}
}

/** `ORM_HARNESS`, or the library's own, built by `bun run harness` from `backend/harness`. */
function defaultBinary(): string {
	const named = process.env.ORM_HARNESS;
	if (named) return named;

	const built = resolve(import.meta.dir, '../../../target/debug');
	for (const name of ['harness.exe', 'harness']) {
		const path = join(built, name);
		if (existsSync(path)) return path;
	}
	throw new Error(
		`[test] No harness binary in ${built}. Build it with: cd orm/api && bun run harness`,
	);
}

interface Answer {
	id?: number | null;
	ok?: unknown;
	/** Bytes in place of `ok`, in base64. */
	raw?: string;
	err?: CrateFailure | string;
	hello?: unknown;
	event?: { event: string; payload: unknown };
}

/** The Rust crate itself, in a harness binary's mock app, reached over the socket `tauri-plugin-7otion-ipc` opens. */
export class CrateProcess {
	/** Hands the page an event the crate emitted; the preload sets it to Tauri's `emit`. */
	static hear: (event: string, payload: unknown) => void = () => {};

	readonly calls: Call[] = [];

	private readonly root = mkdtempSync(
		join(tmpdir(), `${ROOT_PREFIX}${process.pid}-`),
	);
	/** A directory of this test's own, so two tests never name the same file. */
	private directory = this.root;
	private tests = 0;
	private readonly process;

	private readonly waiting = new Map<
		number,
		{ resolve(value: unknown): void; reject(error: unknown): void }
	>();
	private readonly failures: { command: string; failure: CrateFailure }[] =
		[];
	/** The handle each open transaction belongs to, as the answers report them. */
	private readonly transactions = new Map<number, number>();
	private readonly connections = new Map<string, Sqlite>();
	private next = 1;
	private stopped = false;
	private isCut = false;
	private disposed: Promise<void> | null = null;
	private reading!: Promise<void>;
	private readonly socket: Promise<WebSocket>;

	/** `binary` is an app's harness, or by default `ORM_HARNESS` and then the library's own. */
	constructor(binary: string = defaultBinary()) {
		sweepEnded();
		this.process = Bun.spawn([binary], {
			stdin: 'pipe',
			stdout: 'pipe',
			stderr: 'inherit',
		});
		this.socket = this.connect();
	}

	/** Every statement received, control included, in order. */
	get sql(): string[] {
		return this.calls.flatMap(call =>
			call.sql === null ? [] : [call.sql],
		);
	}

	/** Statements other than transaction control. */
	get statements(): string[] {
		return this.sql.filter(
			sql => !/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/.test(sql),
		);
	}

	/** Calls sent to the harness that have no answer yet. */
	get pending(): number {
		return this.waiting.size;
	}

	get openTransactions(): number {
		return this.transactions.size;
	}

	/**
	 * The next `command` fails with `failure` instead of being sent. A failed `commit` or
	 * `rollback`, or a failure that says the transaction ended, rolls the transaction back as the
	 * crate would, so the database is left unlocked.
	 */
	failNext(command: string, failure: CrateFailure): void {
		this.failures.push({ command, failure });
	}

	/**
	 * Hands the next test a clean slate on the same process: its own directory, so it shares
	 * no database file with any other, and none of what earlier tests recorded or arranged.
	 * The earlier test's directory is removed; one whose files the harness still holds open stays
	 * until `dispose` removes the whole root.
	 */
	reset(): void {
		for (const connection of this.connections.values()) connection.close();
		this.connections.clear();
		this.calls.length = 0;
		this.failures.length = 0;
		this.transactions.clear();

		if (this.directory !== this.root) {
			try {
				rmSync(this.directory, { recursive: true, force: true });
			} catch {
				// Windows refuses while a handle is open.
			}
		}
		this.directory = join(this.root, String(this.tests++));
		mkdirSync(this.directory, { recursive: true });
	}

	/** The full path `path` names in this test's directory, where `load` finds it. */
	file(path: string): string {
		return resolve(this.directory, path);
	}

	/** A connection of this test's own on a file the crate has open, for schemas and for checking what is stored. */
	direct(path: string): Sqlite {
		const file = resolve(this.directory, path);
		let connection = this.connections.get(file);
		if (!connection) {
			connection = new Sqlite(file, { create: true, safeIntegers: true });
			this.connections.set(file, connection);
		}
		return connection;
	}

	/** A command of the SQLite plugin is recorded in `calls`; any other goes to the binary as it is. */
	async invoke(
		command: string,
		args: unknown,
		options?: InvokeOptions,
	): Promise<unknown> {
		if (!command.startsWith(PREFIX))
			return this.send(command, args, options);
		const name = command.slice(PREFIX.length);
		const input = JSON.parse(toJson(args ?? {})) as Record<string, any>;

		this.calls.push({
			command: name,
			sql:
				name === 'begin'
					? 'BEGIN IMMEDIATE'
					: name === 'commit'
						? 'COMMIT'
						: name === 'rollback'
							? 'ROLLBACK'
							: (input.sql ?? null),
			params: input.params ?? [],
			tx: input.tx ?? null,
			args: input,
		});

		const planned = this.failures.findIndex(
			failure => failure.command === name,
		);
		if (planned !== -1) {
			const { failure } = this.failures.splice(planned, 1)[0]!;
			await this.endAsFailed(name, input, failure);
			throw failure;
		}

		if (name === 'load') {
			// The mock app's data directory is not this test's, so every file is named in full.
			input.path = resolve(this.directory, input.path);
		}
		try {
			const answer = await this.send(`${PREFIX}${name}`, input);
			this.follow(name, input, answer);
			return answer;
		} catch (error) {
			// A commit or rollback lets go of the transaction whether or not it worked,
			// and a statement SQLite ended the transaction under says so as it fails.
			const ended =
				name === 'commit' ||
				name === 'rollback' ||
				(error as CrateFailure)?.transactionEnded === true;
			if (ended && input.tx !== null) this.transactions.delete(input.tx);
			throw error;
		}
	}

	/** Whether the harness is no longer there to answer: Bun kills it with a test that ran out of time. */
	get hasEnded(): boolean {
		const { exitCode, signalCode } = this.process;
		return this.isCut || exitCode !== null || signalCode !== null;
	}

	/** Everything `dispose` does that an exit handler can do, which cannot await: files the harness still holds stay. */
	kill(): void {
		this.stop();
		this.remove(0);
	}

	/** Ends the harness and removes its root with every test's directory; once, however often it is called. */
	dispose(): Promise<void> {
		this.disposed ??= (async () => {
			this.stop();
			await this.process.exited;
			await this.reading;
			this.remove(5);
		})();
		return this.disposed;
	}

	private stop(): void {
		for (const connection of this.connections.values()) connection.close();
		this.connections.clear();
		if (this.stopped) return;
		this.stopped = true;
		void this.socket.then(
			socket => socket.close(),
			() => {},
		);
		this.process.stdin.end();
		this.process.kill();
	}

	private remove(retries: number): void {
		try {
			rmSync(this.root, {
				recursive: true,
				force: true,
				maxRetries: retries,
				retryDelay: 20,
			});
		} catch {
			// Windows refuses while a handle is open.
		}
	}

	/** The rollback a planned failure stands for, sent unrecorded: the code under test never sent it. */
	private async endAsFailed(
		command: string,
		input: Record<string, any>,
		failure: CrateFailure,
	): Promise<void> {
		const tx = input.tx ?? null;
		const ends =
			command === 'commit' ||
			command === 'rollback' ||
			failure.transactionEnded;
		if (tx === null || !ends || !this.transactions.has(tx)) return;

		this.transactions.delete(tx);
		await this.send(`${PREFIX}rollback`, { handle: input.handle, tx });
	}

	private async send(
		command: string,
		args: unknown,
		options?: InvokeOptions,
	): Promise<unknown> {
		const socket = await this.socket;
		if (this.hasEnded) throw new Error(ENDED);
		const id = this.next++;
		const settled = new Promise((answer, fail) => {
			this.waiting.set(id, { resolve: answer, reject: fail });
		});

		socket.send(
			toJson({
				id,
				cmd: command,
				headers: headersOf(options),
				...bodyOf(args),
			}),
		);
		return settled;
	}

	/** Keeps track of which transactions are open, which only the answers say. */
	private follow(command: string, args: any, answer: unknown): void {
		if (command === 'begin') {
			this.transactions.set((answer as { tx: number }).tx, args.handle);
		} else if (command === 'commit' || command === 'rollback') {
			this.transactions.delete(args.tx);
		} else if (command === 'close') {
			for (const [tx, handle] of this.transactions) {
				if (handle === args.handle) this.transactions.delete(tx);
			}
		} else if (
			args.tx !== null &&
			(answer as { transactionEnded?: boolean })?.transactionEnded
		) {
			this.transactions.delete(args.tx);
		}
	}

	private connect(): Promise<WebSocket> {
		return new Promise((connected, failed) => {
			let url: string | null = null;
			let isReady = false;
			let socket: WebSocket | null = null;

			const open = () => {
				if (socket || !url || !isReady) return;
				socket = new BunWebSocket(url, { headers: { Origin: ORIGIN } });
				socket.addEventListener('open', () => {
					socket!.send(
						JSON.stringify({
							subscribe: WRITTEN,
							target: { kind: 'Any' },
						}),
					);
					connected(socket!);
				});
				socket.addEventListener('error', () =>
					failed(new Error('[test] The harness refused the socket.')),
				);
				socket.addEventListener('message', event =>
					this.settle(JSON.parse(String(event.data)) as Answer),
				);
				socket.addEventListener('close', () => {
					this.isCut = true;
					for (const call of this.waiting.values())
						call.reject(new Error(ENDED));
					this.waiting.clear();
				});
			};

			this.reading = this.read(line => {
				url ??= LISTENING.exec(line)?.[0] ?? null;
				if (line.includes(READY)) isReady = true;
				open();
			}).then(() =>
				failed(
					new Error('[test] The harness ended before it listened.'),
				),
			);
		});
	}

	private async read(onLine: (line: string) => void): Promise<void> {
		const decoder = new TextDecoder();
		let buffer = '';

		for await (const chunk of this.process.stdout) {
			buffer += decoder.decode(chunk as Uint8Array, { stream: true });

			let end: number;
			while ((end = buffer.indexOf('\n')) !== -1) {
				const line = buffer.slice(0, end).trim();
				buffer = buffer.slice(end + 1);
				if (line !== '') onLine(line);
			}
		}
	}

	private settle(answer: Answer): void {
		if ('hello' in answer) return;
		if (answer.event) {
			CrateProcess.hear(answer.event.event, answer.event.payload);
			return;
		}
		const { id, ok, raw, err } = answer;
		if (id === null || id === undefined) {
			throw new Error(
				`[test] ${typeof err === 'string' ? err : err?.message}`,
			);
		}

		const waiting = this.waiting.get(id);
		this.waiting.delete(id);
		if (err) waiting?.reject(err);
		else
			waiting?.resolve(
				raw === undefined ? (ok ?? null) : fromBase64(raw),
			);
	}
}

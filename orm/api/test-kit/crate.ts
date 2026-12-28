import type { InvokeOptions } from '../../../ipc/shim/src/body';
import { CrateProcess } from './crate-process';

export type Wire = null | boolean | number | string | { blob: string };

/** What a call rejects with, as the Rust crate reports it. */
export interface CrateFailure {
	code: string;
	/** The columns the constraint names. */
	columns?: readonly string[];
	message: string;
	transactionEnded: boolean;
}

export interface Call {
	command: string;
	sql: string | null;
	params: Wire[];
	tx: number | null;
	/** Everything the command was given, as it arrived. */
	args: Record<string, any>;
}

/** Answers an `invoke` that is not the SQLite plugin's, as the app's own command or another plugin's would. */
export type Answer = (
	command: string,
	args: unknown,
	options?: InvokeOptions,
) => unknown;

let running: CrateProcess | null = null;

export const crate = {
	/** The one `invoke` reaches. */
	current: null as CrateProcess | null,

	/** The harness binary to run; unset, `ORM_HARNESS`, then the library's own build. */
	binary: null as string | null,

	/** Null sends every command to the harness binary, which answers the commands it registers. */
	answer: null as Answer | null,

	/**
	 * One crate for the whole run, reset between tests. Spawning the mock Tauri app costs
	 * about as much as a test does, so a process per test is the suite's whole runtime. One that
	 * has ended is replaced, so what ended it fails its own test alone.
	 */
	open(): CrateProcess {
		if (running?.hasEnded) {
			running.kill();
			running = null;
		}
		if (!running) {
			running = new CrateProcess(crate.binary ?? undefined);
			const started = running;
			process.on('exit', () => started.kill());
		}
		running.reset();
		return running;
	},

	/** Ends the run's crate and removes its files; the kit's preload calls it after the last test. */
	async close(): Promise<void> {
		const started = running;
		running = null;
		await started?.dispose();
	},
};

import type { CrateProcess } from '../../test-kit/crate-process';
import { rejection } from '../../test-kit/rejection';

/** Holds the crate's answer to each `run` whose SQL `holds` picks until `release`, and keeps how each held call ended. */
export class Held {
	readonly ended: Promise<unknown>[] = [];
	private readonly waiting: (() => void)[] = [];
	private readonly arrivals: { count: number; resolve(): void }[] = [];
	private open = false;

	constructor(
		private readonly crate: CrateProcess,
		private readonly holds: (sql: string) => boolean,
	) {
		const invoke = crate.invoke.bind(crate);
		crate.invoke = (command, args) => {
			const sql = (args as { sql?: string } | undefined)?.sql ?? '';
			if (this.open || !command.endsWith('|run') || !this.holds(sql))
				return invoke(command, args);
			const answer = new Promise<void>(resolve =>
				this.waiting.push(resolve),
			).then(() => invoke(command, args));
			this.ended.push(rejection(answer));
			for (const arrival of this.arrivals)
				if (this.ended.length >= arrival.count) arrival.resolve();
			return answer;
		};
	}

	/** Resolves once `count` calls are held. */
	reached(count: number): Promise<void> {
		if (this.ended.length >= count) return Promise.resolve();
		return new Promise(resolve => this.arrivals.push({ count, resolve }));
	}

	/** Sends every held call on, and every later one at once. */
	release(): void {
		this.open = true;
		for (const send of this.waiting.splice(0)) send();
	}

	/** What each held call ended with: its answer, or the error it rejected with. */
	settled(): Promise<unknown[]> {
		return Promise.all(this.ended);
	}

	/** Resolves once the crate has answered `count` calls of `run` whose SQL `picks` picks, held or not. */
	answered(picks: (sql: string) => boolean, count = 1): Promise<void> {
		const invoke = this.crate.invoke.bind(this.crate);
		let seen = 0;
		return new Promise(resolve => {
			this.crate.invoke = async (command, args) => {
				const answer = await invoke(command, args);
				const sql = (args as { sql?: string } | undefined)?.sql ?? '';
				if (command.endsWith('|run') && picks(sql) && ++seen === count)
					resolve();
				return answer;
			};
		});
	}

	restore(): void {
		delete (this.crate as { invoke?: unknown }).invoke;
	}
}

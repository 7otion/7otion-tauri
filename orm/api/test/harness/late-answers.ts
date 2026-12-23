import { afterEach } from 'bun:test';

import type { CrateProcess } from '../../test-kit/crate-process';

/** One answer kept back. */
export interface LateAnswer {
	/** Resolves once the crate has answered. */
	readonly given: Promise<void>;
	/** Hands the answer to the page. */
	release(): void;
}

/** Keeps answers of the crate back from the page: it has run the call by then, and others may see what it did. */
export class LateAnswers {
	private restore: (() => void) | null = null;

	private constructor(private readonly crate: () => CrateProcess) {}

	/** Registers the hook that hands the calls back to `crate` after each test. */
	static use(crate: () => CrateProcess): LateAnswers {
		const answers = new LateAnswers(crate);
		afterEach(() => {
			answers.restore?.();
			answers.restore = null;
		});
		return answers;
	}

	/** Keeps the answer of the next call that `begins` so: the start of a statement, or a command as `|commit`. */
	keep(begins: string): LateAnswer {
		const crate = this.crate();
		this.restore ??= () => delete (crate as { invoke?: unknown }).invoke;
		const invoke = crate.invoke.bind(crate);
		const given = Promise.withResolvers<void>();
		const released = Promise.withResolvers<void>();
		let isKept = false;
		crate.invoke = async (command, args) => {
			const { sql = '' } = (args ?? {}) as { sql?: string };
			const isMine =
				!isKept &&
				(begins.startsWith('|')
					? command.endsWith(begins)
					: sql.startsWith(begins));
			if (isMine) isKept = true;
			const answer = invoke(command, args);
			if (isMine) {
				await Promise.allSettled([answer]);
				given.resolve();
				await released.promise;
			}
			return answer;
		};
		return { given: given.promise, release: () => released.resolve() };
	}
}

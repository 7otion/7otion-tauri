import type { Model } from '../model/model';

/**
 * Keeps the writes of one model made outside a transaction in the order they were called: each is
 * a command of its own, and the crate may take them in another. A write waits until those before
 * it have the writer, not until they are over: a handler of theirs may be what called it.
 */
export class WriteOrder {
	/** The write of each model called last, until it has the writer. */
	private static readonly last = new WeakMap<Model, Promise<void>>();

	/** Runs `work` once the earlier writes of `models` have the writer; it calls `taken` when it has it itself. */
	static async inTurn<T>(
		models: readonly Model[],
		work: (taken: () => void) => Promise<T>,
	): Promise<T> {
		const earlier = models.flatMap(
			model => WriteOrder.last.get(model) ?? [],
		);
		let resolve!: () => void;
		const turn = new Promise<void>(resolved => (resolve = resolved));
		for (const model of models) WriteOrder.last.set(model, turn);
		const taken = () => {
			resolve();
			for (const model of models) {
				if (WriteOrder.last.get(model) === turn)
					WriteOrder.last.delete(model);
			}
		};

		try {
			if (earlier.length > 0) await Promise.all(earlier);
			return await work(taken);
		} finally {
			taken();
		}
	}
}

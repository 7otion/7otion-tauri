/** The same numbers for the same seed, so that a run that failed can be run again. */
export class Random {
	#state: number;

	constructor(seed: number) {
		this.#state = Math.imul(seed, 7919);
		// The first numbers of neighbouring seeds are much alike.
		for (let skipped = 0; skipped < 3; skipped++) this.next();
	}

	/** From 0 up to 1. */
	next(): number {
		this.#state = (Math.imul(this.#state, 1664525) + 1013904223) >>> 0;
		return this.#state / 2 ** 32;
	}

	/** A whole number, both ends included. */
	between(least: number, most: number): number {
		return Math.floor(least + this.next() * (most - least + 1));
	}

	pick<T>(choices: readonly T[]): T {
		return choices[this.between(0, choices.length - 1)]!;
	}

	/** Whether something happens that does in `share` of all cases. */
	happens(share: number): boolean {
		return this.next() < share;
	}
}

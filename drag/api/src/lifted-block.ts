/** Where a row stands in its list, from the list's top edge. */
export type RowSpan<Key> = {
	key: Key;
	top: number;
	/** The row's height and the gap below it. */
	extent: number;
};

/** The rows of a list lifted out of it as one block, and the order the list takes around it. */
export class LiftedBlock<Key> {
	readonly #offsets = new Map<Key, number>();
	readonly #others: RowSpan<Key>[] = [];
	readonly #middles: number[] = [];
	readonly #highest: number;
	readonly #lowest: number;
	#slot = -1;
	#top = 0;

	constructor(spans: readonly RowSpan<Key>[], lifted: ReadonlySet<Key>) {
		this.#highest = spans[0]?.top ?? 0;
		let top = this.#highest;
		let height = 0;
		for (const span of spans) {
			if (lifted.has(span.key)) {
				this.#offsets.set(span.key, height);
				height += span.extent;
				continue;
			}
			this.#others.push(span);
			this.#middles.push(top + span.extent / 2);
			top += span.extent;
		}
		this.#lowest = top;
	}

	get top(): number {
		return this.#top;
	}

	get keys(): Key[] {
		return [...this.#offsets.keys()];
	}

	get order(): Key[] {
		const others = this.#others.map(span => span.key);
		return [
			...others.slice(0, this.#slot),
			...this.keys,
			...others.slice(this.#slot),
		];
	}

	has(key: Key): boolean {
		return this.#offsets.has(key);
	}

	/** Where a lifted row stands in the block, from the block's top edge. */
	offsetOf(key: Key): number {
		return this.#offsets.get(key) ?? 0;
	}

	/** Moves the block, no further than the list's ends. Returns whether the order changed. */
	moveTo(top: number): boolean {
		this.#top = Math.min(Math.max(top, this.#highest), this.#lowest);
		const below = this.#middles.findIndex(middle => middle > this.#top);
		const slot = below === -1 ? this.#middles.length : below;
		if (slot === this.#slot) return false;
		this.#slot = slot;
		return true;
	}

	/** The top of every row in the current order, with the block let down into its slot. */
	settledTops(spans: readonly RowSpan<Key>[]): Map<Key, number> {
		const extents = new Map(spans.map(span => [span.key, span.extent]));
		const tops = new Map<Key, number>();
		let top = this.#highest;
		for (const key of this.order) {
			tops.set(key, top);
			top += extents.get(key) ?? 0;
		}
		return tops;
	}
}

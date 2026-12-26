import { LandingPlaces } from './landing-places';

/** Where a row stands in its list, from the list's top edge. */
export type RowSpan<Key> = {
	key: Key;
	top: number;
	/** The row's height and the gap below it. */
	extent: number;
};

/** Whether rows may be dropped between these two; null stands for the end of the list. */
export type DropRule<Key> = (above: Key | null, below: Key | null) => boolean;

/** The rows of a list lifted out of it as one block, and the order the list takes around it. */
export class LiftedBlock<Key> {
	readonly #offsets = new Map<Key, number>();
	readonly height: number;
	readonly #others: RowSpan<Key>[] = [];
	readonly #places: LandingPlaces;
	#slot = -1;
	#top = 0;

	constructor(
		spans: readonly RowSpan<Key>[],
		lifted: ReadonlySet<Key>,
		canDropBetween: DropRule<Key> = () => true,
	) {
		let height = 0;
		let origin = 0;
		for (const span of spans) {
			if (!lifted.has(span.key)) {
				this.#others.push(span);
				continue;
			}
			if (this.#offsets.size === 0) origin = this.#others.length;
			this.#offsets.set(span.key, height);
			height += span.extent;
		}
		this.height = height;
		const others = this.#others;
		this.#places = new LandingPlaces(
			others.map(span => span.extent),
			spans[0]?.top ?? 0,
			index =>
				index === origin ||
				canDropBetween(
					others[index - 1]?.key ?? null,
					others[index]?.key ?? null,
				),
		);
	}

	get top(): number {
		return this.#top;
	}

	get keys(): Key[] {
		return [...this.#offsets.keys()];
	}

	/** The keys around the block. */
	get others(): Key[] {
		return this.#others.map(span => span.key);
	}

	get order(): Key[] {
		const { others } = this;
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

	/** Moves the block, no further than the first and the last place it may take. Returns whether the order changed. */
	moveTo(top: number): boolean {
		this.#top = this.#places.within(top);
		const { index } = this.#places.nearest(this.#top)!;
		if (index === this.#slot) return false;
		this.#slot = index;
		return true;
	}
}

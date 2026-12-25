import type { Point } from './drag-session.svelte';
import { LiftedBlock, type DropRule, type RowSpan } from './lifted-block';
import type { Sorting } from './sorting';

/** Rows one below another, of any height. The lifted ones travel as one block. */
export class ColumnSorting<Key> implements Sorting<Key> {
	readonly #spans: readonly RowSpan<Key>[];
	readonly #block: LiftedBlock<Key>;
	readonly #grabbed: Key;
	#blockTop = $state(0);

	constructor(
		spans: readonly RowSpan<Key>[],
		lifted: ReadonlySet<Key>,
		grabbed: Key,
		canDropBetween: DropRule<Key>,
	) {
		this.#spans = spans;
		this.#block = new LiftedBlock(spans, lifted, canDropBetween);
		this.#grabbed = grabbed;
	}

	get keys(): Key[] {
		return this.#block.keys;
	}

	get order(): Key[] {
		return this.#block.order;
	}

	get heldOffsets(): Map<Key, Point> {
		return new Map(
			this.#spans.flatMap(({ key, top }) => {
				const heldTop = this.topOf(key);
				return heldTop === null
					? []
					: [[key, { x: 0, y: heldTop - top }]];
			}),
		);
	}

	get settledOffsets(): Map<Key, Point> {
		const tops = this.#block.settledTops(this.#spans);
		return new Map(
			this.#spans.map(({ key, top }) => [
				key,
				{ x: 0, y: tops.get(key)! - top },
			]),
		);
	}

	/** Where a lifted row is, from the list's top edge; null for every other row. */
	topOf(key: Key): number | null {
		if (!this.#block.has(key)) return null;
		return this.#blockTop + this.#block.offsetOf(key);
	}

	moveTo({ y }: Point): boolean {
		const isMoved = this.#block.moveTo(
			y - this.#block.offsetOf(this.#grabbed),
		);
		this.#blockTop = this.#block.top;
		return isMoved;
	}
}

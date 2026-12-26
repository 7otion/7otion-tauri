import type { Point } from './drag-session.svelte';
import { LiftedBlock, type DropRule, type RowSpan } from './lifted-block';
import type { RowStrip } from './row-strip';
import type { Sorting } from './sorting';

/** Rows one below another, of any height. The lifted ones travel as one block. */
export class ColumnSorting<Key> implements Sorting<Key> {
	readonly #strip: RowStrip<Key>;
	readonly #lifted: readonly RowSpan<Key>[];
	readonly #block: LiftedBlock<Key>;
	readonly #grabbed: Key;
	#blockTop = $state(0);

	constructor(
		strip: RowStrip<Key>,
		lifted: ReadonlySet<Key>,
		grabbed: Key,
		canDropBetween: DropRule<Key>,
	) {
		this.#strip = strip;
		this.#lifted = strip.rows.filter(row => lifted.has(row.key));
		this.#block = new LiftedBlock(strip.rows, lifted, canDropBetween);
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
			this.#lifted.map(({ key, top }) => [
				key,
				{ x: 0, y: this.topOf(key)! - top },
			]),
		);
	}

	get settledOffsets(): Map<Key, Point> {
		return this.#strip.offsetsIn(this.order);
	}

	get closedOffsets(): Map<Key, Point> {
		return this.#strip.offsetsIn(this.#block.others);
	}

	get closedHeight(): number {
		return this.#block.height;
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

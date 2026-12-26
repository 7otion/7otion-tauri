import type { Point } from './drag-session.svelte';
import { LiftedBlock, type DropRule } from './lifted-block';
import type { ListColumns } from './list-columns';
import type { Sorting } from './sorting';

/** Rows one below another, of any height. The lifted ones travel as one block. */
export class ColumnSorting<Key> implements Sorting<Key> {
	readonly #columns: ListColumns<Key>;
	readonly #block: LiftedBlock<Key>;
	readonly #grabbed: Key;
	/** The top left corner of the block. */
	#corner = $state.raw<Point>({ x: 0, y: 0 });

	constructor(
		columns: ListColumns<Key>,
		lifted: ReadonlySet<Key>,
		grabbed: Key,
		canDropBetween: DropRule<Key>,
	) {
		this.#columns = columns;
		this.#block = new LiftedBlock(columns.strip, lifted, canDropBetween);
		this.#grabbed = grabbed;
	}

	get keys(): Key[] {
		return this.#block.keys;
	}

	get order(): Key[] {
		return this.#block.order;
	}

	get heldOffsets(): Map<Key, Point> {
		const { x } = this.#corner;
		return new Map(
			this.keys.map(key => [
				key,
				this.#columns.offsetTo(key, { x, y: this.topOf(key)! }),
			]),
		);
	}

	get settledOffsets(): Map<Key, Point> {
		return this.#columns.offsetsIn(this.order);
	}

	get closedOffsets(): Map<Key, Point> {
		return this.#columns.offsetsIn(this.#block.others);
	}

	get closedHeight(): number {
		return this.#block.height;
	}

	/** Where a lifted row is, from the list's top edge; null for every other row. */
	topOf(key: Key): number | null {
		if (!this.#block.has(key)) return null;
		return this.#corner.y + this.#block.offsetOf(key);
	}

	moveTo({ x, y }: Point): boolean {
		const { height } = this.#block;
		const top = y - this.#block.offsetOf(this.#grabbed);
		const column = this.#columns.nearest(x);
		const isMoved = this.#block.moveTo(column.toStrip(top, height));
		this.#corner = {
			x: this.#columns.within(x),
			y: column.toList(this.#block.top),
		};
		return isMoved;
	}
}

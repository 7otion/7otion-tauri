import type { Point } from './drag-session.svelte';
import type { RowSpan } from './lifted-block';

/** Where the page shows a row, from the list's top left corner. */
export type PlacedRow<Key> = RowSpan<Key> & {
	left: number;
};

/** Rows are measured in whole pixels, so as many may be off by one or two in another order. */
const ROUNDING_PX = 2;

/** One of the columns a list is broken into, or the only one. */
class ListColumn {
	constructor(
		/** From the first column. */
		readonly left: number,
		/** From the list's top edge. */
		readonly top: number,
		/** Where in the strip it begins. */
		readonly start: number,
		/** Infinite for the last one, which has room for more. */
		readonly length: number,
	) {}

	/** A place in the strip for something of `height` held at `top`, no further than the column goes. */
	toStrip(top: number, height: number): number {
		const room = Math.max(this.length - height, 0);
		return this.start + Math.min(Math.max(top - this.top, 0), room);
	}

	toList(stripTop: number): number {
		return this.top + stripTop - this.start;
	}
}

/**
 * A list in the columns CSS breaks it into, which is one for most. Its rows are sorted as one
 * long strip, as if the columns stood below each other.
 */
export class ListColumns<Key> {
	/** The rows one below another, with `top` counted along the strip. */
	readonly strip: readonly RowSpan<Key>[];
	/** Where the strip begins, from the list's top edge. */
	readonly top: number;
	readonly #columns: readonly ListColumn[];
	readonly #homes = new Map<Key, { column: ListColumn; top: number }>();

	/** `rows` are those of each column, `paddingTop` is where a list without any begins. */
	constructor(rows: readonly (readonly PlacedRow<Key>[])[], paddingTop = 0) {
		const strip: RowSpan<Key>[] = [];
		const columns: ListColumn[] = [];
		const listLeft = ListColumns.leftOf(rows[0]);
		this.top = rows[0]?.[0]?.top ?? paddingTop;
		let start = this.top;
		for (const [at, inColumn] of rows.entries()) {
			const isLast = at === rows.length - 1;
			const length = inColumn.reduce((sum, row) => sum + row.extent, 0);
			const column = new ListColumn(
				ListColumns.leftOf(inColumn) - listLeft,
				inColumn[0]!.top,
				start,
				isLast ? Infinity : length,
			);
			columns.push(column);
			for (const { key, top, extent } of inColumn) {
				strip.push({ key, extent, top: start + top - column.top });
				this.#homes.set(key, { column, top });
			}
			start += length;
		}
		this.strip = strip;
		this.#columns = columns.length
			? columns
			: [new ListColumn(0, this.top, this.top, Infinity)];
	}

	/** The column whose left edge is nearest to `left`, measured from the first one. */
	nearest(left: number): ListColumn {
		return this.#columns.reduce((nearest, column) =>
			Math.abs(column.left - left) < Math.abs(nearest.left - left)
				? column
				: nearest,
		);
	}

	/** `left`, no further out than the outermost columns. */
	within(left: number): number {
		const lefts = this.#columns.map(column => column.left);
		return Math.min(Math.max(left, Math.min(...lefts)), Math.max(...lefts));
	}

	/** How far `key`'s row is from its own place when it is at `place`. */
	offsetTo(key: Key, { x, y }: Point): Point {
		const { column, top } = this.#homes.get(key)!;
		return { x: x - column.left, y: y - top };
	}

	/**
	 * How far each row is from its own place once they stand in `order`, where null stands for
	 * an empty place of `room`.
	 */
	offsetsIn(order: readonly (Key | null)[], room = 0): Map<Key, Point> {
		const extents = new Map(this.strip.map(row => [row.key, row.extent]));
		const offsets = new Map<Key, Point>();
		let at = 0;
		let filled = 0;
		for (const key of order) {
			const extent = key === null ? room : extents.get(key)!;
			const { length } = this.#columns[at]!;
			if (filled > 0 && filled + extent > length + ROUNDING_PX) {
				at += 1;
				filled = 0;
			}
			const { left, top } = this.#columns[at]!;
			if (key !== null)
				offsets.set(
					key,
					this.offsetTo(key, { x: left, y: top + filled }),
				);
			filled += extent;
		}
		return offsets;
	}

	/** Rows of one column may be indented. */
	private static leftOf(rows: readonly { left: number }[] = []): number {
		return rows.length ? Math.min(...rows.map(({ left }) => left)) : 0;
	}
}

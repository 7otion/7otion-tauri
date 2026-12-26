import type { Point } from './drag-session.svelte';

/** How the page fills the columns around a list. */
export type ColumnFill = {
	/** Of each column; null where the page evens them out. */
	height: number | null;
	/** How many there are when they are evened out. */
	count: number;
	/** What stands above the first row in its column. */
	above: number;
	/** What the list has below its last row, which has to fit in the same column. */
	below: number;
	/** From the left edge of a column to that of the next; negative from right to left. */
	pitch: number;
	/** Between two rows, besides their margins; null where the larger margin swallows the other. */
	gap: number | null;
};

/** What the page goes by when it breaks a list. */
export type ColumnRow = {
	height: number;
	marginTop: number;
	marginBottom: number;
	/** Whether it goes on in the next column itself, as one that is higher than a column. */
	isSplit: boolean;
};

/** Less than any step the page is laid out in. */
const ROUNDING_PX = 0.01;

/** The space between two rows one below the other. */
function spaceBetween(
	{ marginBottom }: ColumnRow,
	{ marginTop }: ColumnRow,
	gap: number | null,
): number {
	if (gap !== null) return marginBottom + gap + marginTop;
	const margins = [marginBottom, marginTop, 0];
	return Math.max(...margins) + Math.min(...margins);
}

/** Puts rows one below another, and on in the next column where one does not fit. */
class ColumnFilling {
	column = 0;
	/** How much higher the columns would have to be for one more row to stay in its own. */
	shortage = Infinity;
	readonly #fill: ColumnFill;
	readonly #height: number;
	#filled: number;
	#last: ColumnRow | null = null;

	constructor(fill: ColumnFill, height: number) {
		this.#fill = fill;
		this.#height = height;
		this.#filled = fill.above;
	}

	copy(): ColumnFilling {
		const copy = new ColumnFilling(this.#fill, this.#height);
		copy.column = this.column;
		copy.#filled = this.#filled;
		copy.#last = this.#last;
		return copy;
	}

	/** Adds the rows up to the last of the list. */
	finish(rows: readonly ColumnRow[]): Point[] {
		const { below } = this.#fill;
		return rows.map((row, at) =>
			this.add(row, at === rows.length - 1 ? below : 0),
		);
	}

	/** Returns where the row stands, from the top left corner of the first column. */
	add(row: ColumnRow, below = 0): Point {
		const { pitch, gap } = this.#fill;
		const height = this.#height;
		let top = this.#filled;
		if (this.#last) top += spaceBetween(this.#last, row, gap);
		const excess = top + row.height + below - height;
		if (excess > ROUNDING_PX && top > 0) {
			this.shortage = Math.min(this.shortage, excess);
			this.column += 1;
			top = 0;
		}
		const place = { x: this.column * pitch, y: top };
		this.#filled = top + row.height;
		if (row.isSplit) {
			this.column += Math.floor(this.#filled / height);
			this.#filled %= height;
		}
		this.#last = row;
		return place;
	}
}

/** The columns CSS breaks a list over, filled with rows as the page would. */
export class PageColumns {
	readonly #fill: ColumnFill;

	constructor(fill: ColumnFill) {
		this.#fill = fill;
	}

	/** Where each of the rows stands, from the top left corner of the first column. */
	place(rows: readonly ColumnRow[]): Point[] {
		return new ColumnFilling(this.#fill, this.heightFor(rows)).finish(rows);
	}

	/**
	 * Where the row of `block` at `at` stands with the block before each of `rows`, and after
	 * the last. Columns that are evened out are taken to be as high for all of these.
	 */
	placesAmong(
		rows: readonly ColumnRow[],
		block: readonly ColumnRow[],
		at: number,
	): Point[] {
		const height = this.heightFor([...rows, ...block]);
		const filling = new ColumnFilling(this.#fill, height);
		const places = rows.map(row => {
			const tried = filling.copy();
			const place = block.map(each => tried.add(each))[at]!;
			filling.add(row);
			return place;
		});
		return [...places, filling.finish(block)[at]!];
	}

	/** How far down each row of `block` is while it is carried in one piece. */
	topsIn(block: readonly ColumnRow[]): number[] {
		const fill = { ...this.#fill, above: 0 };
		const filling = new ColumnFilling(fill, Infinity);
		return block.map(row => filling.add(row).y);
	}

	/** What `block` takes among other rows. */
	roomFor(block: readonly ColumnRow[]): number {
		const { gap } = this.#fill;
		return block.reduce((room, row, at) => {
			// The row that follows the block is taken to have the margin of its first.
			const next = block[at + 1] ?? block[0]!;
			return room + row.height + spaceBetween(row, next, gap);
		}, 0);
	}

	/** Of the columns; the least that takes all rows where the page evens them out. */
	private heightFor(rows: readonly ColumnRow[]): number {
		const { height, count, above } = this.#fill;
		if (height !== null) return height;
		const tallest = rows.reduce(
			(most, row) => Math.max(most, row.height),
			0,
		);
		const total = rows.reduce((sum, row) => sum + row.height, above);
		let evened = Math.max(tallest, total / count);
		for (;;) {
			const filling = new ColumnFilling(this.#fill, evened);
			filling.finish(rows);
			if (filling.column < count) return evened;
			evened += filling.shortage;
		}
	}
}

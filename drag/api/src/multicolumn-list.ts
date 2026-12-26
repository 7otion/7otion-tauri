import type { Point } from './drag-session.svelte';
import type { Landing } from './landings';
import type { ColumnRow, PageColumns } from './page-columns';

export type MulticolumnRow<Key> = ColumnRow & {
	key: Key;
	/** Where the page shows it, from the list's top left corner. */
	home: Point;
};

/** A list CSS breaks over several columns, and where its rows stand in any other order. */
export class MulticolumnList<Key> {
	readonly columns: PageColumns;
	readonly rows: ReadonlyMap<Key, MulticolumnRow<Key>>;
	/** Where each row stands in the columns now. */
	readonly #own: ReadonlyMap<Key, Point>;

	constructor(columns: PageColumns, rows: readonly MulticolumnRow<Key>[]) {
		this.columns = columns;
		this.rows = new Map(rows.map(row => [row.key, row]));
		const places = columns.place(rows);
		this.#own = new Map(rows.map(({ key }, at) => [key, places[at]!]));
	}

	/**
	 * How far each row is from its own place once they stand in `order`, with `block` of another
	 * list before the one at `index`. Both places are worked out, so what the page adds to them,
	 * such as an indent, cancels out.
	 */
	offsetsIn(
		order: readonly Key[],
		block: readonly ColumnRow[] = [],
		index = 0,
	): Map<Key, Point> {
		const rows = this.rowsOf(order);
		const places = this.columns.place([
			...rows.slice(0, index),
			...block,
			...rows.slice(index),
		]);
		places.splice(index, block.length);
		return new Map(
			rows.map(({ key }, at) => {
				const { x, y } = places[at]!;
				const own = this.#own.get(key)!;
				return [key, { x: x - own.x, y: y - own.y }];
			}),
		);
	}

	/**
	 * Where the row of `block` at `at` stands for each place the block may take among `keys`,
	 * indented as the row of `like` is.
	 */
	placesFor(
		block: readonly ColumnRow[],
		at: number,
		keys: readonly Key[],
		like: Key,
	): Landing[] {
		const { home } = this.rows.get(like)!;
		const own = this.#own.get(like)!;
		return this.columns
			.placesAmong(this.rowsOf(keys), block, at)
			.map(({ x, y }, index) => ({
				index,
				x: x + home.x - own.x,
				y: y + home.y - own.y,
			}));
	}

	/** Where a line shows each place; one between two columns has a line in both. */
	linesBetween(): Landing[] {
		const lines: Landing[] = [];
		let before: MulticolumnRow<Key> | null = null;
		for (const [index, row] of [...this.rows.values(), null].entries()) {
			const start = row && this.lineAt(row, row.home.y);
			const end =
				before && this.lineAt(before, before.home.y + before.height);
			if (end && end.x !== start?.x) lines.push({ index, ...end });
			if (start) lines.push({ index, ...start });
			before = row;
		}
		return lines;
	}

	private lineAt({ key }: MulticolumnRow<Key>, y: number): Point {
		return { x: this.#own.get(key)!.x, y };
	}

	private rowsOf(keys: readonly Key[]): MulticolumnRow<Key>[] {
		return keys.flatMap(key => this.rows.get(key) ?? []);
	}
}

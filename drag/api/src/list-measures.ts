import { untrack } from 'svelte';

import type { DragListOptions } from './drag-list-options';
import type { Point } from './drag-session.svelte';
import { ListColumns } from './list-columns';
import type { ListOnPage } from './list-on-page';
import type { RowElements } from './row-elements';

/** Something on the page, which moves on while this stays as it was. */
export type Box = {
	left: number;
	top: number;
	width: number;
	height: number;
};

/** Where the rows of a list are and how large, as they are when asked. */
export class ListMeasures<Key> {
	readonly #page: ListOnPage;
	readonly #rows: RowElements<Key> | null;
	readonly #options: DragListOptions<Key>;

	/** `rows` are null for a virtual list. */
	constructor(
		page: ListOnPage,
		rows: RowElements<Key> | null,
		options: DragListOptions<Key>,
	) {
		this.#page = page;
		this.#rows = rows;
		this.#options = options;
	}

	/** As wide as the list, or the column of it the row is in, unless it is a grid. */
	boxOf(row: HTMLElement): Box {
		const { left, top, width, height } = row.getBoundingClientRect();
		if (this.isGrid) return { left, top, width, height };
		const part = this.#page.partAt(left + width / 2);
		return { left: part.left, top, width: part.width, height };
	}

	/** Of a row that is grabbed from outside the list. */
	boxAround(origin: Point, key: Key): Box {
		if (this.isGrid) {
			const { width, height } = this.takeRows()!.sizeOf(key);
			const left = origin.x - width / 2;
			return { left, top: origin.y - height / 2, width, height };
		}
		const { left, width } = this.#page.firstPart;
		const height = this.heightOf(key);
		return { left, top: origin.y - height / 2, width, height };
	}

	/** Of the rows of `keys` one below another. */
	totalHeightOf(keys: readonly Key[]): number {
		const rows = this.takeRows();
		if (rows) return rows.totalHeightOf(keys);
		return keys.reduce((sum, key) => sum + this.heightOf(key), 0);
	}

	columns(): ListColumns<Key> {
		const rows = this.takeRows();
		if (rows) return new ListColumns(rows.columns());
		const { heightOf, paddingTop = 0 } = this.#options.virtual!;
		let top = paddingTop;
		const column = untrack(this.#options.keys).map(key => {
			const row = { key, left: 0, top, extent: heightOf(key) };
			top += row.extent;
			return row;
		});
		return new ListColumns(column.length ? [column] : [], paddingTop);
	}

	/** Of a grid: where each item's own place is, from the list's top left corner. */
	homes(): Map<Key, Point> {
		return this.takeRows()!.homes();
	}

	private get isGrid(): boolean {
		return this.#options.layout === 'grid';
	}

	private heightOf(key: Key): number {
		const { virtual } = this.#options;
		return virtual
			? virtual.heightOf(key)
			: this.takeRows()!.sizeOf(key).height;
	}

	/** The rows as they now are. */
	private takeRows(): RowElements<Key> | null {
		this.#rows?.take(untrack(this.#options.keys));
		return this.#rows;
	}
}

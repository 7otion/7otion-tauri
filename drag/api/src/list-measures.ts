import { untrack } from 'svelte';

import { ColumnLandings } from './column-landings';
import { ColumnSorting } from './column-sorting.svelte';
import { ColumnsAround } from './columns-around';
import type { DragListOptions } from './drag-list-options';
import type { Drag, Point } from './drag-session.svelte';
import { GridSorting } from './grid-sorting';
import type { Landings } from './landings';
import type { DropRule } from './lifted-block';
import type { ListOnPage } from './list-on-page';
import { MulticolumnLandings } from './multicolumn-landings';
import { MulticolumnList } from './multicolumn-list';
import { MulticolumnSorting } from './multicolumn-sorting';
import { PageColumns } from './page-columns';
import type { RowElements } from './row-elements';
import { RowStrip } from './row-strip';
import type { Sorting } from './sorting';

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

	/** Of a row that is grabbed from outside the list. */
	boxAround(origin: Point, key: Key): Box {
		if (this.isGrid) {
			const { width, height } = this.takeRows()!.sizeOf(key);
			const left = origin.x - width / 2;
			return { left, top: origin.y - height / 2, width, height };
		}
		const { left, width } = this.#page.firstPart;
		const height = this.heightsOf([key]).get(key)!;
		return { left, top: origin.y - height / 2, width, height };
	}

	heightsOf(keys: readonly Key[]): Map<Key, number> {
		const { virtual } = this.#options;
		if (virtual)
			return new Map(keys.map(key => [key, virtual.heightOf(key)]));
		const rows = this.takeRows()!;
		return new Map(keys.map(key => [key, rows.sizeOf(key).height]));
	}

	sortingFor(
		lifted: ReadonlySet<Key>,
		grabbed: Key,
		canDropBetween: DropRule<Key>,
	): Sorting<Key> {
		if (this.isGrid)
			return new GridSorting(
				this.homes(),
				lifted,
				grabbed,
				canDropBetween,
				this.#options.makeRoom,
			);
		const list = this.multicolumnList();
		return list
			? new MulticolumnSorting(list, lifted, grabbed, canDropBetween)
			: new ColumnSorting(this.strip(), lifted, grabbed, canDropBetween);
	}

	/** For the rows of `drag`, which are of another list. */
	landingsFor(
		drag: Drag,
		makesRoom: boolean,
		canDropBetween: DropRule<Key>,
	): Landings<Key> {
		const list = this.multicolumnList();
		if (list)
			return new MulticolumnLandings(
				list,
				drag,
				makesRoom,
				canDropBetween,
			);
		const strip = this.strip();
		const gap = this.#rows?.gap ?? null;
		return new ColumnLandings(strip, drag, makesRoom, gap, canDropBetween);
	}

	/** How far each row is from its own place once they stand in `order`. */
	offsetsIn(order: readonly Key[]): Map<Key, Point> {
		if (this.isGrid) return this.gridOffsetsIn(order);
		return (this.multicolumnList() ?? this.strip()).offsetsIn(order);
	}

	private gridOffsetsIn(order: readonly Key[]): Map<Key, Point> {
		const homes = this.homes();
		const cells = [...homes.values()];
		const shown = order.filter(key => homes.has(key));
		return new Map(
			shown.map((key, at) => {
				const [cell, home] = [cells[at]!, homes.get(key)!];
				return [key, { x: cell.x - home.x, y: cell.y - home.y }];
			}),
		);
	}

	/** Null for a list that is in no columns, and for an empty one. */
	private multicolumnList(): MulticolumnList<Key> | null {
		if (!this.#rows) return null;
		const around = ColumnsAround.of(this.#page.element);
		if (!around) return null;
		const rows = this.takeRows()!.multicolumnRows();
		if (!rows.length) return null;
		return new MulticolumnList(new PageColumns(around.fill), rows);
	}

	private strip(): RowStrip<Key> {
		const rows = this.takeRows();
		if (rows) return new RowStrip(rows.spans());
		const { heightOf, paddingTop = 0 } = this.#options.virtual!;
		let top = paddingTop;
		const spans = untrack(this.#options.keys).map(key => {
			const span = { key, top, extent: heightOf(key) };
			top += span.extent;
			return span;
		});
		return new RowStrip(spans, paddingTop);
	}

	/** Of a grid: where each item's own place is, from the list's top left corner. */
	private homes(): Map<Key, Point> {
		return this.takeRows()!.homes();
	}

	private get isGrid(): boolean {
		return this.#options.layout === 'grid';
	}

	/** The rows as they now are. */
	private takeRows(): RowElements<Key> | null {
		this.#rows?.take(untrack(this.#options.keys));
		return this.#rows;
	}
}

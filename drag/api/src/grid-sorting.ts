import type { Point } from './drag-session.svelte';
import { GridCells, type GridSpot } from './grid-cells';
import { GridOrders, type MakeRoom } from './grid-orders';
import type { DropRule } from './lifted-block';
import type { Sorting } from './sorting';

/** How much nearer another spot has to be, or a trembling hand would send the others back and forth. */
const STICKINESS_PX = 8;

/**
 * Items of one size in rows and columns. The cells stay where they are, and the items change
 * between them. It goes by where each stands without the drag, so all are back in their own
 * cells once the grabbed one is.
 */
export class GridSorting<Key> implements Sorting<Key> {
	readonly keys: Key[];
	readonly closedOffsets = new Map<Key, Point>();
	readonly closedHeight = 0;
	readonly #grabbed: Key;
	/** The top left corner of the cell each item has without the drag. */
	readonly #homes: ReadonlyMap<Key, Point>;
	readonly #cells: GridCells;
	readonly #orders: GridOrders<Key>;
	#order: Key[] = [];
	#spot: GridSpot | null = null;
	/** Whether the grabbed item left its own row or its own column last. */
	#isRowFirst = true;
	/** Where the grabbed item is held. */
	#corner: Point = { x: 0, y: 0 };

	/** `homes` in the order of the items, from the list's top left corner. */
	constructor(
		homes: ReadonlyMap<Key, Point>,
		lifted: ReadonlySet<Key>,
		grabbed: Key,
		canDropBetween: DropRule<Key>,
		makeRoom: MakeRoom = 'on-the-way',
	) {
		const all = [...homes.keys()];
		this.keys = all.filter(key => lifted.has(key));
		this.#grabbed = grabbed;
		this.#homes = homes;
		this.#cells = new GridCells([...homes.values()]);
		this.#orders = new GridOrders(
			this.#cells,
			all,
			this.keys,
			grabbed,
			canDropBetween,
			makeRoom,
		);
	}

	get order(): Key[] {
		return this.#order;
	}

	get heldOffsets(): Map<Key, Point> {
		return new Map([
			[this.#grabbed, this.offsetTo(this.#grabbed, this.#corner)],
		]);
	}

	get settledOffsets(): Map<Key, Point> {
		return new Map(
			this.#order.map((key, cell) => [
				key,
				this.offsetTo(key, this.#cells.corners[cell]!),
			]),
		);
	}

	moveTo(corner: Point): boolean {
		this.#corner = this.#cells.within(corner);
		const before = this.#spot;
		const nearest = this.#cells.nearestSpot(this.#corner);
		if (before && !this.isClearlyNearer(nearest, before)) return false;
		this.#isRowFirst = this.turnsOutOfRow(before, nearest);
		this.#spot = nearest;
		const order = this.#orders.orderFor(nearest.cell, this.#isRowFirst);
		const isChanged = order.some((key, cell) => key !== this.#order[cell]);
		this.#order = order;
		return isChanged;
	}

	/** The way to a cell in another row and column goes the way the item was carried. */
	private turnsOutOfRow(before: GridSpot | null, next: GridSpot): boolean {
		const home = this.#homes.get(this.#grabbed)!;
		const isInHomeRow = before?.corner.y === home.y;
		const isInHomeColumn = before?.corner.x === home.x;
		const isStraight = next.corner.x === home.x || next.corner.y === home.y;
		if (isStraight || isInHomeRow) return true;
		return isInHomeColumn ? false : this.#isRowFirst;
	}

	private isClearlyNearer(spot: GridSpot, other: GridSpot): boolean {
		const gain =
			GridCells.distance(other.corner, this.#corner) -
			GridCells.distance(spot.corner, this.#corner);
		return gain >= STICKINESS_PX;
	}

	private offsetTo(key: Key, corner: Point): Point {
		const home = this.#homes.get(key)!;
		return { x: corner.x - home.x, y: corner.y - home.y };
	}
}

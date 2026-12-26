import type { Point } from './drag-session.svelte';
import type { DropRule } from './lifted-block';
import type { MulticolumnList } from './multicolumn-list';
import { MulticolumnPlaces } from './multicolumn-places';
import type { Sorting } from './sorting';

/** Rows of a list CSS breaks over several columns, broken anew for each order as the page will do it. */
export class MulticolumnSorting<Key> implements Sorting<Key> {
	readonly keys: Key[];
	readonly closedHeight: number;
	readonly #list: MulticolumnList<Key>;
	readonly #others: readonly Key[];
	/** How far below the grabbed row each of the lifted ones is carried. */
	readonly #below: ReadonlyMap<Key, number>;
	/** Where the grabbed row stands for each place the lifted ones may take. */
	readonly #places: MulticolumnPlaces;
	#index = -1;
	/** The top left corner of the grabbed row. */
	#corner: Point = { x: 0, y: 0 };

	constructor(
		list: MulticolumnList<Key>,
		lifted: ReadonlySet<Key>,
		grabbed: Key,
		canDropBetween: DropRule<Key>,
	) {
		const all = [...list.rows.keys()];
		const others = all.filter(key => !lifted.has(key));
		this.#list = list;
		this.#others = others;
		this.keys = all.filter(key => lifted.has(key));
		const block = this.keys.map(key => list.rows.get(key)!);
		const at = this.keys.indexOf(grabbed);
		const tops = list.columns.topsIn(block);
		this.closedHeight = list.columns.roomFor(block);
		this.#below = new Map(
			this.keys.map((key, index) => [key, tops[index]! - tops[at]!]),
		);
		const origin = all.indexOf(this.keys[0]!);
		this.#places = new MulticolumnPlaces(
			list.placesFor(block, at, others, grabbed),
			index =>
				index === origin ||
				canDropBetween(
					others[index - 1] ?? null,
					others[index] ?? null,
				),
		);
	}

	get order(): Key[] {
		const others = this.#others;
		return [
			...others.slice(0, this.#index),
			...this.keys,
			...others.slice(this.#index),
		];
	}

	get heldOffsets(): Map<Key, Point> {
		const { x, y } = this.#corner;
		return new Map(
			this.keys.map(key => {
				const { home } = this.#list.rows.get(key)!;
				const top = y + this.#below.get(key)!;
				return [key, { x: x - home.x, y: top - home.y }];
			}),
		);
	}

	get settledOffsets(): Map<Key, Point> {
		return this.#list.offsetsIn(this.order);
	}

	get closedOffsets(): Map<Key, Point> {
		return this.#list.offsetsIn(this.#others);
	}

	moveTo(corner: Point): boolean {
		const { index, x } = this.#places.nearest(corner)!;
		this.#corner = this.#places.within(corner, x);
		if (index === this.#index) return false;
		this.#index = index;
		return true;
	}
}

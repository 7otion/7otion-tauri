import type { GridCells } from './grid-cells';
import type { DropRule } from './lifted-block';

/** A diagonal step looks like a jump, so it counts this much more than straight ones. */
const DIAGONAL_WEIGHT = 2;

type Side = 'first' | 'last';

/**
 * How the others make room for the grabbed item: only those on its way, straight towards where it
 * came from, or all between its old and its new place, which move on by one and keep their order.
 */
export type MakeRoom = 'on-the-way' | 'in-order';

/**
 * The orders the items of a grid can take around the lifted ones. Where making room on the way
 * would part what belongs together, the order counts in which the others move least.
 */
export class GridOrders<Key> {
	readonly #cells: GridCells;
	readonly #home: readonly Key[];
	readonly #homeCells: ReadonlyMap<Key, number>;
	readonly #lifted: readonly Key[];
	readonly #grabbed: Key;
	readonly #others: readonly Key[];
	/** Before which of the others the lifted ones may be dropped. */
	readonly #openIndexes: readonly number[];
	/** The others, those together that nothing may be dropped between. */
	readonly #groups: readonly (readonly Key[])[];
	readonly #makeRoom: MakeRoom;

	constructor(
		cells: GridCells,
		home: readonly Key[],
		lifted: readonly Key[],
		grabbed: Key,
		canDropBetween: DropRule<Key>,
		makeRoom: MakeRoom,
	) {
		this.#makeRoom = makeRoom;
		this.#cells = cells;
		this.#home = home;
		this.#homeCells = new Map(home.map((key, cell) => [key, cell]));
		this.#lifted = lifted;
		this.#grabbed = grabbed;
		const isLifted = new Set(lifted);
		this.#others = home.filter(key => !isLifted.has(key));
		this.#openIndexes = this.findOpenIndexes(canDropBetween);
		this.#groups = this.findGroups();
	}

	/** The order with the grabbed item in `target`, or as near to it as the items may be dropped. */
	orderFor(target: number, isRowFirst: boolean): Key[] {
		const cell = this.reachable(target);
		if (this.#makeRoom === 'in-order') return this.inLine(cell);
		const from = this.#homeCells.get(this.#grabbed)!;
		const straight = [isRowFirst, !isRowFirst]
			.map(isRow => this.#cells.route(from, cell, isRow))
			.filter(route => route !== null)
			.map(route => this.along(route));
		const [first] = straight;
		if (first && this.isAllowed(first)) return first;
		const [best] = [
			...straight.map(order => this.gathered(order, 'first', cell)),
			...straight.map(order => this.gathered(order, 'last', cell)),
			this.inLine(cell),
		]
			.filter(order => this.isAllowed(order))
			.map(order => ({
				order,
				miss: this.missOf(order, cell),
				effort: this.effortOf(order),
			}))
			.sort((a, b) => a.miss - b.miss || a.effort - b.effort);
		return best!.order;
	}

	/** The cell nearest to `target` that leaves room for the items carried before and after the grabbed one. */
	private reachable(target: number): number {
		const before = this.#lifted.indexOf(this.#grabbed);
		const after = this.#lifted.length - 1 - before;
		return Math.min(
			Math.max(target, before),
			this.#home.length - 1 - after,
		);
	}

	/** Each item the grabbed one passes on `route` takes one step towards where it came from. */
	private along(route: readonly number[]): Key[] {
		const order = [...this.#home];
		for (const [at, passed] of route.entries())
			order[passed] = this.#home[route[at + 1] ?? route[0]!]!;
		return order;
	}

	/** `order` with each group together where the first or the last of it is, and the lifted items at `cell`. */
	private gathered(order: readonly Key[], side: Side, cell: number): Key[] {
		const places = new Map(order.map((key, at) => [key, at]));
		const placeOf = (group: readonly Key[]) =>
			side === 'first'
				? Math.min(...group.map(key => places.get(key)!))
				: Math.max(...group.map(key => places.get(key)!));
		const groups = this.#groups
			.map(keys => ({ keys, at: placeOf(keys) }))
			.sort((a, b) => a.at - b.at)
			.map(({ keys }) => keys);
		const ends = [0];
		for (const group of groups) ends.push(ends.at(-1)! + group.length);
		return this.withLifted(groups.flat(), ends, cell);
	}

	/** All between the old and the new place move on by one, over the ends of rows and columns. */
	private inLine(cell: number): Key[] {
		return this.withLifted(this.#others, this.#openIndexes, cell);
	}

	/** `others` with the lifted items at the one of `indexes` that brings the grabbed one nearest to `cell`. */
	private withLifted(
		others: readonly Key[],
		indexes: readonly number[],
		cell: number,
	): Key[] {
		const grabbedAt = this.#lifted.indexOf(this.#grabbed);
		const missOf = (index: number) => this.stepsTo(index + grabbedAt, cell);
		const nearest = indexes.reduce((best, index) =>
			missOf(index) < missOf(best) ? index : best,
		);
		return [
			...others.slice(0, nearest),
			...this.#lifted,
			...others.slice(nearest),
		];
	}

	private isAllowed(order: readonly Key[]): boolean {
		const others = this.#others;
		const open = this.#openIndexes;
		if (open[0] !== 0 && order[0] !== others[0]) return false;
		if (open.at(-1) !== others.length && order.at(-1) !== others.at(-1))
			return false;
		const places = new Map(order.map((key, at) => [key, at]));
		return [this.#lifted, ...this.#groups].every(group =>
			group.every(
				(key, at) => order[places.get(group[0]!)! + at] === key,
			),
		);
	}

	/** How far the grabbed item would be from `cell`. */
	private missOf(order: readonly Key[], cell: number): number {
		return this.stepsTo(order.indexOf(this.#grabbed), cell);
	}

	private effortOf(order: readonly Key[]): number {
		const places = new Map(order.map((key, cell) => [key, cell]));
		let effort = 0;
		for (const key of this.#others) {
			const { columns, rows } = this.#cells.stepsBetween(
				this.#homeCells.get(key)!,
				places.get(key)!,
			);
			const isDiagonal = columns > 0 && rows > 0;
			effort += (columns + rows) * (isDiagonal ? DIAGONAL_WEIGHT : 1);
		}
		return effort;
	}

	private stepsTo(from: number, cell: number): number {
		const { columns, rows } = this.#cells.stepsBetween(from, cell);
		return columns + rows;
	}

	private findOpenIndexes(canDropBetween: DropRule<Key>): number[] {
		const others = this.#others;
		// Where the lifted ones come from is always open.
		const origin = this.#homeCells.get(this.#lifted[0]!);
		return [...others.keys(), others.length].filter(
			index =>
				index === origin ||
				canDropBetween(
					others[index - 1] ?? null,
					others[index] ?? null,
				),
		);
	}

	private findGroups(): Key[][] {
		const open = new Set(this.#openIndexes);
		const groups: Key[][] = [];
		for (const [index, key] of this.#others.entries()) {
			if (index === 0 || open.has(index)) groups.push([key]);
			else groups.at(-1)!.push(key);
		}
		return groups;
	}
}

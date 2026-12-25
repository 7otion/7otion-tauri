import type { Point } from './drag-session.svelte';

/** A spot an item can be held at, and the cell it then takes. */
export type GridSpot = {
	corner: Point;
	cell: number;
};

/** The cells of a grid by their top left corners, numbered as the page fills them, by rows or by columns. */
export class GridCells {
	readonly corners: readonly Point[];
	readonly #spots: readonly GridSpot[];
	/** The number of each column by its left edge, and of each row by its top edge. */
	readonly #columns: ReadonlyMap<number, number>;
	readonly #rows: ReadonlyMap<number, number>;

	constructor(corners: readonly Point[]) {
		this.corners = corners;
		this.#spots = [
			...corners.map((corner, cell) => ({ corner, cell })),
			...this.emptyCorners().map(corner => ({
				corner,
				cell: corners.length - 1,
			})),
		];
		this.#columns = GridCells.numbered(corners.map(({ x }) => x));
		this.#rows = GridCells.numbered(corners.map(({ y }) => y));
	}

	/** `corner`, no further out than the outermost cells. */
	within({ x, y }: Point): Point {
		const lefts = [...this.#columns.keys()];
		const tops = [...this.#rows.keys()];
		return {
			x: Math.min(Math.max(x, lefts.at(0)!), lefts.at(-1)!),
			y: Math.min(Math.max(y, tops.at(0)!), tops.at(-1)!),
		};
	}

	nearestSpot(corner: Point): GridSpot {
		return this.#spots.reduce((nearest, spot) =>
			GridCells.distance(spot.corner, corner) <
			GridCells.distance(nearest.corner, corner)
				? spot
				: nearest,
		);
	}

	/** How many columns and rows lie between two cells. */
	stepsBetween(
		one: number,
		other: number,
	): { columns: number; rows: number } {
		const { x: left, y: top } = this.corners[one]!;
		const { x, y } = this.corners[other]!;
		return {
			columns: Math.abs(this.#columns.get(x)! - this.#columns.get(left)!),
			rows: Math.abs(this.#rows.get(y)! - this.#rows.get(top)!),
		};
	}

	/**
	 * The cells passed on the way between two, both included: along the row and then the column,
	 * or the other way round. Null when it would turn where there is no cell.
	 */
	route(from: number, to: number, isRowFirst: boolean): number[] | null {
		const start = this.corners[from]!;
		const end = this.corners[to]!;
		const turn = isRowFirst
			? { x: end.x, y: start.y }
			: { x: start.x, y: end.y };
		const turnCell = this.corners.findIndex(
			({ x, y }) => x === turn.x && y === turn.y,
		);
		if (turnCell === -1) return null;
		return [
			...this.straight(from, turnCell),
			...this.straight(turnCell, to).slice(1),
		];
	}

	static distance(one: Point, other: Point): number {
		return Math.hypot(one.x - other.x, one.y - other.y);
	}

	/** The cells between two in one row or one column, both included. */
	private straight(from: number, to: number): number[] {
		const start = this.corners[from]!;
		const end = this.corners[to]!;
		const isBetween = (value: number, one: number, other: number) =>
			value >= Math.min(one, other) && value <= Math.max(one, other);
		return [...this.corners.keys()]
			.filter(cell => {
				const { x, y } = this.corners[cell]!;
				return (
					isBetween(x, start.x, end.x) && isBetween(y, start.y, end.y)
				);
			})
			.sort(
				(a, b) =>
					GridCells.distance(this.corners[a]!, start) -
					GridCells.distance(this.corners[b]!, start),
			);
	}

	/** Those behind the last cell, when its row or column is not full. */
	private emptyCorners(): Point[] {
		const [first, second] = this.corners;
		if (!first || !second) return [];
		const last = this.corners.at(-1)!;
		// Along a row or a column, whichever the page fills first.
		const step = { x: second.x - first.x, y: second.y - first.y };
		const stepsBehind = this.corners.map(({ x, y }) =>
			step.x ? (x - last.x) / step.x : (y - last.y) / step.y,
		);
		const length = Math.round(Math.max(...stepsBehind));
		return Array.from({ length }, (_, at) => ({
			x: last.x + step.x * (at + 1),
			y: last.y + step.y * (at + 1),
		}));
	}

	/** From the lowest value to the highest. */
	private static numbered(values: number[]): Map<number, number> {
		const sorted = [...new Set(values)].sort((a, b) => a - b);
		return new Map(sorted.map((value, number) => [value, number]));
	}
}

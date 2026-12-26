import type { Point } from './drag-session.svelte';
import type { Landing } from './landings';

/** The places in a list over several columns that are open to the rows of a drag, in the order of the list. */
export class MulticolumnPlaces {
	readonly #places: readonly Landing[];

	constructor(
		places: readonly Landing[],
		isOpen: (index: number) => boolean,
	) {
		this.#places = places.filter(({ index }) => isOpen(index));
	}

	/** In the column nearest to `point`, the place nearest to it; the lower one halfway between two. */
	nearest(point: Point): Landing | null {
		let nearest: Landing | null = null;
		for (const place of this.#places) {
			const further =
				nearest &&
				(Math.abs(place.x - point.x) - Math.abs(nearest.x - point.x) ||
					Math.abs(place.y - point.y) -
						Math.abs(nearest.y - point.y));
			if (further === null || further <= 0) nearest = place;
		}
		return nearest;
	}

	/** `point`, no further out than the outermost columns, and the first and last place of the one at `x`. */
	within(point: Point, x: number): Point {
		const inColumn = this.#places.filter(place => place.x === x);
		return {
			x: between(point.x, this.#places.at(0)!.x, this.#places.at(-1)!.x),
			y: between(point.y, inColumn.at(0)!.y, inColumn.at(-1)!.y),
		};
	}
}

function between(value: number, one: number, other: number): number {
	const least = Math.min(one, other);
	return Math.min(Math.max(value, least), Math.max(one, other));
}

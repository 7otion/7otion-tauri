/** A place rows can be let down at: before the row at `index`, or after the last. */
export type LandingPlace = {
	index: number;
	top: number;
};

/** The places in a list that are open to the rows of a drag, from top to bottom. */
export class LandingPlaces {
	readonly #places: LandingPlace[] = [];

	/** `extents` are the heights of the rows around the drag, the first of them at `top`. */
	constructor(
		extents: readonly number[],
		top: number,
		isOpen: (index: number) => boolean,
	) {
		for (let index = 0; index <= extents.length; index++) {
			if (isOpen(index)) this.#places.push({ index, top });
			top += extents[index] ?? 0;
		}
	}

	/** `top`, no further than the first and the last place. */
	within(top: number): number {
		const highest = this.#places.at(0)?.top ?? top;
		const lowest = this.#places.at(-1)?.top ?? top;
		return Math.min(Math.max(top, highest), lowest);
	}

	/** The place nearest to `top`, the lower one halfway between two; null when none is open. */
	nearest(top: number): LandingPlace | null {
		let nearest: LandingPlace | null = null;
		for (const place of this.#places) {
			if (
				nearest &&
				Math.abs(place.top - top) > Math.abs(nearest.top - top)
			)
				break;
			nearest = place;
		}
		return nearest;
	}
}

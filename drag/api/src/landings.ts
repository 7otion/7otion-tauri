import type { Point } from './drag-session.svelte';

/** Where rows of another list would land, from this list's top left corner. */
export type Landing = Point & { index: number };

/** The places in a list for the rows of another one. */
export interface Landings<Key> {
	/** How much higher the list is with them in it; 0 where a line shows the place. */
	readonly room: number;
	/** The one nearest to `held`: the corner of the grabbed row, or the pointer to a line. Null when none is open. */
	nearest(held: Point): Landing | null;
	/** How far each row of the list is from its own place with room made at `index`. */
	offsetsAt(index: number): Map<Key, Point>;
}

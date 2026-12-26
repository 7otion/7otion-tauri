import type { Point } from './drag-session.svelte';

/** The way lifted rows take through their own list, and how the others make room for them. */
export interface Sorting<Key> {
	/** The lifted keys, in order. */
	readonly keys: Key[];
	readonly order: Key[];
	/** How far each row that follows the pointer is from its own place. */
	readonly heldOffsets: Map<Key, Point>;
	/** How far each row is from its own place in the order as it is now. */
	readonly settledOffsets: Map<Key, Point>;
	/** How far each row is from its own place once the lifted ones have left. */
	readonly closedOffsets: Map<Key, Point>;
	/** How much less high the list is without them; 0 where their places stay. */
	readonly closedHeight: number;
	/**
	 * Takes the top left corner of the grabbed row to `corner`, measured from that of the list,
	 * no further than the rows may go. Returns whether the order changed.
	 */
	moveTo(corner: Point): boolean;
}

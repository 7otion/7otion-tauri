import type { Drag } from './drag-session.svelte';
import type { MakeRoom } from './grid-orders';

export type VirtualRows<Key> = {
	/** The height a row takes, any gap below it included. */
	heightOf: (key: Key) => number;
	/** The space above the first row. */
	paddingTop?: number;
};

type SharedOptions<Key> = {
	/** The keys of the rows, in order. */
	keys: () => readonly Key[];
	/** Saves a new order, told which drag made it. Without it rows are not sorted here, only dragged out as a ghost. */
	reorder?: (keys: Key[], drag: Drag) => unknown;
	/** The keys that travel when `key` is grabbed, itself among them; none when it may not be dragged. */
	carried?: (key: Key) => readonly Key[];
	isLocked?: () => boolean;
	/** Whether the rows of a drag may be dropped between two rows of this list; null stands for its end. */
	canDropBetween?: (
		above: Key | null,
		below: Key | null,
		drag: Drag,
	) => boolean;
	/** Runs once a drag of this list's rows is over; `landed` when a list took them in or was reordered. */
	onEnd?: (landed: boolean) => void;
};

/** Rows one below another. */
type ColumnOptions<Key> = {
	layout?: 'column';
	/** Whether rows of another list may be dropped here. */
	accepts?: (drag: Drag) => boolean;
	/** Takes in rows of another list before the row at `index`. Returns whether any landed. */
	insert?: (drag: Drag, index: number) => Promise<boolean> | boolean;
	/** For a virtual list, which places its own rows by `order` and `topOf`. */
	virtual?: VirtualRows<Key>;
	/** Where rows of another list may be let go, when that is more than the list's element. */
	dropArea?: () => HTMLElement | null;
	makeRoom?: never;
};

/** Items of one size in several rows and columns. */
type GridOptions = {
	layout: 'grid';
	/** `'in-order'` where the order is read as a list; `'on-the-way'`, which moves fewer items, without it. */
	makeRoom?: MakeRoom;
	accepts?: never;
	insert?: never;
	virtual?: never;
	dropArea?: never;
};

export type DragListOptions<Key> = SharedOptions<Key> &
	(ColumnOptions<Key> | GridOptions);

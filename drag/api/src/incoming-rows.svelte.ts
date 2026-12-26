import type { Drag, Point } from './drag-session.svelte';
import type { DropArea } from './drop-area';
import type { Landings } from './landings';
import type { ListOnPage } from './list-on-page';
import type { RowElements } from './row-elements';

export type DropPlace = {
	index: number;
	count: number;
	left: number;
	top: number;
	width: number;
};

type IncomingOptions<Key> = {
	drag: Drag;
	list: ListOnPage;
	landings: Landings<Key>;
	/** Where the rows may be let go. */
	area: DropArea;
	/** The rows that make room; null where a line shows the place. */
	rows: RowElements<Key> | null;
	/** What is seen of the list. */
	bounds: () => DOMRect | null;
};

/** The rows of another list on their way into this one. */
export class IncomingRows<Key> {
	readonly #options: IncomingOptions<Key>;

	place = $state.raw<DropPlace | null>(null);

	constructor(options: IncomingOptions<Key>) {
		this.#options = options;
	}

	aim(pointer: Point): void {
		const { drag, list, landings, area, rows } = this.#options;
		if (rows) area.enter();
		const { x, y } = area.pointOver(pointer);
		const { left, width } = list.firstPart;
		const { origin } = list;
		// The rows themselves go into the room made, the pointer to a line.
		const top = rows ? y - drag.offset.y : y;
		const landing = landings.nearest({
			x: x - width / 2 - left,
			y: top - origin.y,
		});
		if (!landing) {
			this.leave();
			return;
		}
		const { index } = landing;
		if (index !== this.place?.index)
			rows?.arrange(landings.offsetsAt(index), landings.room);
		this.place = {
			index,
			count: drag.keys.length,
			left: left + landing.x,
			top: this.withinBounds(origin.y + landing.y),
			width,
		};
	}

	leave(): void {
		this.#options.area.leave();
		if (!this.place) return;
		this.place = null;
		this.#options.rows?.arrange(new Map());
	}

	private withinBounds(top: number): number {
		const bounds = this.#options.bounds();
		if (!bounds) return top;
		return Math.min(Math.max(top, bounds.top), bounds.bottom);
	}
}

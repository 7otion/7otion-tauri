import type { Drag, Point } from './drag-session.svelte';
import type { DropArea } from './drop-area';
import { LandingPlaces } from './landing-places';
import type { DropRule } from './lifted-block';
import type { ListColumns } from './list-columns';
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
	columns: ListColumns<Key>;
	canDropBetween: DropRule<Key>;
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
	readonly #places: LandingPlaces;
	/** What the rows take here, measured once: it comes out otherwise while the list slides. */
	readonly #room: number;

	place = $state.raw<DropPlace | null>(null);

	constructor(options: IncomingOptions<Key>) {
		this.#options = options;
		const { columns, canDropBetween, drag, rows } = options;
		const { strip, top } = columns;
		const gap = strip.length && rows ? rows.gap : 0;
		this.#room = drag.totalHeight + gap;
		this.#places = new LandingPlaces(
			strip.map(row => row.extent),
			top,
			index =>
				canDropBetween(
					strip[index - 1]?.key ?? null,
					strip[index]?.key ?? null,
				),
		);
	}

	aim(pointer: Point): void {
		const { drag, list, columns, area, rows } = this.#options;
		if (rows) area.enter();
		const { x, y } = area.pointOver(pointer);
		const { left, width } = list.firstPart;
		const { origin } = list;
		const column = columns.nearest(x - width / 2 - left);
		// The rows themselves go into the room made, the pointer to a line.
		const held = rows ? y - drag.offset.y : y;
		const place = this.#places.nearest(column.toStrip(held - origin.y, 0));
		if (!place) {
			this.leave();
			return;
		}
		const { index } = place;
		if (rows) this.makeRoom(rows, index);
		this.place = {
			index,
			count: drag.keys.length,
			left: left + column.left,
			top: this.withinBounds(origin.y + column.toList(place.top)),
			width,
		};
	}

	leave(): void {
		this.#options.area.leave();
		if (!this.place) return;
		this.place = null;
		this.#options.rows?.arrange(new Map());
	}

	private makeRoom(rows: RowElements<Key>, index: number): void {
		const { columns } = this.#options;
		const room = this.#room;
		const keys = columns.strip.map(row => row.key);
		const order = [...keys.slice(0, index), null, ...keys.slice(index)];
		rows.arrange(columns.offsetsIn(order, room), room);
	}

	private withinBounds(top: number): number {
		const bounds = this.#options.bounds();
		if (!bounds) return top;
		return Math.min(Math.max(top, bounds.top), bounds.bottom);
	}
}

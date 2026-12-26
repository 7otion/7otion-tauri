import type { Drag, Point } from './drag-session.svelte';
import { LandingPlaces } from './landing-places';
import type { Landing, Landings } from './landings';
import type { DropRule } from './lifted-block';
import type { RowStrip } from './row-strip';

/** The places for rows of another list among rows that are one below another. */
export class ColumnLandings<Key> implements Landings<Key> {
	readonly room: number;
	readonly #strip: RowStrip<Key>;
	readonly #places: LandingPlaces;
	/** What those carried above the grabbed one take of the room. */
	readonly #above: number;

	/** `gap` is between two rows of the list; when it is not known, they are taken to be as far apart as they were. */
	constructor(
		strip: RowStrip<Key>,
		drag: Drag,
		makesRoom: boolean,
		gap: number | null,
		canDropBetween: DropRule<Key>,
	) {
		const { rows, top } = strip;
		const space = gap ?? drag.gap;
		const below = rows.length ? space : 0;
		const heights = drag.keys.map(key => drag.heights.get(key)!);
		const above = heights.slice(0, drag.keys.indexOf(drag.grabbed));
		this.#strip = strip;
		this.#above = makesRoom ? sum(above) + above.length * space : 0;
		this.room = makesRoom
			? sum(heights) + (heights.length - 1) * space + below
			: 0;
		this.#places = new LandingPlaces(
			rows.map(row => row.extent),
			top,
			index =>
				canDropBetween(
					rows[index - 1]?.key ?? null,
					rows[index]?.key ?? null,
				),
		);
	}

	nearest({ y }: Point): Landing | null {
		const place = this.#places.nearest(y - this.#above);
		return place && { index: place.index, x: 0, y: place.top };
	}

	offsetsAt(index: number): Map<Key, Point> {
		const keys = this.#strip.rows.map(row => row.key);
		const order = [...keys.slice(0, index), null, ...keys.slice(index)];
		return this.#strip.offsetsIn(order, this.room);
	}
}

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

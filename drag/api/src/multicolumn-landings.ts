import type { Drag, Point } from './drag-session.svelte';
import type { Landing, Landings } from './landings';
import type { DropRule } from './lifted-block';
import type { MulticolumnList } from './multicolumn-list';
import { MulticolumnPlaces } from './multicolumn-places';
import type { ColumnRow } from './page-columns';

/** The places for rows of another list in one CSS breaks over several columns. */
export class MulticolumnLandings<Key> implements Landings<Key> {
	readonly room: number;
	readonly #list: MulticolumnList<Key>;
	/** The rows room is made for; none where a line shows the place. */
	readonly #block: readonly ColumnRow[];
	readonly #places: MulticolumnPlaces;

	constructor(
		list: MulticolumnList<Key>,
		drag: Drag,
		makesRoom: boolean,
		canDropBetween: DropRule<Key>,
	) {
		const keys = [...list.rows.keys()];
		const [first] = list.rows.values();
		const { marginTop, marginBottom } = first!;
		// As far from each other as the rows here.
		const block = drag.keys.map(key => ({
			height: drag.heights.get(key)!,
			marginTop,
			marginBottom,
			isSplit: false,
		}));
		const at = drag.keys.indexOf(drag.grabbed);
		this.#list = list;
		this.#block = makesRoom ? block : [];
		this.room = list.columns.roomFor(this.#block);
		this.#places = new MulticolumnPlaces(
			makesRoom
				? list.placesFor(block, at, keys, first!.key)
				: list.linesBetween(),
			index =>
				canDropBetween(keys[index - 1] ?? null, keys[index] ?? null),
		);
	}

	nearest(held: Point): Landing | null {
		return this.#places.nearest(held);
	}

	offsetsAt(index: number): Map<Key, Point> {
		const keys = [...this.#list.rows.keys()];
		return this.#list.offsetsIn(keys, this.#block, index);
	}
}

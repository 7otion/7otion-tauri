import type { Point } from './drag-session.svelte';
import type { RowSpan } from './lifted-block';

/** The rows of a list one below another, as in every list CSS does not break over columns. */
export class RowStrip<Key> {
	readonly rows: readonly RowSpan<Key>[];
	/** Where they begin, from the list's top edge. */
	readonly top: number;

	/** `paddingTop` is where a list without any begins. */
	constructor(rows: readonly RowSpan<Key>[], paddingTop = 0) {
		this.rows = rows;
		this.top = rows[0]?.top ?? paddingTop;
	}

	/**
	 * How far each row is from its own place once they stand in `order`, where null stands for
	 * an empty place of `room`.
	 */
	offsetsIn(order: readonly (Key | null)[], room = 0): Map<Key, Point> {
		const rows = new Map(this.rows.map(row => [row.key, row]));
		const offsets = new Map<Key, Point>();
		let { top } = this;
		for (const key of order) {
			if (key === null) {
				top += room;
				continue;
			}
			const row = rows.get(key);
			if (!row) continue;
			offsets.set(key, { x: 0, y: top - row.top });
			top += row.extent;
		}
		return offsets;
	}
}

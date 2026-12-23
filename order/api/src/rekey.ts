import { keysBetween } from './keys';

/** A longer key makes the whole list get new ones. */
const MAX_KEY_LENGTH = 50;

/** A row with its key in `position`, edited on a draft as a model of the ORM is. */
export type Positioned = {
	readonly position: string;
	draft(): { position: string };
};

/** Gives the rows, in the order they should have, keys that sort in it. Returns those that changed, to be saved. */
export function rekeyed<Row extends Positioned>(rows: readonly Row[]): Row[] {
	const changes = rekey(rows.map(row => row.position));
	return [...changes].map(([index, key]) => {
		const row = rows[index]!;
		row.draft().position = key;
		return row;
	});
}

/**
 * The keys to change, by index, so that `keys` sort in the order given. As few as it takes, and
 * none that is in `keys` already, so a unique column takes them one by one.
 */
export function rekey(keys: readonly string[]): Map<number, string> {
	const changes = new Map<number, string>();
	const isTooLong = keys.some(key => key.length > MAX_KEY_LENGTH);
	const kept = isTooLong ? [] : longestRise(keys);
	if (kept.length === keys.length) return changes;

	const taken = new Set(keys);
	let start = 0;
	for (const end of [...kept, keys.length]) {
		if (end > start) {
			const above = keys[start - 1] ?? null;
			const below = keys[end] ?? null;
			const free = freeKeys(above, below, end - start, taken);
			for (const [offset, key] of free.entries()) {
				changes.set(start + offset, key);
			}
		}
		start = end + 1;
	}
	return changes;
}

function freeKeys(
	above: string | null,
	below: string | null,
	count: number,
	taken: ReadonlySet<string>,
): string[] {
	let free: string[] = [];
	for (let asked = count; free.length < count; asked *= 2) {
		free = keysBetween(above, below, asked).filter(key => !taken.has(key));
	}
	return free.slice(0, count);
}

/** The indexes of the most keys that already sort in the order they stand in. */
function longestRise(keys: readonly string[]): number[] {
	/** Where the lowest key stands that ends a rise of each length. */
	const ends: number[] = [];
	const previous: (number | undefined)[] = [];
	for (const [index, key] of keys.entries()) {
		const length = firstNotBelow(key, ends, keys);
		previous.push(ends[length - 1]);
		ends[length] = index;
	}
	const rise: number[] = [];
	let index = ends.at(-1);
	while (index !== undefined) {
		rise.push(index);
		index = previous[index];
	}
	return rise.reverse();
}

function firstNotBelow(
	key: string,
	ends: readonly number[],
	keys: readonly string[],
): number {
	const last = ends.at(-1);
	if (last === undefined || keys[last]! < key) return ends.length;
	let low = 0;
	let high = ends.length - 1;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (keys[ends[middle]!]! < key) low = middle + 1;
		else high = middle;
	}
	return low;
}

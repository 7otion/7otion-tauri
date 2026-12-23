import { BASE, keyOf, valueOf } from './digits';

/** Nothing sorts between a key and the same key with a 0 behind it, so none ends in 0. */
const KEY = /^[0-9A-Za-z]*[1-9A-Za-z]$/;

/** A number that would end in 0 becomes the next, which must not be another row's. */
const MIN_STEP = 2n;

/** How much longer a key gets where there is no room, and where a run of rows has used it up. */
const MORE_DIGITS = 2;
const MORE_DIGITS_IN_RUN = 4;

/** The numbers between two keys, both written with `width` digits. */
type Gap = {
	low: bigint;
	high: bigint;
	width: number;
};

/** A key for a row added at the end; `last` is the key of the last row, null in an empty list. */
export function keyAfter(last: string | null): string {
	return keysBetween(last, null, 1)[0]!;
}

/** `count` keys that sort between two rows, in order; null stands for the end of the list. */
export function keysBetween(
	above: string | null,
	below: string | null,
	count: number,
): string[] {
	assertInOrder(above, below);
	// The longer key is the one put there last, so more rows are likely to follow on its side.
	const runsOn = Math.sign(lengthOf(above) - lengthOf(below));
	const gap = withRoom(gapBetween(above, below), count, runsOn !== 0);
	const step = stepIn(gap, count, runsOn !== 0);
	const first = runsOn < 0 ? gap.high - step * BigInt(count) : gap.low + step;
	return Array.from({ length: count }, (_, index) => {
		const value = first + step * BigInt(index);
		return keyOf(value % BASE === 0n ? value + 1n : value, gap.width);
	});
}

function assertInOrder(above: string | null, below: string | null): void {
	for (const key of [above, below]) {
		if (key !== null && !KEY.test(key)) {
			throw new Error(
				`[order] '${key}' is not a key: they are made of 0-9, A-Z and a-z, and none ends in 0.`,
			);
		}
	}
	if (above !== null && below !== null && above >= below) {
		throw new Error(
			`[order] '${above}' does not sort before '${below}', so nothing fits between them. ` +
				`Give rows that share a key their own with rekeyed() first.`,
		);
	}
}

function gapBetween(above: string | null, below: string | null): Gap {
	const width = Math.max(lengthOf(above), lengthOf(below));
	return {
		low: valueOf(above ?? '', width),
		high: below === null ? BASE ** BigInt(width) : valueOf(below, width),
		width,
	};
}

/** The gap with as many digits as `count` keys need, and several more at once for a run of rows that filled it. */
function withRoom(gap: Gap, count: number, isRun: boolean): Gap {
	let { low, high, width } = gap;
	let digits = isRun ? MORE_DIGITS_IN_RUN : MORE_DIGITS;
	while (high - low < MIN_STEP * BigInt(count + 1)) {
		low *= BASE ** BigInt(digits);
		high *= BASE ** BigInt(digits);
		width += digits;
		digits = 1;
	}
	return { low, high, width };
}

/** Rows alone share the gap evenly; a run takes about the square root of it a row, which leaves room for more on either side. */
function stepIn({ low, high }: Gap, count: number, isRun: boolean): bigint {
	const room = high - low;
	const even = room / BigInt(count + 1);
	if (!isRun) return even;
	const root = 1n << BigInt(room.toString(2).length >> 1);
	return root < even ? root : even;
}

function lengthOf(key: string | null): number {
	return key?.length ?? 0;
}

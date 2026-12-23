/** From lowest to highest, as SQLite and JavaScript both compare them. */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export const BASE = BigInt(DIGITS.length);

/** The key as a number of `width` digits, the ones it lacks being 0. */
export function valueOf(key: string, width: number): bigint {
	let value = 0n;
	for (const digit of key.padEnd(width, '0')) {
		value = value * BASE + BigInt(DIGITS.indexOf(digit));
	}
	return value;
}

export function keyOf(value: bigint, width: number): string {
	let key = '';
	for (let place = 0; place < width; place++) {
		key = DIGITS.charAt(Number(value % BASE)) + key;
		value /= BASE;
	}
	return key;
}

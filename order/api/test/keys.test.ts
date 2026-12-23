import { describe, expect, test } from 'bun:test';

import { keyAfter, keysBetween } from '../src/index';

/** The keys of a list built one row at a time, each put at the index `placeOf` gives. */
function built(count: number, placeOf: (length: number) => number): string[] {
	const keys: string[] = [];
	for (let row = 0; row < count; row++) {
		const at = placeOf(keys.length);
		const [key] = keysBetween(keys[at - 1] ?? null, keys[at] ?? null, 1);
		keys.splice(at, 0, key!);
	}
	return keys;
}

function longest(keys: readonly string[]): number {
	return Math.max(...keys.map(key => key.length));
}

function expectRising(keys: readonly string[]): void {
	expect(
		keys.every((key, index) => index === 0 || keys[index - 1]! < key),
	).toBe(true);
	expect(keys.filter(key => key.endsWith('0'))).toEqual([]);
}

describe('keys', () => {
	test('stay short for rows added one after another, wherever that is', () => {
		const atTheEnd = built(1000, length => length);
		const atTheStart = built(1000, () => 0);
		const downTheMiddle = built(1000, length => Math.min(length, 500));
		const upTheMiddle = built(1000, length => Math.min(length, 1));
		for (const keys of [atTheEnd, atTheStart, downTheMiddle, upTheMiddle]) {
			expectRising(keys);
			expect(longest(keys)).toBeLessThanOrEqual(12);
		}
	});

	test('grow slowly for rows put now above and now below the last one', () => {
		let above = 'A';
		let below = 'B';
		for (let row = 0; row < 100; row++) {
			const key = keysBetween(above, below, 1)[0]!;
			expectRising([above, key, below]);
			if (row % 2) above = key;
			else below = key;
		}
		expect(above.length).toBeLessThan(35);
	});

	test('sort in the order of rows added anywhere', () => {
		let seed = 7;
		const random = (below: number) => {
			seed = (seed * 48271) % 2147483647;
			return seed % below;
		};
		const keys = built(2000, length => random(length + 1));
		expectRising(keys);
		expect(longest(keys)).toBeLessThan(10);
	});

	test('are spread over the gap, many at once', () => {
		const all = keysBetween(null, null, 3000);
		expectRising(all);
		expect([all.length, longest(all)]).toEqual([3000, 3]);

		const between = keysBetween('A1', 'A2', 500);
		expectRising(['A1', ...between, 'A2']);
		expect(between.length).toBe(500);
		expect(keysBetween('A1', 'A2', 0)).toEqual([]);
	});

	test('go on from the end of a full length', () => {
		expectRising(['zz', keyAfter('zz')]);
		const [first] = keysBetween(null, '01', 1);
		expectRising([first!, '01']);
	});

	test('are refused where nothing fits', () => {
		expect(() => keysBetween('B', 'B', 1)).toThrow('does not sort before');
		expect(() => keysBetween('C', 'B', 1)).toThrow('does not sort before');
		expect(() => keysBetween('A', 'A0', 1)).toThrow('is not a key');
		expect(() => keyAfter('a-b')).toThrow('is not a key');
		expect(() => keyAfter('')).toThrow('is not a key');
	});
});

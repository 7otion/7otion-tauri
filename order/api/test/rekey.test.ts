import { describe, expect, test } from 'bun:test';

import { keysBetween, rekey, rekeyed } from '../src/index';

/** The keys after `rekey`, which has to leave them in order and reuse none of the old ones. */
function settled(keys: readonly string[]): string[] {
	const changes = rekey(keys);
	expect([...changes.values()].filter(key => keys.includes(key))).toEqual([]);
	const now = keys.map((key, index) => changes.get(index) ?? key);
	expect(now).toEqual([...new Set(now)].sort());
	return now;
}

function changedIn(keys: readonly string[]): number[] {
	settled(keys);
	return [...rekey(keys).keys()];
}

describe('a new order', () => {
	test('changes the rows that moved and no other', () => {
		expect(changedIn(['B', 'C', 'D', 'E'])).toEqual([]);
		expect(changedIn(['C', 'D', 'B', 'E'])).toEqual([2]);
		expect(changedIn(['E', 'B', 'C', 'D'])).toEqual([0]);
		expect(changedIn(['D', 'E', 'B', 'F', 'C', 'G'])).toEqual([2, 4]);
		expect(rekey([])).toEqual(new Map());
	});

	test('gives rows that share a key their own', () => {
		expect(changedIn(['B', 'V', 'V', 'V', 'k'])).toHaveLength(2);
		expect(changedIn(['V', 'V'])).toHaveLength(1);
	});

	test('turns a long list around', () => {
		const keys = keysBetween(null, null, 1000).reverse();
		expect(changedIn(keys)).toHaveLength(999);
	});

	test('finds free keys when many are taken, and does so for many rows at once', () => {
		const keys = keysBetween(null, null, 10_000);
		const weaved = keys.map((key, index) =>
			index % 2 ? keys[(index + 5000) % keys.length]! : key,
		);
		const start = performance.now();
		const changes = rekey(weaved);
		expect(performance.now() - start).toBeLessThan(300);
		const now = weaved.map((key, index) => changes.get(index) ?? key);
		expect(now).toEqual([...new Set(now)].sort());

		expect(changedIn(['1', '3', '2', '4'])).toHaveLength(1);
		expect(changedIn(['Z', 'z', 'V', 'l', 'a'])).toHaveLength(3);
	});

	test('makes every key short once one has grown too long', () => {
		const now = settled(['B', `B${'0'.repeat(50)}1`, 'C']);
		expect(now.map(key => key.length)).toEqual([2, 2, 2]);
	});

	test('is written on the drafts of the rows that changed', () => {
		const rows = ['C', 'B', 'D'].map(position => {
			const draft = { position };
			return { position, draft: () => draft };
		});
		const changed = rekeyed(rows);
		expect(changed).toHaveLength(1);
		const now = rows.map(row => row.draft().position);
		expect(now).toEqual([...now].sort());
		expect(
			rows.filter(row => row.draft().position !== row.position),
		).toEqual(changed);
	});
});

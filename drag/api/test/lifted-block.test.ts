import { describe, expect, test } from 'bun:test';

import { LiftedBlock, type RowSpan } from '../src/lifted-block';

/** Rows from top to bottom: `spans({ a: 20, b: 50 })` puts b at 20. */
function spans(extents: Record<string, number>, top = 0): RowSpan<string>[] {
	return Object.entries(extents).map(([key, extent]) => {
		const span = { key, top, extent };
		top += extent;
		return span;
	});
}

function lifted(rows: RowSpan<string>[], keys: string): LiftedBlock<string> {
	return new LiftedBlock(rows, new Set(keys));
}

const EVEN = spans({ a: 20, b: 20, c: 20, d: 20 });

describe('a lifted block', () => {
	test('passes a row once its top edge reaches that row’s middle', () => {
		const block = lifted(EVEN, 'a');

		block.moveTo(9);
		expect(block.order.join('')).toBe('abcd');
		block.moveTo(10);
		expect(block.order.join('')).toBe('bacd');
		block.moveTo(29);
		expect(block.order.join('')).toBe('bacd');
		block.moveTo(30);
		expect(block.order.join('')).toBe('bcad');
	});

	test('says it moved only when the order changed', () => {
		const block = lifted(EVEN, 'b');

		expect(block.moveTo(20)).toBe(true);
		expect(block.moveTo(25)).toBe(false);
		expect(block.moveTo(35)).toBe(true);
		expect(block.moveTo(20)).toBe(true);
	});

	test('goes no further than the first and the last place', () => {
		const block = lifted(EVEN, 'b');

		block.moveTo(-500);
		expect([block.top, block.order.join('')]).toEqual([0, 'bacd']);
		block.moveTo(500);
		expect([block.top, block.order.join('')]).toEqual([60, 'acdb']);
	});

	test('keeps rows picked from all over the list in their order, side by side', () => {
		const block = lifted(EVEN, 'dab');

		block.moveTo(20);
		expect(block.order.join('')).toBe('cabd');
		expect(['a', 'b', 'd'].map(key => block.offsetOf(key))).toEqual([
			0, 20, 40,
		]);
	});

	test('goes by the height each row has', () => {
		const rows = spans({ a: 20, tall: 100, c: 20 });
		const block = new LiftedBlock(rows, new Set(['a']));

		block.moveTo(49);
		expect(block.order).toEqual(['a', 'tall', 'c']);
		block.moveTo(50);
		expect(block.order).toEqual(['tall', 'a', 'c']);
		expect([...block.settledTops(rows)]).toEqual([
			['tall', 0],
			['a', 100],
			['c', 120],
		]);
	});

	test('starts below the space a list has above its first row', () => {
		const rows = spans({ a: 20, b: 20 }, 8);
		const block = lifted(rows, 'b');

		block.moveTo(0);
		expect(block.top).toBe(8);
		expect([...block.settledTops(rows)]).toEqual([
			['b', 8],
			['a', 28],
		]);
	});

	test('takes the nearest place it may land at, and goes no further than those', () => {
		const block = new LiftedBlock(
			EVEN,
			new Set(['c']),
			(above, below) => above !== null && below !== null,
		);

		block.moveTo(0);
		expect([block.top, block.order.join('')]).toEqual([20, 'acbd']);
		block.moveTo(500);
		expect([block.top, block.order.join('')]).toEqual([40, 'abcd']);
	});

	test('passes over places it may not land at, halfway to the next', () => {
		const block = new LiftedBlock(
			EVEN,
			new Set(['a']),
			(_, below) => below === null,
		);

		block.moveTo(29);
		expect(block.order.join('')).toBe('abcd');
		block.moveTo(30);
		expect(block.order.join('')).toBe('bcda');
	});

	test('can always go back to where it was', () => {
		const block = new LiftedBlock(EVEN, new Set(['b']), () => false);

		block.moveTo(60);
		expect([block.top, block.order.join('')]).toEqual([20, 'abcd']);
	});

	test('holds a whole list, which then has one order', () => {
		const block = lifted(EVEN, 'abcd');

		block.moveTo(300);
		expect([block.top, block.order.join('')]).toEqual([0, 'abcd']);
	});
});

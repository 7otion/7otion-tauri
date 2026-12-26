import { describe, expect, test } from 'bun:test';

import {
	PageColumns,
	type ColumnFill,
	type ColumnRow,
} from '../src/page-columns';

const TRIES = 200;

function columns(fill: Partial<ColumnFill> = {}): PageColumns {
	return new PageColumns({
		height: 100,
		count: 3,
		above: 0,
		below: 0,
		pitch: 200,
		gap: null,
		...fill,
	});
}

function row(height: number, margins: Partial<ColumnRow> = {}): ColumnRow {
	return {
		height,
		marginTop: 0,
		marginBottom: 0,
		isSplit: false,
		...margins,
	};
}

function placed(filled: PageColumns, rows: ColumnRow[]): string {
	return filled
		.place(rows)
		.map(({ x, y }) => `${x},${y}`)
		.join(' ');
}

/** The same numbers in every run. */
function numbers(seed: number): (most: number) => number {
	return most => {
		seed = (seed * 48271) % 2147483647;
		return seed % most;
	};
}

describe('columns filled with rows', () => {
	test('a row that does not fit goes on in the next one, and one that just fits stays', () => {
		const rows = [row(60), row(50), row(50), row(30)];
		expect(placed(columns(), rows)).toBe('0,0 200,0 200,50 400,0');
	});

	test('the larger of two margins counts, or both and the gap', () => {
		const rows = [
			row(20, { marginBottom: 10 }),
			row(20, { marginTop: 4, marginBottom: 10 }),
			row(20),
		];
		expect(placed(columns(), rows)).toBe('0,0 0,30 0,60');
		expect(placed(columns({ gap: 5 }), rows)).toBe('0,0 0,39 0,74');
	});

	test('what stands above the list takes room in the first one', () => {
		const rows = [row(40), row(40)];
		expect(placed(columns({ above: 50 }), rows)).toBe('0,50 200,0');
		expect(placed(columns({ above: 70 }), rows)).toBe('200,0 200,40');
	});

	test('the last row goes on where the padding below it does not fit', () => {
		const rows = [row(40), row(55)];
		expect(placed(columns({ below: 5 }), rows)).toBe('0,0 0,40');
		expect(placed(columns({ below: 6 }), rows)).toBe('0,0 200,0');
	});

	test('evened out they are no higher than they have to be', () => {
		const rows = [row(30), row(30), row(30), row(20), row(20)];
		const evened = columns({ height: null, count: 2 });
		expect(placed(evened, rows)).toBe('0,0 0,30 200,0 200,30 200,50');
	});

	test('a row higher than a column goes on into the next ones', () => {
		const rows = [row(130, { isSplit: true }), row(40), row(40)];
		expect(placed(columns(), rows)).toBe('0,0 200,30 400,0');
	});

	test('a block stands where the page puts it, before any of the rows', () => {
		const next = numbers(7);
		const some = (most: number) =>
			Array.from({ length: 1 + next(most) }, () =>
				row(10 + next(80), { marginBottom: next(12) }),
			);
		for (let tries = 0; tries < TRIES; tries++) {
			const filled = columns({ above: next(60), below: next(20) });
			const rows = some(12);
			const block = some(3);
			const at = next(block.length);
			const places = filled.placesAmong(rows, block, at);
			for (const [index, place] of places.entries()) {
				const all = [
					...rows.slice(0, index),
					...block,
					...rows.slice(index),
				];
				expect(place).toEqual(filled.place(all)[index + at]!);
			}
		}
	});
});

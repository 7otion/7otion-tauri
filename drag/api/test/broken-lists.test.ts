import { afterEach, describe, expect, test } from 'bun:test';

import { ListColumns } from '../src/list-columns';
import { FakeElement, page } from './harness/page';
import { LIST_TOP, settled, ShownList } from './harness/shown-list.svelte';

const COLUMN_PX = 100;

afterEach(() => ShownList.clear());

/** a, b and c in one column, d, e and f in the next, each 20 high. */
function broken(
	options: ConstructorParameters<typeof ShownList>[1] = {},
): ShownList {
	const shown: ShownList = new ShownList('abcdef', {
		reorder: order => (shown.keys = order),
		lines: 3,
		...options,
	});
	return shown;
}

describe('a list broken into columns', () => {
	test('a row makes room in the column it is held in', async () => {
		const shown = broken();
		shown.drag('d', 35);
		page.slideTo(shown.element, 1);

		expect(shown.corners).toBe('a0,0 b0,20 c0,40 d100,35 e100,0 f100,20');
		page.release();
		page.slideTo(shown.element, 1);
		await settled();
		expect(shown.keys.join('')).toBe('abcefd');
		expect(shown.corners).toBe('a0,0 b0,20 c0,40 e100,0 f100,20 d100,40');
		expect(shown.isClean).toBe(true);
	});

	test('it is carried into another column, and the first below moves over', async () => {
		const shown = broken();
		shown.drag('b', 0, COLUMN_PX);
		page.slideTo(shown.element, 1);

		expect(shown.list.order.join('')).toBe('acdebf');
		expect(shown.corners).toBe('a0,0 b100,20 c0,20 d0,40 e100,0 f100,40');

		page.moveTo(LIST_TOP + 10, 50);
		page.slideTo(shown.element, 1);
		expect(shown.list.order.join('')).toBe('bacdef');
		page.release();
		await settled();
		expect(shown.keys.join('')).toBe('bacdef');
	});

	test('it goes no further than to the end of its column, and past that of the last', () => {
		const shown = broken();
		shown.drag('a', 300);
		page.slideTo(shown.element, 1);
		expect(shown.corners).toBe('a0,40 b0,0 c0,20 d100,0 e100,20 f100,40');

		page.moveTo(LIST_TOP + 300, 50 + 2 * COLUMN_PX);
		expect(shown.list.order.join('')).toBe('bcdefa');
	});

	test('rows of another list land in the column under the pointer', async () => {
		const inserted: number[] = [];
		const shelf = new ShownList('x');
		const bag = broken({
			accepts: drag => drag.source === shelf.list,
			insert: (_, index) => inserted.push(index) > 0,
		});
		page.under = bag.element;
		shelf.drag('x', 10);
		page.moveTo(LIST_TOP + 22, COLUMN_PX + 50);

		expect(bag.list.dropPlace).toEqual({
			index: 4,
			count: 1,
			left: COLUMN_PX,
			top: LIST_TOP + 20,
			width: COLUMN_PX,
		});
		page.moveTo(LIST_TOP + 300, 50);
		expect(bag.list.dropPlace).toMatchObject({
			index: 3,
			left: 0,
			top: LIST_TOP + 60,
		});
		page.release();
		await settled();
		expect(inserted).toEqual([3]);
	});

	test('its ghost is as wide as one column', () => {
		const shown = broken({ reorder: undefined });
		page.under = new FakeElement('div');
		shown.drag('e', 30);

		expect(shown.list.ghost).toMatchObject({
			key: 'e',
			left: COLUMN_PX,
			width: COLUMN_PX,
		});
	});

	test('rows of any height go on in the next column once one is full', () => {
		const row = (key: string, left: number, top: number, extent = 20) => ({
			key,
			left,
			top,
			extent,
		});
		const columns = new ListColumns([
			[row('a', 0, 0), row('b', 0, 20), row('c', 0, 40)],
			[row('tall', 100, 0, 40), row('e', 100, 40)],
		]);

		expect(
			Object.fromEntries(columns.offsetsIn(['tall', ...'abce'])),
		).toEqual({
			tall: { x: -100, y: 0 },
			a: { x: 0, y: 40 },
			b: { x: 100, y: -20 },
			c: { x: 100, y: -20 },
			e: { x: 0, y: 0 },
		});
	});
});

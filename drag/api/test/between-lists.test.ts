import { afterEach, describe, expect, test } from 'bun:test';

import type { Drag } from '../src/drag-session.svelte';
import { FakeElement, page } from './harness/page';
import { LIST_TOP, settled, ShownList } from './harness/shown-list.svelte';

afterEach(() => ShownList.clear());

/** A shelf to drag out of, and a bag that takes its rows in. */
function shelfAndBag(
	options: {
		carried?: (key: string) => string[];
		bag?: string;
		takes?: boolean;
		canDropBetween?: (
			above: string | null,
			below: string | null,
		) => boolean;
	} = {},
) {
	const inserted: [string, number][] = [];
	const ends: boolean[] = [];
	const shelf = new ShownList('abc', {
		carried: options.carried,
		onEnd: landed => ends.push(landed),
	});
	const area = new FakeElement('div');
	const bag = new ShownList(options.bag ?? 'xyz', {
		accepts: (drag: Drag) => drag.source === shelf.list,
		insert: (drag, index) => {
			inserted.push([drag.keys.join(''), index]);
			return options.takes ?? true;
		},
		canDropBetween: options.canDropBetween,
		dropArea: () => area as unknown as HTMLElement,
	});
	return { shelf, bag, area, inserted, ends };
}

describe('dragging out of a list', () => {
	test('the rows stay in place and a ghost follows the pointer', () => {
		const { shelf } = shelfAndBag({ carried: () => ['a', 'b'] });
		shelf.drag('b', 100);

		expect(shelf.seen).toBe('a0 b20 c40');
		expect(shelf.list.isLifted('a')).toBe(true);
		expect(shelf.list.ghost).toMatchObject({
			key: 'b',
			count: 2,
			top: LIST_TOP + 20 + 100,
			height: 20,
		});
	});

	test('a list that sorts its rows has no ghost', () => {
		const sorted = new ShownList('abc', { reorder: () => {} });
		sorted.drag('a', 25);

		expect(sorted.list.isDragging).toBe(true);
		expect(sorted.list.ghost).toBeNull();
	});

	test('a drag can start outside the list', () => {
		const { shelf } = shelfAndBag();
		const badge = new FakeElement('span');
		badge.addEventListener('pointerdown', event =>
			shelf.list.grab(event as PointerEvent, ['c', 'a']),
		);
		page.press(badge, badge);
		page.moveTo(300);

		expect(shelf.list.ghost).toMatchObject({ key: 'c', count: 2 });
	});
});

describe('dragging out of a sorted list', () => {
	/** Two sorted lists, the second taking in rows of the first; `a` takes `c` along. */
	function twoSorted() {
		const orders: string[] = [];
		const inserted: [string, number][] = [];
		const from = new ShownList('abc', {
			carried: key => (key === 'a' ? ['a', 'c'] : [key]),
			reorder: keys => orders.push(keys.join('')),
		});
		const area = new FakeElement('div');
		new ShownList('xyz', {
			reorder: () => {},
			accepts: drag => drag.source === from.list,
			insert: (drag, index) => {
				inserted.push([drag.keys.join(''), index]);
				return true;
			},
			dropArea: () => area as unknown as HTMLElement,
		});
		return { from, area, orders, inserted };
	}

	test('the rows go back to their places and a ghost goes on', () => {
		const { from, area } = twoSorted();
		from.drag('b', 25);
		expect(from.list.order.join('')).toBe('acb');
		expect(from.list.ghost).toBeNull();

		page.under = area;
		page.moveTo(LIST_TOP + 41);
		expect(from.list.order.join('')).toBe('abc');
		expect(from.list.isLifted('b')).toBe(true);
		expect(from.list.ghost).toMatchObject({ key: 'b', count: 1 });
	});

	test('back over their own list they are sorted again', async () => {
		const { from, area, orders, inserted } = twoSorted();
		from.drag('b', 25);
		page.under = area;
		page.moveTo(LIST_TOP + 41);
		page.under = null;
		page.moveTo(LIST_TOP + 55);
		expect(from.list.ghost).toBeNull();
		expect(from.list.order.join('')).toBe('acb');
		page.release();
		await settled();

		expect(orders).toEqual(['acb']);
		expect(inserted).toEqual([]);
	});

	test('a drop goes to the other list alone and leaves nothing on the rows', async () => {
		const { from, area, orders, inserted } = twoSorted();
		from.drag('a', 0);
		page.under = area;
		page.moveTo(LIST_TOP + 31);
		page.release();
		await settled();

		expect(inserted).toEqual([['ac', 2]]);
		expect(orders).toEqual([]);
		expect(from.seen).toBe('a0 b20 c40');
		expect(from.isClean).toBe(true);
	});
});

describe('dropping into another list', () => {
	test('puts the rows before the one whose middle is below the pointer', async () => {
		const { shelf, area, bag, inserted, ends } = shelfAndBag();
		page.under = area;
		shelf.drag('a', 0);
		page.moveTo(LIST_TOP + 29);
		expect(bag.list.dropPlace).toMatchObject({
			index: 1,
			count: 1,
			top: LIST_TOP + 20,
		});

		page.moveTo(LIST_TOP + 31);
		expect(bag.list.dropPlace?.index).toBe(2);
		page.release();
		await settled();

		expect(inserted).toEqual([['a', 2]]);
		expect(ends).toEqual([true]);
		expect(bag.list.dropPlace).toBeNull();
		expect(shelf.list.ghost).toBeNull();
	});

	test('takes them in at the end, and into an empty list', async () => {
		for (const [keys, index] of [
			['xyz', 3],
			['', 0],
		] as const) {
			const { shelf, area, inserted } = shelfAndBag({ bag: keys });
			page.under = area;
			shelf.drag('a', 400);
			page.release();
			await settled();
			expect(inserted).toEqual([['a', index]]);
			ShownList.clear();
		}
	});

	test('puts them at the nearest place they may be dropped at, or nowhere', async () => {
		for (const [canDropBetween, landed] of [
			[(above: string | null) => above === 'x', [['a', 1]]],
			[() => false, []],
		] as const) {
			const { shelf, area, inserted } = shelfAndBag({ canDropBetween });
			page.under = area;
			shelf.drag('a', 400);
			page.release();
			await settled();
			expect(inserted).toEqual(landed as unknown as [string, number][]);
			ShownList.clear();
		}
	});

	test('does not drop through something lying over the list', async () => {
		const { shelf, area, bag, inserted, ends } = shelfAndBag();
		page.under = area;
		shelf.drag('a', 30);
		expect(bag.list.dropPlace).not.toBeNull();

		page.under = new FakeElement('aside');
		page.moveTo(LIST_TOP + 41);
		expect(bag.list.dropPlace).toBeNull();
		page.release();
		await settled();

		expect(inserted).toEqual([]);
		expect(ends).toEqual([false]);
	});

	test('leaves a drag it does not accept alone', async () => {
		const { area, bag, inserted } = shelfAndBag();
		const stranger = new ShownList('q');
		page.under = area;
		stranger.drag('q', 30);
		expect(bag.list.dropPlace).toBeNull();
		page.release();
		await settled();

		expect(inserted).toEqual([]);
	});

	test('says nothing landed when the list took none', async () => {
		const { shelf, area, ends } = shelfAndBag({ takes: false });
		page.under = area;
		shelf.drag('a', 30);
		page.release();
		await settled();

		expect(ends).toEqual([false]);
	});

	test('a list that goes away during the drag takes nothing in', async () => {
		const { shelf, area, bag, inserted, ends } = shelfAndBag();
		page.under = area;
		shelf.drag('a', 30);
		bag.unmount();
		expect(bag.list.dropPlace).toBeNull();
		page.release();
		await settled();

		expect(inserted).toEqual([]);
		expect(ends).toEqual([false]);
	});

	test('Escape drops nothing', async () => {
		const { shelf, area, bag, inserted } = shelfAndBag();
		page.under = area;
		shelf.drag('a', 30);
		page.pressKey('Escape');
		await settled();

		expect(inserted).toEqual([]);
		expect(bag.list.dropPlace).toBeNull();
		expect(shelf.list.ghost).toBeNull();
	});
});

import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import type { Drag } from '../src/drag-session.svelte';
import { FakeElement, page } from './harness/page';
import {
	givenUp,
	LIST_TOP,
	settled,
	ShownList,
} from './harness/shown-list.svelte';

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

	test('the ghost is as wide as its row, which may be less than the list', () => {
		const { shelf } = shelfAndBag();
		shelf.row('a').width = 180;
		shelf.drag('a', 30);
		expect(shelf.list.ghost).toMatchObject({ width: 180 });
	});

	test('they go in the order of the list, each once, however they were picked', () => {
		const { shelf, area, inserted } = shelfAndBag({
			carried: () => [...'caca'],
		});
		page.under = area;
		shelf.drag('a', 5);
		expect(shelf.list.ghost).toMatchObject({ key: 'a', count: 2 });
		page.release();
		expect(inserted).toEqual([['ac', 1]]);
	});

	test('those that are gone meanwhile are left out, and without the grabbed one it ends', async () => {
		const { shelf, area, inserted } = shelfAndBag({
			carried: () => [...'ab'],
		});
		page.under = area;
		shelf.drag('a', 5);
		shelf.keys = [...'ac'];
		flushSync();
		page.release();
		await settled();
		expect(inserted).toEqual([['a', 1]]);

		shelf.drag('a', 5);
		shelf.keys = [...'c'];
		flushSync();
		expect(shelf.list.isDragging).toBe(false);
		page.release();
		await settled();
		expect(inserted).toEqual([['a', 1]]);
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

	test('a ghost carries them all the way, over an empty place', () => {
		const { from, area } = twoSorted();
		from.drag('b', 25);
		expect(from.list.order.join('')).toBe('acb');
		expect(from.list.ghost).toMatchObject({ key: 'b', left: 0 });
		expect(from.row('b').style.opacity).toBe('0');

		page.under = area;
		page.moveTo(LIST_TOP + 41);
		expect(from.list.order.join('')).toBe('abc');
		expect(from.list.isLifted('b')).toBe(true);
		expect(from.row('b').style.opacity).toBe('0');
		expect(from.list.ghost).toMatchObject({ key: 'b', count: 1 });
	});

	test('back over their own list they are sorted again', async () => {
		const { from, area, orders, inserted } = twoSorted();
		from.drag('b', 25);
		page.under = area;
		page.moveTo(LIST_TOP + 41);
		page.under = from.element;
		page.moveTo(LIST_TOP + 55);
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
		await givenUp();
		expect(from.seen).toBe('a0 b20 c40');
		expect(from.isClean).toBe(true);
	});
});

describe('which way the rows go', () => {
	/** Two sorted lists that take each other's rows in. */
	function twoLists(movement?: 'vertical' | 'free') {
		const orders: string[] = [];
		const list = new ShownList('abc', {
			movement,
			reorder: keys => orders.push(keys.join('')),
		});
		const area = new FakeElement('div');
		new ShownList('xyz', {
			reorder: () => {},
			accepts: () => true,
			insert: () => false,
			dropArea: () => area as unknown as HTMLElement,
		});
		return { list, area, orders };
	}

	test('up and down alone, over another list and between the two', () => {
		const { list, area } = twoLists();
		list.drag('a', 90, 70);
		expect(list.list.ghost).toMatchObject({ left: 0, top: LIST_TOP + 90 });
		page.under = area;
		page.moveTo(LIST_TOP + 200, 400);
		expect(list.list.ghost).toMatchObject({ left: 0, top: LIST_TOP + 190 });
	});

	test('everywhere when it is free', () => {
		const { list, area } = twoLists('free');
		list.drag('a', 90, 70);
		expect(list.list.ghost).toMatchObject({ left: 70, top: LIST_TOP + 90 });
		page.under = area;
		page.moveTo(LIST_TOP + 200, 400);
		expect(list.list.ghost).toMatchObject({ left: 300 });
	});

	test('a list whose rows can go nowhere else moves them itself, unless they are free', () => {
		const alone = new ShownList('abc', { reorder: () => {} });
		alone.drag('a', 90, 70);
		expect(alone.list.ghost).toBeNull();
		expect(alone.seen).toBe('b20 a40 c40');
		ShownList.clear();

		const free = new ShownList('abc', {
			movement: 'free',
			reorder: () => {},
		});
		free.drag('a', 90, 70);
		expect(free.list.ghost).toMatchObject({ left: 70, top: LIST_TOP + 90 });
	});

	test('held at the side of what scrolls the lists, only free rows scroll it', () => {
		for (const movement of ['vertical', 'free'] as const) {
			const list = new ShownList('abcdef', {
				movement,
				reorder: () => {},
				lines: 2,
				viewportWidth: 150,
			});
			list.drag('a', 0, 95);
			page.frame(100);
			page.frame(200);
			const isScrolled = list.scroller!.scrollLeft > 0;
			expect(isScrolled).toBe(movement === 'free');
			ShownList.clear();
		}
	});

	test('outside their own list it does not make room for them, and let go there they go back', async () => {
		const { list, orders } = twoLists('free');
		list.drag('a', 25);
		expect(list.list.order.join('')).toBe('bac');
		page.under = null;
		page.moveTo(LIST_TOP + 310, 170);
		expect(list.list.order.join('')).toBe('abc');
		expect(list.row('a').style.opacity).toBe('0');

		page.release();
		await settled();
		const [slide] = list.row('a').animations;
		expect(slide!.from).toEqual({ x: 70, y: 300 });
		expect(slide!.to).toEqual({ x: 0, y: 0 });
		expect(orders).toEqual([]);
		page.slideTo(list.element, 1);
		expect(list.isClean).toBe(true);
	});

	test('let go over their own list, they slide to the place they are over', async () => {
		const { list, orders } = twoLists('free');
		list.drag('a', 45, 70);
		page.release();
		const [slide] = list.row('a').animations;
		expect(slide!.from).toEqual({ x: 70, y: 45 });
		expect(slide!.to).toEqual({ x: 0, y: 40 });
		await settled();
		expect(orders).toEqual(['bca']);
	});

	test('Escape and a list that takes none send them back, and leave nothing on them', async () => {
		for (const end of [
			() => page.pressKey('Escape'),
			() => page.release(),
		]) {
			const { list, area, orders } = twoLists('free');
			page.under = area;
			list.drag('b', 300, 70);
			end();
			await settled();
			expect(list.row('b').style.opacity).toBe('');
			page.slideTo(list.element, 1);
			expect(list.seen).toBe('a0 b20 c40');
			expect(list.isClean).toBe(true);
			expect(orders).toEqual([]);
			ShownList.clear();
		}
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
	});

	test('leaves the ghost until the list shows them, or it is given up', async () => {
		for (const show of [
			(bag: ShownList) => (bag.keys = [...'xyaz']),
			givenUp,
		]) {
			const { shelf, area, bag } = shelfAndBag();
			page.under = area;
			shelf.drag('a', 31);
			page.release();
			await settled();
			expect(shelf.list.ghost).toMatchObject({ top: LIST_TOP + 31 });

			await show(bag);
			await settled();
			expect(shelf.list.ghost).toBeNull();
			ShownList.clear();
		}
	});

	test('leaves it while a row of a third list is carried', async () => {
		const { shelf, area } = shelfAndBag();
		const third = new ShownList('q', { movement: 'free' });
		page.under = area;
		shelf.drag('a', 31);
		page.release();
		third.drag('q', 200);

		expect(third.list.ghost).toMatchObject({ key: 'q' });
		expect(shelf.list.ghost).toMatchObject({ top: LIST_TOP + 31 });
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

	test('goes to the innermost of lists in each other’s areas, its own among them', () => {
		const options = { reorder: () => {}, movement: 'free' as const };
		const board = new FakeElement('div');
		const outer = new ShownList('xy', {
			...options,
			accepts: () => true,
			dropArea: () => board as unknown as HTMLElement,
		});
		const inner = new ShownList('mn', { ...options, accepts: () => true });
		const own = new ShownList('abc', options);
		board.append(inner.element, own.element);
		own.drag('a', 25);
		expect(outer.list.isAimedAt).toBe(false);
		expect(own.list.order.join('')).toBe('bac');

		page.under = board;
		page.moveTo(LIST_TOP + 90);
		expect(outer.list.isAimedAt).toBe(true);
		page.under = inner.element;
		page.moveTo(LIST_TOP + 91);
		expect([outer.list.isAimedAt, inner.list.isAimedAt]).toEqual([
			false,
			true,
		]);
	});

	test('takes them into a list that appears during the drag', () => {
		const shelf = new ShownList('abc');
		page.under = new FakeElement('div');
		shelf.drag('a', 30);
		const bag = new ShownList('xyz', { accepts: () => true });
		page.under = bag.element;
		page.moveTo(LIST_TOP + 31);

		expect(bag.list.dropPlace).toMatchObject({ index: 2 });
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

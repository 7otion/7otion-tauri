import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import { FakeElement, page } from './harness/page';
import { LIST_TOP, settled, ShownList } from './harness/shown-list.svelte';

afterEach(() => ShownList.clear());

/** Two lists whose second makes room for rows of the first, 20 high and 5 apart. */
function twoLists(
	keys = 'abc',
	into = 'xyz',
	options: {
		insert?: () => Promise<boolean> | boolean;
		carried?: () => string[];
		canDropBetween?: () => boolean;
	} = {},
) {
	const { insert, carried, canDropBetween } = options;
	const inserted: [string, number][] = [];
	const from: ShownList = new ShownList(keys, {
		movement: 'free',
		landing: 'gap',
		gap: 5,
		carried,
		reorder: order => (from.keys = order),
	});
	const area = new FakeElement('div');
	const to: ShownList = new ShownList(into, {
		gap: 5,
		landing: 'gap',
		reorder: () => {},
		canDropBetween,
		accepts: drag => drag.source === from.list,
		insert: (drag, index) => {
			if (insert) return insert();
			const taken = drag.keys as string[];
			inserted.push([taken.join(''), index]);
			from.keys = from.keys.filter(key => !taken.includes(key));
			to.keys = [
				...to.keys.slice(0, index),
				...taken,
				...to.keys.slice(index),
			];
			return true;
		},
		dropArea: () => area as unknown as HTMLElement,
	});
	const settle = () => {
		for (const list of [from, to]) page.slideTo(list.element, 1);
	};
	/** Carries `key` over the second list, its top edge `top` below that of the list. */
	const carryTo = (key: string, top: number) => {
		from.drag(key, 5);
		page.under = area;
		page.moveTo(LIST_TOP + top + 10);
		settle();
	};
	return { from, to, area, inserted, settle, carryTo };
}

describe('a list that makes room for rows of another one', () => {
	test('opens a place as high as the row, and shows no line', () => {
		const { to, carryTo } = twoLists();
		carryTo('a', 24);
		expect(to.seen).toBe('x0 y50 z75');
		expect(to.element.style.height).toBe('95px');
		expect(to.list.dropPlace).toBeNull();

		page.moveTo(LIST_TOP + 80);
		page.slideTo(to.element, 1);
		expect(to.seen).toBe('x0 y25 z50');
	});

	test('the place the row comes from closes until it is back over its own list', () => {
		const { from, carryTo, settle } = twoLists();
		carryTo('b', 0);
		expect(from.row('b').style.opacity).toBe('0');
		expect(from.row('c').getBoundingClientRect().top).toBe(LIST_TOP + 25);
		expect(from.element.style.height).toBe('45px');

		page.under = null;
		page.moveTo(LIST_TOP + 900);
		settle();
		expect(from.row('c').getBoundingClientRect().top).toBe(LIST_TOP + 25);
		expect(from.element.style.height).toBe('45px');

		page.under = from.element;
		page.moveTo(LIST_TOP + 35);
		settle();
		expect(from.row('c').getBoundingClientRect().top).toBe(LIST_TOP + 50);
		expect(from.element.style.height).toBe('');
	});

	test('both are as they were once the rows are elsewhere, or Escape is pressed', async () => {
		for (const leave of [
			() => {
				page.under = null;
				page.moveTo(LIST_TOP + 900, 900);
			},
			() => page.pressKey('Escape'),
		]) {
			const { from, to, carryTo, settle } = twoLists();
			carryTo('a', 24);
			leave();
			settle();
			expect(to.seen).toBe('x0 y25 z50');
			expect(to.element.style.height).toBe('');
			page.pressKey('Escape');
			await settled();
			settle();
			expect(from.seen).toBe('a0 b25 c50');
			expect([from.isClean, to.isClean]).toEqual([true, true]);
			ShownList.clear();
		}
	});

	test('a drop slides in from where it was let go, with nothing else moving', async () => {
		const { from, to, inserted, carryTo, settle } = twoLists();
		carryTo('a', 24);
		const before = [to.seen, from.row('b').getBoundingClientRect().top];
		page.release();
		await settled();

		expect(inserted).toEqual([['a', 1]]);
		const [slide] = to.row('a').animations;
		expect(slide!.from).toEqual({ x: 0, y: 24 - 25 });
		expect([...to.row('y').animations]).toEqual([]);
		expect(from.row('b').getBoundingClientRect().top).toBe(
			before[1] as number,
		);
		settle();
		expect(to.seen).toBe('x0 a25 y50 z75');
		expect(from.seen).toBe('b0 c25');
		expect(from.element.style.height + to.element.style.height).toBe('');
		expect([from.isClean, to.isClean]).toEqual([true, true]);
	});

	test('a drop into a list made before their own moves nothing else either', async () => {
		const to: ShownList = new ShownList('xyz', {
			gap: 5,
			landing: 'gap',
			reorder: () => {},
			accepts: () => true,
			insert: () => {
				from.keys = ['b', 'c'];
				to.keys = ['x', 'a', 'y', 'z'];
				return true;
			},
		});
		const from: ShownList = new ShownList('abc', {
			movement: 'free',
			landing: 'gap',
			gap: 5,
			reorder: () => {},
		});
		from.drag('a', 5);
		page.under = to.element;
		page.moveTo(LIST_TOP + 34);
		for (const list of [from, to]) page.slideTo(list.element, 1);
		page.release();
		await settled();

		for (const list of [from, to]) page.slideTo(list.element, 1);
		expect(from.seen).toBe('b0 c25');
		expect(to.seen).toBe('x0 a25 y50 z75');
		expect([from.isClean, to.isClean]).toEqual([true, true]);
	});

	test('the ghost stays until the row is shown', async () => {
		const save = Promise.withResolvers<boolean>();
		const { from, carryTo } = twoLists('abc', 'xyz', {
			insert: () => save.promise,
		});
		carryTo('a', 24);
		page.release();
		await settled();
		expect(from.list.ghost).toMatchObject({ key: 'a', top: LIST_TOP + 24 });
		save.resolve(false);
		await settled();
		expect(from.list.ghost).toBeNull();
	});

	test('rows it does not take go back, and both close', async () => {
		const { from, to, carryTo, settle } = twoLists('abc', 'xyz', {
			insert: () => false,
		});
		carryTo('a', 24);
		page.release();
		await settled();
		settle();
		expect(from.seen).toBe('a0 b25 c50');
		expect(to.seen).toBe('x0 y25 z50');
		expect([from.isClean, to.isClean]).toEqual([true, true]);
	});

	test('an empty list opens too, and the last row leaves none behind', () => {
		const { from, to, carryTo } = twoLists('a', '');
		carryTo('a', 0);
		expect(to.element.style.height).toBe('20px');
		expect(from.element.style.height).toBe('0px');
	});

	test('one that moved away from under the pointer is still the one', () => {
		const { to, area, carryTo } = twoLists();
		area.pageTop = LIST_TOP;
		area.width = 200;
		area.height = 70;
		carryTo('a', 24);
		area.pageTop -= 30;
		page.under = null;
		page.moveTo(LIST_TOP + 60);
		page.slideTo(to.element, 1);
		expect(to.element.style.height).not.toBe('');
		page.moveTo(LIST_TOP + 71);
		expect(to.element.style.height).toBe('');
	});

	test('one that something lies over is not', () => {
		const { to, area, carryTo } = twoLists();
		area.pageTop = LIST_TOP;
		area.width = 200;
		area.height = 70;
		carryTo('a', 24);
		page.under = new FakeElement('aside');
		page.moveTo(LIST_TOP + 60);

		expect(to.element.style.height).toBe('');
	});

	test('rows carried together keep the grabbed one where it is held', () => {
		const { to, carryTo } = twoLists('abc', 'xyz', {
			carried: () => [...'abc'],
		});
		carryTo('c', 50);
		expect(to.seen).toBe('x75 y100 z125');
	});

	test('it is as high as its rows and the room when one of them is new', () => {
		const { to, carryTo } = twoLists();
		carryTo('a', 24);
		to.keys = [...'xyzn'];
		flushSync();
		page.slideTo(to.element, 1);

		expect(to.seen).toBe('x0 y50 z75 n100');
		expect(to.element.style.height).toBe('120px');
	});

	test('it closes again when nothing may be dropped there any more', async () => {
		let isFull = false;
		const { from, to, carryTo, settle } = twoLists('abc', 'xyz', {
			canDropBetween: () => !isFull,
		});
		carryTo('a', 24);
		isFull = true;
		to.keys = [...'xyzn'];
		flushSync();
		settle();
		expect(to.seen).toBe('x0 y25 z50 n75');
		page.pressKey('Escape');
		await settled();
		settle();
		expect([from.isClean, to.isClean]).toEqual([true, true]);
	});

	test('no row shares what the list is more or less, and its own height comes back', async () => {
		const { from, to, carryTo, settle } = twoLists();
		from.element.display = 'flex';
		to.element.display = 'grid';
		to.element.style.height = '65px';
		carryTo('a', 24);
		expect(to.element.style.alignContent).toBe('start');
		expect(from.row('b').style.flexShrink).toBe('0');

		page.pressKey('Escape');
		await settled();
		settle();
		expect(to.element.style.height).toBe('65px');
		expect(to.element.style.alignContent).toBe('');
		expect(from.isClean).toBe(true);
	});
});

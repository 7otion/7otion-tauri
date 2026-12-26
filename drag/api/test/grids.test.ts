import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import type { Point } from '../src/drag-session.svelte';
import type { MakeRoom } from '../src/grid-orders';
import { GridSorting } from '../src/grid-sorting';
import { FakeElement, page } from './harness/page';
import {
	givenUp,
	LIST_TOP,
	Save,
	settled,
	ShownList,
	type ShownOptions,
} from './harness/shown-list.svelte';

afterEach(() => ShownList.clear());

/** Items of 100 by 20 in columns of two: ace above bdf. */
function grid(
	keys: string,
	options: Pick<
		ShownOptions,
		'reorder' | 'carried' | 'viewportWidth' | 'makeRoom'
	> = {},
): ShownList {
	const shown: ShownList = new ShownList(keys, {
		layout: 'grid',
		lines: 2,
		reorder: order => (shown.keys = order),
		...options,
	});
	return shown;
}

const orderOf = (shown: ShownList) => shown.list.order.join('');

/** Items of 100 by 100, `columns` in each row. */
function places(keys: string, columns: number): Map<string, Point> {
	return new Map(
		[...keys].map((key, at) => [
			key,
			{ x: (at % columns) * 100, y: Math.floor(at / columns) * 100 },
		]),
	);
}

function sorting(
	keys: string,
	columns: number,
	lifted: string,
	canDropBetween: (
		above: string | null,
		below: string | null,
	) => boolean = () => true,
	makeRoom?: MakeRoom,
): GridSorting<string> {
	return new GridSorting(
		places(keys, columns),
		new Set(lifted),
		lifted[0]!,
		canDropBetween,
		makeRoom,
	);
}

describe('the order in a grid', () => {
	test('one step to the side changes nothing but the item beside it', () => {
		const inColumns = grid('wadx');
		inColumns.drag('d', 0, -100);
		page.slideTo(inColumns.element, 1);
		expect(inColumns.corners).toBe('w100,0 a0,20 d0,0 x100,20');

		const inRows = sorting('abcd', 2, 'c');
		inRows.moveTo({ x: 0, y: 0 });
		expect(inRows.order.join('')).toBe('cbad');
	});

	test('those on its way make room by one step, straight and never at an angle', () => {
		const items = sorting('abcdefgh', 3, 'a');
		for (const [x, y, order] of [
			[0, 0, 'abcdefgh'],
			[60, 0, 'bacdefgh'],
			[190, 10, 'bcadefgh'],
			[110, 90, 'becdafgh'],
			[100, 200, 'becdhfga'],
			[0, 200, 'dbcgefah'],
			[0, 0, 'abcdefgh'],
		] as const) {
			items.moveTo({ x, y });
			expect(items.order.join('')).toBe(order);
		}
	});

	test('the way goes along the row or the column first, as the item was carried', () => {
		const items = sorting('abcdefgh', 3, 'a');
		items.moveTo({ x: 0, y: 100 });
		expect(items.order.join('')).toBe('dbcaefgh');
		items.moveTo({ x: 100, y: 100 });
		expect(items.order.join('')).toBe('dbceafgh');
	});

	const anywhere = () => true;

	test('in order, all between its old and its new place move on by one', () => {
		const items = sorting('abcdefghi', 3, 'i', anywhere, 'in-order');
		for (const [x, y, order] of [
			[0, 0, 'iabcdefgh'],
			[100, 100, 'abcdiefgh'],
			[100, 0, 'aibcdefgh'],
			[200, 200, 'abcdefghi'],
		] as const) {
			items.moveTo({ x, y });
			expect(items.order.join('')).toBe(order);
		}
	});

	test('in order, items carried together and what belongs together stay so', () => {
		const together = sorting('abcdef', 3, 'cd', anywhere, 'in-order');
		together.moveTo({ x: 200, y: 100 });
		expect(together.order.join('')).toBe('abefcd');

		const apart = sorting('abBc', 4, 'a', isApart, 'in-order');
		apart.moveTo({ x: 110, y: 0 });
		expect(apart.order.join('')).toBe('abBc');
	});

	test('held where the last row or column is empty, it goes to the end', () => {
		const inRows = sorting('abcdefg', 3, 'a');
		inRows.moveTo({ x: 200, y: 200 });
		expect(inRows.order.join('')).toBe('dbcgefa');
		expect(inRows.moveTo({ x: 80, y: 190 })).toBe(false);

		const inColumns = grid('abcde');
		inColumns.drag('b', 0, 200);
		expect(orderOf(inColumns)).toBe('caedb');
	});

	test('it says it moved only when the order changed', () => {
		const items = sorting('abcd', 2, 'a');
		expect(items.moveTo({ x: 0, y: 0 })).toBe(true);
		expect(items.moveTo({ x: 30, y: 30 })).toBe(false);
		expect(items.moveTo({ x: 90, y: 0 })).toBe(true);
	});

	test('a hand that trembles between two places changes nothing', () => {
		const items = sorting('abcd', 2, 'a');
		items.moveTo({ x: 60, y: 0 });
		for (const x of [49, 51, 48, 52, 49]) {
			expect(items.moveTo({ x, y: 0 })).toBe(false);
		}
		expect(items.moveTo({ x: 40, y: 0 })).toBe(true);
	});

	test('it is held no further out than the outermost places', () => {
		const items = sorting('abcde', 2, 'b');
		items.moveTo({ x: 900, y: -50 });
		expect(items.heldOffsets.get('b')).toEqual({ x: 0, y: 0 });
		items.moveTo({ x: -50, y: 900 });
		expect(items.heldOffsets.get('b')).toEqual({ x: -100, y: 200 });
		expect(items.order.at(-1)).toBe('b');
	});

	test('items carried along stand next to the grabbed one', () => {
		const items = sorting('abcdef', 3, 'cd');
		items.moveTo({ x: 200, y: 0 });
		expect(items.order.join('')).toBe('abcdef');
		items.moveTo({ x: 0, y: 0 });
		expect(items.order.join('')).toBe('cdabef');
		expect([...items.heldOffsets.keys()]).toEqual(['c']);
		expect(items.settledOffsets.get('d')).toEqual({ x: 100, y: -100 });
	});

	test('they reach the end also when the last place has no room for all of them', () => {
		const items = sorting('abcdef', 3, 'cd');
		items.moveTo({ x: 200, y: 100 });
		expect(items.order.join('')).toBe('abfecd');
		expect(items.settledOffsets.get('c')).toEqual({ x: -100, y: 100 });
		expect(items.moveTo({ x: 100, y: 100 })).toBe(false);
	});

	/** A capital letter belongs to the small one before it. */
	const isApart = (above: string | null, below: string | null) =>
		above?.toLowerCase() !== below?.toLowerCase();

	test('it stays out of places it may not be dropped at', () => {
		const items = sorting('abBc', 4, 'a', isApart);
		items.moveTo({ x: 110, y: 0 });
		expect(items.order.join('')).toBe('abBc');
		items.moveTo({ x: 190, y: 0 });
		expect(items.order.join('')).toBe('bBac');

		const below = sorting('Habc', 2, 'c', above => above !== null);
		below.moveTo({ x: 0, y: 0 });
		expect(below.order[0]).toBe('H');
	});

	test('those nothing may be dropped between stay together, and as few as possible move', () => {
		const items = sorting('abcdeEfg', 2, 'a', isApart);
		items.moveTo({ x: 0, y: 300 });
		expect(items.order.join('')).toBe('cbdfeEag');
	});
});

describe('dragging an item of a grid', () => {
	test('it follows the pointer both ways, and the others make room at once', async () => {
		const shown = grid('abcdef');
		expect(shown.corners).toBe('a0,0 b0,20 c100,0 d100,20 e200,0 f200,20');
		shown.drag('b', -15, 95);
		page.slideTo(shown.element, 1);
		expect(shown.corners).toBe('a0,0 b95,5 c100,20 d0,20 e200,0 f200,20');

		page.release();
		page.slideTo(shown.element, 1);
		expect(shown.keys.join('')).toBe('adbcef');
		expect(shown.corners).toBe('a0,0 d0,20 b100,0 c100,20 e200,0 f200,20');
		await settled();
		expect(shown.isClean).toBe(true);
	});

	test('the grid it is made in says how the others make room', async () => {
		const shown = grid('abcdef', { makeRoom: 'in-order' });
		shown.drag('f', -20, -200);
		page.release();
		await settled();
		expect(shown.keys.join('')).toBe('fabcde');
	});

	test('no item jumps when the new order arrives', async () => {
		const save = new Save();
		const shown = grid('abcde', { reorder: save.run });
		shown.drag('a', 15, 190);
		page.release();
		page.slideTo(shown.element, 0.5);
		const seen = shown.corners.split(' ').sort();

		shown.keys = [...orderOf(shown)];
		flushSync();
		expect(shown.corners.split(' ').sort()).toEqual(seen);

		await save.finish();
		page.slideTo(shown.element, 1);
		expect(save.calls).toEqual(['cbeda']);
		expect(shown.isClean).toBe(true);
	});

	test('Escape slides everything back', async () => {
		const save = new Save();
		const shown = grid('abcde', { reorder: save.run });
		const before = shown.corners;
		shown.drag('a', 15, 100);
		page.slideTo(shown.element, 1);
		page.pressKey('Escape');
		await settled();
		page.slideTo(shown.element, 1);

		expect(shown.corners).toBe(before);
		expect(save.calls).toEqual([]);
		expect(shown.isClean).toBe(true);
	});

	test('a drag goes on over items that come and go', async () => {
		const shown = grid('abcde');
		shown.drag('a', 0, 100);
		expect(orderOf(shown)).toBe('cbade');
		shown.keys = [...'nabcd'];
		flushSync();
		expect(orderOf(shown)).toBe('ncabd');

		page.release();
		await settled();
		page.slideTo(shown.element, 1);
		expect(shown.isClean).toBe(true);
	});

	test('held at the side of what scrolls it, it goes on to items out of sight', () => {
		const shown = grid('abcdefgh', { viewportWidth: 150 });
		shown.drag('a', 0, 95);
		for (let frames = 0; frames < 40; frames++) page.frame(20 * frames);

		expect(shown.scroller!.scrollLeft).toBe(250);
		expect(orderOf(shown)).toBe('cbedgfah');
	});

	/** Drags `keys` from a badge beside the grid to the middle of its item at `x`, `y`. */
	function grabFromBadge(
		shown: ShownList,
		keys: string,
		x: number,
		y: number,
	): void {
		const badge = new FakeElement('span');
		badge.addEventListener('pointerdown', event =>
			shown.list.grab(event as PointerEvent, [...keys]),
		);
		page.press(badge, badge);
		page.moveTo(LIST_TOP + y + 10, x + 50);
	}

	test('from outside, the first item that is in the grid is the grabbed one', async () => {
		const shown = grid('abcd');
		grabFromBadge(shown, 'zd', 0, 0);
		expect(orderOf(shown)).toBe('dacb');
		expect(shown.list.ghost).toBeNull();

		page.release();
		await settled();
		page.slideTo(shown.element, 1);
		expect(shown.isClean).toBe(true);
	});

	test('from outside, items that are not in the grid go as a ghost', async () => {
		const shown = grid('abcd');
		grabFromBadge(shown, 'yz', 0, 0);
		expect(orderOf(shown)).toBe('abcd');
		expect(shown.list.ghost).toMatchObject({
			key: 'y',
			count: 2,
			width: 100,
			height: 20,
		});

		page.release();
		await settled();
		expect(shown.keys.join('')).toBe('abcd');
		expect(shown.isClean).toBe(true);
	});

	test('out to another list it goes as large as it is, and the grid is as before', async () => {
		const shown = grid('abcd', { carried: () => ['a', 'b'] });
		const area = new FakeElement('div');
		const inserted: string[] = [];
		new ShownList('xyz', {
			accepts: () => true,
			insert: drag => inserted.push(drag.keys.join('')) > 0,
			dropArea: () => area as unknown as HTMLElement,
		});
		shown.drag('b', 0, 100);
		expect(orderOf(shown)).toBe('cdab');
		page.under = area;
		page.moveTo(LIST_TOP + 31);
		expect(shown.list.ghost).toMatchObject({
			key: 'b',
			count: 2,
			width: 100,
		});
		page.slideTo(shown.element, 1);
		expect(shown.corners).toBe('a0,0 b0,20 c100,0 d100,20');

		page.under = shown.element;
		page.moveTo(LIST_TOP + 30);
		page.slideTo(shown.element, 1);
		expect(shown.corners).toBe('a100,0 b100,20 c0,0 d0,20');
		page.under = area;
		page.moveTo(LIST_TOP + 31);
		page.release();
		await settled();
		page.slideTo(shown.element, 1);
		expect(inserted).toEqual(['ab']);
		await givenUp();
		expect(shown.isClean).toBe(true);
	});
});

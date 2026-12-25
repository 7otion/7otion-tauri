import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import type { Drag } from '../src/drag-session.svelte';
import { FakeElement, page } from './harness/page';
import { Save, settled, ShownList } from './harness/shown-list.svelte';

const UNSETTLED_MS = 400;

afterEach(() => ShownList.clear());

/** A list that takes on every order it is given. */
function sorted(
	keys: string,
	options: ConstructorParameters<typeof ShownList>[1] = {},
): ShownList {
	const shown: ShownList = new ShownList(keys, {
		reorder: order => (shown.keys = order),
		...options,
	});
	return shown;
}

describe('starting a drag', () => {
	test('a press that barely moves stays a click', async () => {
		const shown = sorted('abc');
		page.press(shown.element, shown.row('a'));
		page.moveTo(shown.row('a').getBoundingClientRect().top + 13);

		expect(shown.list.isDragging).toBe(false);
		page.release();
		expect(page.click()).toBe(true);

		page.moveTo(400);
		expect(shown.list.isDragging).toBe(false);
	});

	test('the click after a drop is swallowed, a later one is not', async () => {
		const shown = sorted('abc');
		shown.drag('a', 25);
		page.release();

		expect(page.click()).toBe(false);
		expect(page.click()).toBe(true);
	});

	test('only the main button drags', () => {
		const shown = sorted('abc');
		page.press(shown.element, shown.row('a'), { button: 2 });
		page.moveTo(400);

		expect(shown.list.isDragging).toBe(false);
	});

	test('a row with a handle is dragged only by it', () => {
		const shown = sorted('abc', { hasHandle: true });
		page.press(shown.element, shown.row('a'));
		page.moveTo(400);
		expect(shown.list.isDragging).toBe(false);
		page.release();

		shown.drag('a', 25);
		expect(shown.list.isDragging).toBe(true);
	});

	test('a text field in a row without a handle keeps the pointer', () => {
		const shown = sorted('abc');
		const input = new FakeElement('input');
		shown.row('a').append(input);
		page.press(shown.element, input);
		page.moveTo(400);

		expect(shown.list.isDragging).toBe(false);
	});

	test('a list inside a row is not mistaken for the row', () => {
		const shown = sorted('abc');
		const inner = new FakeElement('li');
		inner.dataset.dragKey = 'c';
		shown.row('a').append(new FakeElement('ul').append(inner));
		page.press(shown.element, inner);
		page.moveTo(150);

		expect(shown.list.isLifted('a')).toBe(true);
		expect(shown.list.isLifted('c')).toBe(false);
	});

	test('a handle in a list inside a row does not drag the row', () => {
		const outer = sorted('ab', { hasHandle: true });
		const inner = sorted('xy', { hasHandle: true, carried: () => [] });
		outer.row('a').append(inner.element);
		const innerHandle = inner.row('x').children[0]!;
		// A press goes from the inner list on to the outer one.
		page.press(inner.element, innerHandle);
		page.press(outer.element, innerHandle);
		page.moveTo(400);
		expect(inner.list.isDragging).toBe(false);
		expect(outer.list.isDragging).toBe(false);
		page.release();

		outer.drag('a', 25);
		expect(outer.list.isDragging).toBe(true);
	});

	test('a row whose only handles are in a list inside it needs none', () => {
		const outer = sorted('ab');
		outer.row('a').append(sorted('xy', { hasHandle: true }).element);
		page.press(outer.element, outer.row('a'));
		page.moveTo(400);

		expect(outer.list.isDragging).toBe(true);
	});

	test('a locked list and a row that carries nothing stay put', () => {
		let isLocked = true;
		const shown = sorted('abc', {
			isLocked: () => isLocked,
			carried: key => (key === 'b' ? [] : [key]),
		});
		shown.drag('a', 25);
		expect(shown.list.isDragging).toBe(false);
		page.release();

		isLocked = false;
		shown.drag('b', 25);
		expect(shown.list.isDragging).toBe(false);
		page.release();

		shown.drag('a', 25);
		expect(shown.list.isDragging).toBe(true);
	});
});

describe('dragging a row', () => {
	test('it follows the pointer and the others make room', () => {
		const shown = sorted('abcde');
		shown.drag('b', 45);
		page.slideTo(shown.element, 1);

		expect(shown.seen).toBe('a0 c20 d40 b65 e80');
		expect(shown.list.order.join('')).toBe('acdbe');
		expect(shown.row('b').style.zIndex).toBe('1');
	});

	test('rows of any height and the gap between them are kept', () => {
		const shown = sorted('abc', { heights: { b: 50 }, gap: 4 });
		expect(shown.seen).toBe('a0 b24 c78');
		shown.drag('a', 60);
		page.slideTo(shown.element, 1);
		page.release();
		page.slideTo(shown.element, 1);

		expect(shown.seen).toBe('b0 a54 c78');
	});

	test('rows carried together travel as one block', async () => {
		const shown = sorted('abcdef', {
			carried: key => ('ace'.includes(key) ? [...'eca'] : [key]),
		});
		shown.drag('c', 25);
		page.slideTo(shown.element, 1);

		expect(shown.seen).toBe('b0 d20 a45 c65 e85 f100');
		page.release();
		await settled();
		expect(shown.keys.join('')).toBe('bdacef');
	});

	test('it stays out of places it may not be dropped at', async () => {
		const shown = sorted('Hab', {
			canDropBetween: (above, _, drag) =>
				drag.keys.join('') === 'b' && above !== null,
		});
		shown.drag('b', -300);
		page.slideTo(shown.element, 1);

		expect(shown.seen).toBe('H0 b20 a40');
		page.release();
		await settled();
		expect(shown.keys.join('')).toBe('Hba');
	});

	test('in a list that scrolls itself the row stays under the pointer', () => {
		const shown = sorted('abcdefghij');
		shown.element.overflowY = 'auto';
		shown.element.height = 100;
		shown.element.scrollTop = 60;
		const before = shown.row('e').getBoundingClientRect().top;
		shown.drag('e', 15);

		expect(shown.row('e').getBoundingClientRect().top).toBe(before + 15);
		expect(shown.list.order.join('')).toBe('abcdfeghij');
	});

	test('it stays under the pointer when the wheel scrolls the list', () => {
		const shown = sorted('abcdefghij', { viewport: 100 });
		shown.drag('a', 25);
		const before = shown.row('a').getBoundingClientRect().top;
		shown.scroller!.scrollTop = 40;
		window.dispatchEvent(new Event('scroll'));

		expect(shown.row('a').getBoundingClientRect().top).toBe(before);
		expect(shown.list.order.join('')).toBe('bcdaefghij');
	});

	test('it scrolls at an edge, and the row stays under the pointer', () => {
		const shown = sorted('abcdefghij', { viewport: 100 });
		shown.drag('a', 88);
		const before = shown.row('a').getBoundingClientRect().top;
		page.frame(20);

		expect(shown.scroller!.scrollTop).toBeGreaterThan(0);
		expect(shown.row('a').getBoundingClientRect().top).toBe(before);
	});
});

describe('dropping a row', () => {
	test('saves the order once, and leaves nothing on the rows', async () => {
		const save = new Save();
		const shown = sorted('abcde', { reorder: save.run });
		shown.drag('b', 45);
		page.release();
		shown.keys = [...'acdbe'];
		await save.finish();
		page.slideTo(shown.element, 1);

		expect(save.calls).toEqual(['acdbe']);
		expect(shown.seen).toBe('a0 c20 d40 b60 e80');
		expect(shown.isClean).toBe(true);
		expect(page.isTicking).toBe(false);
		expect(page.body.style.cursor).toBe('');
	});

	test('says which row was dragged, which the order alone does not', async () => {
		const saved: string[] = [];
		const reorder = (keys: string[], drag: Drag) =>
			saved.push(`${drag.grabbed} makes ${keys.join('')}`);

		sorted('ab', { reorder }).drag('a', 25);
		page.release();
		await settled();
		sorted('ab', { reorder }).drag('b', -25);
		page.release();
		await settled();

		expect(saved).toEqual(['a makes ba', 'b makes ba']);
	});

	test('no row jumps when the new order arrives, even halfway through its slide', async () => {
		const save = new Save();
		const shown = sorted('abcde', { reorder: save.run });
		shown.drag('b', 45);
		page.release();
		page.slideTo(shown.element, 0.5);
		const seen = shown.seen;

		shown.keys = [...'acdbe'];
		flushSync();

		expect(shown.seen).toBe(seen);
		page.slideTo(shown.element, 1);
		expect(shown.seen).toBe('a0 c20 d40 b60 e80');
	});

	test('where it was picked up saves nothing', async () => {
		const save = new Save();
		const ends: boolean[] = [];
		const shown = sorted('abc', {
			reorder: save.run,
			onEnd: landed => ends.push(landed),
		});
		shown.drag('b', 5);
		page.release();
		await settled();
		page.slideTo(shown.element, 1);

		expect(save.calls).toEqual([]);
		expect(ends).toEqual([false]);
		expect(shown.isClean).toBe(true);
	});

	test('no other drag starts while the order is being saved', async () => {
		const save = new Save();
		const shown = sorted('abc', { reorder: save.run });
		shown.drag('a', 25);
		page.release();
		shown.drag('c', -25);
		expect(shown.list.isDragging).toBe(false);
		page.release();

		shown.keys = [...'bac'];
		await save.finish();
		shown.drag('c', -25);
		expect(shown.list.isDragging).toBe(true);
	});

	test('an order the list never takes on is put back', async () => {
		const save = new Save();
		const shown = sorted('abc', { reorder: save.run });
		shown.drag('a', 25);
		page.release();
		await save.finish();
		expect(shown.list.order.join('')).toBe('bac');

		await Bun.sleep(UNSETTLED_MS + 50);
		page.slideTo(shown.element, 1);
		expect(shown.seen).toBe('a0 b20 c40');
		expect(shown.isClean).toBe(true);
	});

	test('a save that fails puts the rows back and hands its error on', async () => {
		const thrown: unknown[] = [];
		const save = new Save();
		const ends: boolean[] = [];
		const shown = sorted('abc', {
			reorder: save.run,
			onEnd: landed => ends.push(landed),
		});
		// Caught here, since Bun fails a run that leaves an error unhandled.
		const drop = shown.list.drop.bind(shown.list);
		shown.list.drop = () =>
			drop().catch(error => {
				thrown.push(error);
				return false;
			});
		shown.drag('a', 25);
		page.release();
		const refused = new Error('refused');
		await save.finish(refused);
		page.slideTo(shown.element, 1);

		expect(thrown).toEqual([refused]);
		expect(ends).toEqual([false]);
		expect(shown.seen).toBe('a0 b20 c40');
		expect(shown.isClean).toBe(true);
	});
});

describe('ending a drag without a drop', () => {
	test('Escape puts everything back, and reaches nothing else', async () => {
		const save = new Save();
		const shown = sorted('abcde', { reorder: save.run });
		shown.drag('b', 45);
		const escape = page.pressKey('Escape');
		await settled();
		page.slideTo(shown.element, 1);

		expect(escape.defaultPrevented).toBe(true);
		expect(save.calls).toEqual([]);
		expect(shown.seen).toBe('a0 b20 c40 d60 e80');
		expect(shown.isClean).toBe(true);
		expect(page.isTicking).toBe(false);
	});

	test('letting go of the button after Escape is not a click', () => {
		const shown = sorted('abc');
		shown.drag('a', 25);
		page.pressKey('Escape');
		page.release();
		expect(page.click()).toBe(false);
		expect(page.click()).toBe(true);
	});

	test('a press after a canceled drag clicks as usual', () => {
		const shown = sorted('abc');
		shown.drag('a', 25);
		window.dispatchEvent(new Event('blur'));
		window.dispatchEvent(new Event('pointerdown'));
		page.release();
		expect(page.click()).toBe(true);
	});

	test('the window losing focus ends it too', async () => {
		const shown = sorted('abc');
		shown.drag('a', 25);
		window.dispatchEvent(new Event('blur'));
		await settled();

		expect(shown.list.isDragging).toBe(false);
		expect(shown.keys.join('')).toBe('abc');
	});

	test('a list that goes away ends its drag, and another can begin', () => {
		const gone = sorted('abc');
		gone.drag('a', 25);
		gone.unmount();
		expect(page.isTicking).toBe(false);

		const shown = sorted('abc');
		shown.drag('a', 25);
		expect(shown.list.isDragging).toBe(true);
	});
});

describe('rows that change during a drag', () => {
	test('it goes on over the rows as they now are', async () => {
		const shown = sorted('abcde');
		shown.drag('b', 45);
		shown.keys = [...'nabcde'];
		flushSync();
		page.slideTo(shown.element, 1);
		expect(shown.seen).toBe('n0 a20 c40 b65 d80 e100');

		shown.keys = [...'nabde'];
		flushSync();
		page.slideTo(shown.element, 1);
		expect(shown.seen).toBe('n0 a20 d40 b65 e80');

		page.release();
		await settled();
		page.slideTo(shown.element, 1);
		expect(shown.keys.join('')).toBe('nadbe');
		expect(shown.isClean).toBe(true);
	});

	test('it ends when the grabbed row is gone', async () => {
		const save = new Save();
		const shown = sorted('abc', { reorder: save.run });
		shown.drag('b', 25);
		shown.keys = [...'ac'];
		flushSync();
		await settled();
		page.slideTo(shown.element, 1);

		expect(shown.list.isDragging).toBe(false);
		expect(save.calls).toEqual([]);
		expect(shown.seen).toBe('a0 c20');
		expect(shown.isClean).toBe(true);
	});

	test('a carried row that is gone is left out of the new order', async () => {
		const shown = sorted('abcd', {
			carried: key => (key === 'a' ? ['a', 'b'] : [key]),
		});
		shown.drag('a', 25);
		shown.keys = [...'acd'];
		flushSync();
		page.release();
		await settled();

		expect(shown.keys.join('')).toBe('cad');
	});
});

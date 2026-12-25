import { describe, expect, test } from 'bun:test';

import { EdgeScroll } from '../src/edge-scroll';
import { FakeElement } from './harness/page';

const TOP = 100;
const VIEWPORT_PX = 200;
const CONTENT_PX = 1000;

function scrolling(): { scroll: EdgeScroll; scroller: FakeElement } {
	const list = new FakeElement('ul');
	list.height = CONTENT_PX;
	const scroller = new FakeElement('div').append(list);
	scroller.overflowY = 'auto';
	scroller.height = VIEWPORT_PX;
	scroller.pageTop = TOP;
	return {
		scroll: new EdgeScroll(list as unknown as HTMLElement, 'y'),
		scroller,
	};
}

/** How far it scrolls in `ms`, a frame every `frameMs`. */
function scrolled(y: number, ms: number, frameMs: number): number {
	const { scroll, scroller } = scrolling();
	scroll.aim({ x: 0, y });
	for (let at = 0; at < ms; at += frameMs) scroll.tick(frameMs);
	return scroller.scrollTop;
}

describe('holding a drag at an edge', () => {
	test('scrolls down near the bottom, and not in the middle', () => {
		expect(scrolled(TOP + VIEWPORT_PX - 10, 100, 10)).toBeGreaterThan(0);
		expect(scrolled(TOP + VIEWPORT_PX / 2, 100, 10)).toBe(0);
	});

	test('scrolls faster closer to the edge', () => {
		const near = scrolled(TOP + VIEWPORT_PX - 5, 100, 10);
		const far = scrolled(TOP + VIEWPORT_PX - 40, 100, 10);

		expect(near).toBeGreaterThan(far * 2);
	});

	test('scrolls as far in the same time on a fast screen as on a slow one', () => {
		for (const y of [TOP + VIEWPORT_PX - 5, TOP + VIEWPORT_PX - 47]) {
			const slow = scrolled(y, 200, 20);
			const fast = scrolled(y, 200, 4);
			expect(Math.abs(fast - slow)).toBeLessThanOrEqual(1);
		}
	});

	test('scrolls back up, and says so only while the list moves', () => {
		const { scroll, scroller } = scrolling();
		scroller.scrollTop = 30;
		scroll.aim({ x: 0, y: TOP + 1 });

		expect(scroll.tick(10)).toBe(true);
		scroll.tick(1000);
		expect(scroller.scrollTop).toBe(0);
		expect(scroll.tick(10)).toBe(false);
	});

	test('does nothing for a list that nothing scrolls', () => {
		const scroll = new EdgeScroll(
			new FakeElement('ul') as unknown as HTMLElement,
			'y',
		);
		scroll.aim({ x: 0, y: 0 });

		expect(scroll.bounds).toBeNull();
		expect(scroll.tick(100)).toBe(false);
	});

	test('passes over an element that has nothing to scroll that way', () => {
		const { scroller } = scrolling();
		const row = new FakeElement('div');
		row.overflowY = 'auto';
		row.append(...scroller.children);
		scroller.replaceChildren(row);
		const [list] = row.children;
		const scroll = new EdgeScroll(list as unknown as HTMLElement, 'y');

		expect(scroll.bounds).toMatchObject({ height: VIEWPORT_PX });
	});

	test('goes no further than to the end of its limit', () => {
		const { scroller } = scrolling();
		const limit = new FakeElement('ul');
		limit.height = 300;
		const below = new FakeElement('p');
		below.height = 700;
		scroller.replaceChildren(limit, below);
		const list = limit as unknown as HTMLElement;
		const scroll = new EdgeScroll(list, 'y', list);
		scroll.aim({ x: 0, y: TOP + VIEWPORT_PX });
		for (let frames = 0; frames < 100; frames++) scroll.tick(1);

		expect(scroller.scrollTop).toBeGreaterThanOrEqual(100);
		expect(scroller.scrollTop).toBeLessThan(105);
	});
});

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
		scroll: new EdgeScroll(list as unknown as HTMLElement),
		scroller,
	};
}

/** How far it scrolls in `ms`, a frame every `frameMs`. */
function scrolled(y: number, ms: number, frameMs: number): number {
	const { scroll, scroller } = scrolling();
	scroll.aim(y);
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
		scroll.aim(TOP + 1);

		expect(scroll.tick(10)).toBe(true);
		scroll.tick(1000);
		expect(scroller.scrollTop).toBe(0);
		expect(scroll.tick(10)).toBe(false);
	});

	test('does nothing for a list that nothing scrolls', () => {
		const scroll = new EdgeScroll(
			new FakeElement('ul') as unknown as HTMLElement,
		);
		scroll.aim(0);

		expect(scroll.bounds).toBeNull();
		expect(scroll.tick(100)).toBe(false);
	});
});

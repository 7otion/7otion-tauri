import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import type { LightboxItem } from '../src/index';
import { pictures, ShownLightbox } from './harness/shown-lightbox.svelte';

const MIXED: LightboxItem[] = [...pictures(2), { key: 'own' }];

afterEach(() => ShownLightbox.clear());

describe('opening and closing', () => {
	test('it is on the page only while an item is shown', async () => {
		const viewer = new ShownLightbox({ shown: null });
		expect(viewer.isOpen).toBe(false);
		await viewer.set({ shown: 1 });
		expect(viewer.isOpen).toBe(true);
		expect(viewer.part('count').textContent.trim()).toBe('2 / 3');
		await viewer.set({ shown: null });
		expect(viewer.isOpen).toBe(false);
	});

	test('it closes when its item is gone', async () => {
		const viewer = new ShownLightbox({ shown: 2 });
		await viewer.set({ items: pictures(2) });
		expect(viewer.isOpen).toBe(false);
	});

	test('Escape, the button and a click beside the item close it', async () => {
		const viewer = new ShownLightbox();
		await viewer.press('Escape');
		expect(viewer.isOpen).toBe(false);
		await viewer.set({ shown: 0 });
		await viewer.click(viewer.part('close'));
		expect(viewer.isOpen).toBe(false);
		await viewer.set({ shown: 0 });
		await viewer.click(viewer.part('picture').parentElement!);
		expect(viewer.isOpen).toBe(false);
	});

	test('the focus goes back to where it was', async () => {
		const opener = document.createElement('button');
		document.body.append(opener);
		opener.focus();
		const viewer = new ShownLightbox();
		expect(document.activeElement).toBe(viewer.part('root'));
		await viewer.press('Escape');
		expect(document.activeElement).toBe(opener);
	});
});

test('it gets the keys while nothing has the focus, until it closes', async () => {
	const viewer = new ShownLightbox();
	expect(await viewer.press('Delete', document.body)).toBe(false);
	await viewer.press('ArrowRight', document.body);
	await viewer.press('Escape', document.body);
	expect(viewer.asked).toEqual([1, null]);
	expect(await viewer.press('ArrowRight', document.body)).toBe(true);
	expect(viewer.asked).toEqual([1, null]);
});

describe('going through the items', () => {
	test('by keys, on from the last to the first', async () => {
		const viewer = new ShownLightbox();
		for (const key of ['ArrowRight', 'End', 'ArrowRight', 'ArrowLeft'])
			await viewer.press(key);
		await viewer.press('Home');
		expect(viewer.asked).toEqual([1, 2, 0, 2, 0]);
	});

	test('by the arrows and the strip', async () => {
		const viewer = new ShownLightbox();
		const [previous, next] = viewer.parts('arrow');
		await viewer.click(next!);
		await viewer.click(previous!);
		await viewer.click(viewer.parts('thumb')[2]!);
		expect(viewer.asked).toEqual([1, 0, 2]);
		expect(viewer.parts('thumb')[2]!.getAttribute('aria-current')).toBe(
			'true',
		);
	});

	test('by dragging the picture to a side, one at a time', async () => {
		const viewer = new ShownLightbox();
		await viewer.drag(viewer.part('picture'), -300);
		await viewer.drag(viewer.part('picture'), 60);
		await viewer.drag(viewer.part('picture'), 20);
		expect(viewer.asked).toEqual([1, 0]);
	});

	test('a single item has no arrows, count or strip', () => {
		const viewer = new ShownLightbox({ items: pictures(1) });
		expect(viewer.parts('arrow')).toHaveLength(0);
		expect(viewer.parts('count')).toHaveLength(0);
		expect(viewer.parts('strip')).toHaveLength(0);
	});

	test('the strip can be left out', () => {
		const viewer = new ShownLightbox({ hasStrip: false });
		expect(viewer.parts('strip')).toHaveLength(0);
		expect(viewer.parts('arrow')).toHaveLength(2);
	});

	test('of many items only the thumbnails in sight are made', () => {
		const viewer = new ShownLightbox({
			items: pictures(5000),
			shown: 2500,
		});
		const labels = viewer
			.parts('thumb')
			.map(thumb => thumb.getAttribute('aria-label'));
		expect(labels).toContain('Picture 2500');
		expect(labels.length).toBeLessThan(40);
	});
});

test('the strip stays where it is scrolled to, after going to another item', async () => {
	const viewer = new ShownLightbox({ items: pictures(500), shown: 100 });
	const labels = () =>
		viewer.parts('thumb').map(thumb => thumb.getAttribute('aria-label'));
	await viewer.press('ArrowRight');
	await viewer.wheel(viewer.part('strip'), 3000);
	await Bun.sleep(300);
	expect(labels()).not.toContain('Picture 101');
	expect(viewer.asked).toEqual([101]);
});

test('an item that leaves is drawn as it was, on closing too', async () => {
	const drawn: string[] = [];
	const items = [{ key: 'a' }, { key: 'b' }];
	let read = () => '';
	const viewer = new ShownLightbox({
		items,
		shown: 'a',
		children: createRawSnippet(item => {
			read = () => String(item().key);
			return { render: () => '<p>Own</p>' };
		}),
	});
	const readA = read;
	void viewer.press('ArrowRight');
	drawn.push(readA());
	const readB = read;
	void viewer.press('Escape');
	drawn.push(readB());
	await viewer.set({});
	expect(drawn).toEqual(['a', 'b']);
});

test('the shown item follows the list when it is made anew', async () => {
	let read = () => '';
	const viewer = new ShownLightbox({
		items: [{ key: 'a', alt: 'old' }],
		shown: 'a',
		children: createRawSnippet<[LightboxItem]>(item => {
			read = () => item().alt!;
			return { render: () => '<p>Own</p>' };
		}),
	});
	await viewer.set({ items: [{ key: 'a', alt: 'new' }] });
	expect(read()).toBe('new');
});

describe('zooming', () => {
	test('a picture is shown whole, and a click goes to its own size and back', async () => {
		const viewer = new ShownLightbox();
		expect(viewer.scale).toBe(0.5);
		await viewer.drag(viewer.part('picture'), 0);
		expect(viewer.scale).toBe(1);
		await viewer.drag(viewer.part('picture'), 0);
		expect(viewer.scale).toBe(0.5);
	});

	test('the wheel and the keys stay between the whole picture and maxZoom', async () => {
		const viewer = new ShownLightbox({ maxZoom: 3 });
		await viewer.wheel(viewer.part('picture'), -100);
		expect(viewer.scale).toBeGreaterThan(0.5);
		for (let i = 0; i < 10; i++) await viewer.press('+');
		expect(viewer.scale).toBe(3);
		await viewer.wheel(viewer.part('picture'), 9000);
		expect(viewer.scale).toBe(0.5);
	});

	test('a zoomed picture is moved by a drag, and the item stays', async () => {
		const viewer = new ShownLightbox();
		await viewer.press('+');
		const before = viewer.part('picture').style.transform;
		await viewer.drag(viewer.part('picture'), -100);
		expect(viewer.part('picture').style.transform).not.toBe(before);
		expect(viewer.asked).toEqual([]);
	});

	test('the next picture is shown whole again', async () => {
		const viewer = new ShownLightbox();
		await viewer.press('+');
		await viewer.press('ArrowRight');
		expect(viewer.scale).toBe(0.5);
		await viewer.press('+');
		expect(viewer.scale).toBe(0.75);
	});
});

test('a picture gone back to while it leaves can be zoomed', async () => {
	const viewer = new ShownLightbox();
	void viewer.press('ArrowRight');
	void viewer.press('ArrowLeft');
	await viewer.press('+');
	expect(viewer.asked).toEqual([1, 0]);
	expect(viewer.scale).toBe(0.75);
});

describe("the app's own component", () => {
	test('it is drawn for an item without a picture', () => {
		const viewer = new ShownLightbox({ items: MIXED, shown: 'own' });
		expect(viewer.part('content').textContent).toContain('Own');
		expect(viewer.parts('picture')).toHaveLength(0);
	});

	test('a field in it keeps the arrow keys, but not Escape', async () => {
		const viewer = new ShownLightbox({ items: MIXED, shown: 'own' });
		const field = document.querySelector<HTMLElement>('#own')!;
		await viewer.press('ArrowRight', field);
		expect(viewer.asked).toEqual([]);
		await viewer.press('Escape', field);
		expect(viewer.asked).toEqual([null]);
	});
});

describe('what the app puts into the viewer', () => {
	function menuIn(viewer: ShownLightbox): HTMLElement {
		const menu = document.createElement('div');
		viewer.part('root').append(menu);
		return menu;
	}

	test('it gets its keys, and the viewer does nothing with them', async () => {
		const viewer = new ShownLightbox();
		const menu = menuIn(viewer);
		for (const key of ['Escape', 'ArrowRight'])
			expect(await viewer.press(key, menu)).toBe(true);
		expect(viewer.asked).toEqual([]);
	});

	test('it can be scrolled', () => {
		const menu = menuIn(new ShownLightbox());
		const event = new WheelEvent('wheel', {
			deltaY: 100,
			bubbles: true,
			cancelable: true,
		});
		menu.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(false);
	});
});

test("the page's shortcuts get no plain keys, and those with Ctrl", async () => {
	const viewer = new ShownLightbox();
	expect(await viewer.press('Delete')).toBe(false);
	const root = viewer.part('root');
	expect(await viewer.press('z', root, { ctrlKey: true })).toBe(true);
	expect(viewer.asked).toEqual([]);
});

import type { Attachment } from 'svelte/attachments';
import { on } from 'svelte/events';

import type { Point } from './view';

type PressOptions = {
	onclick?: (event: PointerEvent) => void;
	/** Called when a press becomes a drag. Returns what gets the distance from where it began. */
	ondrag: () => (distance: Point) => void;
};

/** How far a pointer may move in a click, in pixels. */
const CLICK_SLOP = 4;

/** Tells the clicks on an element from the drags that begin on it. */
export function press(options: PressOptions): Attachment<HTMLElement> {
	return element => {
		let start: Point | null = null;
		let follow: ((distance: Point) => void) | null = null;

		function begin(event: PointerEvent): void {
			if (event.button !== 0 || !event.isPrimary) return;
			start = { x: event.clientX, y: event.clientY };
			follow = null;
		}

		function move(event: PointerEvent): void {
			if (!start || !event.isPrimary) return;
			const x = event.clientX - start.x;
			const y = event.clientY - start.y;
			if (!follow) {
				if (Math.hypot(x, y) <= CLICK_SLOP) return;
				// The click that ends the drag goes to this element, and to no button in it.
				element.setPointerCapture(event.pointerId);
				follow = options.ondrag();
			}
			follow({ x, y });
		}

		function end(event: PointerEvent): void {
			if (!start || !event.isPrimary) return;
			start = null;
			if (!follow) options.onclick?.(event);
		}

		const removers = [
			on(element, 'pointerdown', begin),
			on(element, 'pointermove', move),
			on(element, 'pointerup', end),
			on(element, 'pointercancel', () => (start = null)),
		];
		return () => {
			for (const remove of removers) remove();
		};
	};
}

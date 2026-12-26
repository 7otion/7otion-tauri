import { flushSync } from 'svelte';

import type { Corner } from './trial-list.svelte';

/** How far a press has to travel to be a drag. */
const TRAVEL_PX = 5;

/** The mouse, whose events the page can't tell from real ones. The page is up to date after each. */
export class Pointer {
	at: Corner = { x: 0, y: 0 };

	/** Picks a row up near its top left corner. */
	lift(row: HTMLElement): void {
		const { left, top, height } = row.getBoundingClientRect();
		this.at = { x: left + 10, y: top + Math.min(10, height / 2) };
		this.fire('pointerdown', row);
		this.moveTo({ x: this.at.x, y: this.at.y + TRAVEL_PX });
	}

	moveTo(point: Corner): void {
		this.at = point;
		this.fire('pointermove', this.under);
	}

	letGo(): void {
		this.fire('pointerup', this.under);
	}

	/** Gives a drag up, and lets go after it. */
	escape(): void {
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		this.letGo();
	}

	private get under(): Element {
		return document.elementFromPoint(this.at.x, this.at.y) ?? document.body;
	}

	private fire(type: string, target: Element): void {
		const event = new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			isPrimary: true,
			pointerId: 1,
			pointerType: 'mouse',
			button: type === 'pointermove' ? -1 : 0,
			buttons: type === 'pointerup' ? 0 : 1,
			clientX: this.at.x,
			clientY: this.at.y,
		});
		target.dispatchEvent(event);
		flushSync();
	}
}

/** Brings everything that slides to its place. */
export function finishSlides(): void {
	for (const slide of document.getAnimations()) slide.finish();
}

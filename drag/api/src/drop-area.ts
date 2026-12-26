import type { Drag, Point } from './drag-session.svelte';

/** Where an area was on the page, and how far it was scrolled then. */
type Seen = { rect: DOMRect; scrolled: Point };

/** Where the rows of a drag count as being over a list. */
export class DropArea {
	readonly #drag: Drag;
	readonly #element: () => HTMLElement;
	#entered: Seen | null = null;

	constructor(drag: Drag, element: () => HTMLElement) {
		this.#drag = drag;
		this.#element = element;
	}

	/** Whether it is what is under the pointer, rather than something over it. */
	covers(pointer: Point): boolean {
		const { x, y } = this.pointOver(pointer);
		const hit = document.elementFromPoint(x, y);
		return hit !== null && this.#element().contains(hit);
	}

	/**
	 * Whether it covers the pointer, or did where it was entered: making room moves the lists,
	 * and one that moved away from under the pointer would come right back.
	 */
	keeps(pointer: Point): boolean {
		if (this.covers(pointer)) return true;
		if (!this.#entered) return false;
		const { x, y } = this.pointOver(pointer);
		// It did not move away; something lies over it.
		if (isInside(this.#element().getBoundingClientRect(), { x, y }))
			return false;
		const { rect, scrolled } = this.#entered;
		const now = this.scrolled;
		return isInside(rect, {
			x: x - scrolled.x + now.x,
			y: y - scrolled.y + now.y,
		});
	}

	enter(): void {
		if (this.#entered) return;
		const rect = this.#element().getBoundingClientRect();
		this.#entered = { rect, scrolled: this.scrolled };
	}

	leave(): void {
		this.#entered = null;
	}

	/** Rows that go only up and down are over what is below their middle, wherever they were grabbed. */
	pointOver({ x, y }: Point): Point {
		const { source, offset, width } = this.#drag;
		if (source.movement !== 'vertical') return { x, y };
		return { x: x - offset.x + width / 2, y };
	}

	private get scrolled(): Point {
		let x = 0;
		let y = 0;
		let around = this.#element().parentElement;
		while (around) {
			x += around.scrollLeft;
			y += around.scrollTop;
			around = around.parentElement;
		}
		return { x, y };
	}
}

function isInside(
	{ left, right, top, bottom }: DOMRect,
	{ x, y }: Point,
): boolean {
	return x >= left && x <= right && y >= top && y <= bottom;
}

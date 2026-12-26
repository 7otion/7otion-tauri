import type { Point } from './drag-session.svelte';

/** Where a list is on the page, which may break it into several columns. */
export class ListOnPage {
	readonly element: HTMLElement;

	constructor(element: HTMLElement) {
		this.element = element;
	}

	/** The list, or its first column when it is broken into several. */
	get firstPart(): DOMRect {
		const [first] = this.element.getClientRects();
		return first ?? this.element.getBoundingClientRect();
	}

	/** The column of the list that is at `x`. */
	partAt(x: number): DOMRect {
		const parts = [...this.element.getClientRects()];
		const part = parts.find(({ left, right }) => left <= x && x <= right);
		return part ?? this.firstPart;
	}

	/** Where the rows begin on the page, which a list that scrolls itself carries along. */
	get origin(): Point {
		const { scrollLeft, scrollTop } = this.element;
		const { left, top } = this.firstPart;
		return { x: left - scrollLeft, y: top - scrollTop };
	}
}

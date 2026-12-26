/** Browsers lay out in steps of this. */
const STEP_PX = 1 / 64;

/** A length of a computed style as the page is laid out with it; 0 for a word such as `auto`. */
export function layoutLength(value: string): number {
	return Math.trunc((parseFloat(value) || 0) / STEP_PX) * STEP_PX;
}

/** The height of an element to a fraction of a pixel; in whole ones when it is shown larger or smaller than it is. */
export function layoutHeight(element: HTMLElement): number {
	const { height } = element.getBoundingClientRect();
	const { offsetHeight } = element;
	const isScaled = Math.abs(height - offsetHeight) >= 1;
	return isScaled ? offsetHeight : height;
}

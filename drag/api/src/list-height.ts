import { InlineStyles } from './inline-styles';
import { SLIDE } from './slide';

/**
 * Makes a list as high as what is shown in it while its rows are moved apart or together, which
 * the page knows nothing of. A least height and the like of the app's own go on counting.
 */
export class ListHeight {
	readonly #list: HTMLElement;
	#growth = 0;
	#rowsHeight = 0;
	/** On the list and its rows, while its height is held. */
	#styles: InlineStyles[] = [];
	#slide: Animation | null = null;

	constructor(list: HTMLElement) {
		this.#list = list;
	}

	/** Slides to `growth` more than `rowsHeight`, which the rows take in their own places. */
	grow(growth: number, rowsHeight: number): void {
		const isAsBefore =
			growth === this.#growth && rowsHeight === this.#rowsHeight;
		if (isAsBefore || (!growth && !this.#growth)) return;
		const from = this.now;
		this.release();
		const own = this.now;
		const to = growth ? this.heightFor(growth, rowsHeight, own) : own;
		this.#growth = growth;
		this.#rowsHeight = rowsHeight;
		if (growth) this.hold(to);
		if (from !== to && this.#list.isConnected)
			this.#slide = this.#list.animate(
				{ height: [`${from}px`, `${to}px`] },
				SLIDE.timing,
			);
	}

	/** Gives the list its own height back at once. */
	release(): void {
		this.#slide?.cancel();
		this.#slide = null;
		this.#growth = 0;
		for (const styles of this.#styles) styles.remove();
		this.#styles = [];
	}

	/** Keeps a grid from stretching its rows to the new height, and a flex list from shrinking them. */
	private hold(height: number): void {
		const { display } = getComputedStyle(this.#list);
		const styles = [
			new InlineStyles(this.#list, { height: `${height}px` }),
		];
		this.#styles = styles;
		if (display.endsWith('grid'))
			styles.push(
				new InlineStyles(this.#list, { alignContent: 'start' }),
			);
		if (this.#growth > 0 || !display.endsWith('flex')) return;
		for (const row of this.#list.children)
			if (row instanceof HTMLElement)
				styles.push(new InlineStyles(row, { flexShrink: '0' }));
	}

	private get now(): number {
		return parseFloat(getComputedStyle(this.#list).height);
	}

	private heightFor(growth: number, rowsHeight: number, own: number): number {
		const { overflowY } = getComputedStyle(this.#list);
		const isScroller = overflowY === 'auto' || overflowY === 'scroll';
		const isBroken = this.#list.getClientRects().length > 1;
		if (isScroller || isBroken) return own;
		const filled = rowsHeight + this.frame;
		if (growth > 0) return Math.max(own, filled + growth);
		// One that is higher than its rows is not made by them.
		const hasRoom = own > filled + 1;
		return hasRoom ? own : Math.max(this.frame, filled + growth);
	}

	/** What the list's `height` counts besides its rows. */
	private get frame(): number {
		const style = getComputedStyle(this.#list);
		if (style.boxSizing !== 'border-box') return 0;
		return (
			parseFloat(style.paddingTop) +
			parseFloat(style.paddingBottom) +
			parseFloat(style.borderTopWidth) +
			parseFloat(style.borderBottomWidth)
		);
	}
}

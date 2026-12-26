import { layoutHeight, layoutLength } from './layout-length';
import type { ColumnFill } from './page-columns';

/** The element whose columns CSS breaks a list over. */
export class ColumnsAround {
	readonly #element: HTMLElement;
	readonly #style: CSSStyleDeclaration;
	readonly #list: HTMLElement;

	private constructor(element: HTMLElement, list: HTMLElement) {
		this.#element = element;
		this.#style = getComputedStyle(element);
		this.#list = list;
	}

	/** Null for a list that is in none, that stays whole in them, or that is not shown. */
	static of(list: HTMLElement): ColumnsAround | null {
		if (list.getClientRects().length === 0) return null;
		let element = list;
		while (element.parentElement && ColumnsAround.canBreak(element)) {
			element = element.parentElement;
			const { columnWidth, columnCount } = getComputedStyle(element);
			if (columnWidth !== 'auto' || columnCount !== 'auto')
				return new ColumnsAround(element, list);
		}
		return null;
	}

	/** What scrolls, or stands apart from the text around it, stays whole. */
	private static canBreak(element: HTMLElement): boolean {
		if (element.getClientRects().length > 1) return true;
		const { overflowX, overflowY, position, display } =
			getComputedStyle(element);
		const isApart = position === 'absolute' || position === 'fixed';
		const isInline = display.startsWith('inline');
		const isClipped = overflowX !== 'visible' || overflowY !== 'visible';
		return !isApart && !isInline && !isClipped;
	}

	get fill(): ColumnFill {
		const list = getComputedStyle(this.#list);
		const hasGap = list.display === 'flex' || list.display === 'grid';
		const [first] = this.#list.getClientRects();
		const { top, height, count } = this;
		const above =
			layoutLength(list.borderTopWidth) + layoutLength(list.paddingTop);
		return {
			height: this.#style.columnFill === 'auto' ? height : null,
			count,
			above: first!.top + above - top,
			below:
				layoutLength(list.paddingBottom) +
				layoutLength(list.borderBottomWidth),
			pitch: this.pitchOf(count),
			gap: hasGap ? layoutLength(list.rowGap) : null,
		};
	}

	/** On the page, where the columns begin: below what stands across all of them. */
	private get top(): number {
		const across = [...this.#element.children]
			.filter(child => getComputedStyle(child).columnSpan === 'all')
			.filter(child => this.isAboveList(child))
			.at(-1);
		if (!across) return this.contentTop;
		const { marginBottom } = getComputedStyle(across);
		return (
			across.getBoundingClientRect().bottom + layoutLength(marginBottom)
		);
	}

	private isAboveList(element: Element): boolean {
		const position = element.compareDocumentPosition(this.#list);
		return (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
	}

	private get contentTop(): number {
		const { clientTop, scrollTop } = this.#element;
		const { top } = this.#element.getBoundingClientRect();
		return (
			top + clientTop - scrollTop + layoutLength(this.#style.paddingTop)
		);
	}

	private get height(): number {
		const { offsetHeight, clientHeight } = this.#element;
		const { paddingTop, paddingBottom } = this.#style;
		const borders = offsetHeight - clientHeight;
		const padding = layoutLength(paddingTop) + layoutLength(paddingBottom);
		const taken = this.top - this.contentTop;
		return layoutHeight(this.#element) - borders - padding - taken;
	}

	/** The width of all columns, and a gap for each. */
	private get width(): number {
		const { paddingLeft, paddingRight } = this.#style;
		const padding = layoutLength(paddingLeft) + layoutLength(paddingRight);
		return this.#element.clientWidth - padding + this.gap;
	}

	private get gap(): number {
		const { columnGap, fontSize } = this.#style;
		return layoutLength(columnGap === 'normal' ? fontSize : columnGap);
	}

	private get count(): number {
		const { columnWidth, columnCount } = this.#style;
		const most = parseInt(columnCount) || Infinity;
		const least = layoutLength(columnWidth);
		if (!least) return most;
		const fitting = Math.floor(this.width / (least + this.gap));
		return Math.min(most, Math.max(1, fitting));
	}

	private pitchOf(count: number): number {
		const [first, second] = this.#list.getClientRects();
		if (second) return second.left - first!.left;
		const isLeftwards = this.#style.direction === 'rtl';
		return (this.width / count) * (isLeftwards ? -1 : 1);
	}
}

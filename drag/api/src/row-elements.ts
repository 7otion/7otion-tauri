import type { Point } from './drag-session.svelte';
import { InlineStyles } from './inline-styles';
import { layoutHeight, layoutLength } from './layout-length';
import type { RowSpan } from './lifted-block';
import { ListHeight } from './list-height';
import type { MulticolumnRow } from './multicolumn-list';
import { SLIDE } from './slide';

const VISIBLE_PX = 0.5;
const ROW = '[data-drag-key]';
const HANDLE = '[data-drag-handle]';
const EDITABLE = 'input, textarea, select, [contenteditable]';
const NOWHERE: Point = { x: 0, y: 0 };

/**
 * The row elements of a plain list, and how each is moved from its own place. Uses the CSS
 * `translate` property, which leaves `transform` to the app.
 */
export class RowElements<Key> {
	readonly #list: HTMLElement;
	readonly #height: ListHeight;
	#rows = new Map<Key, HTMLElement>();
	readonly #offsets = new Map<HTMLElement, Point>();
	readonly #slides = new Map<HTMLElement, Animation>();
	readonly #held = new Set<HTMLElement>();
	/** Held rows, and those let down that have not reached their own place yet. */
	readonly #raised = new Set<HTMLElement>();
	/** Rows a ghost stands in for, which leave their place empty. */
	readonly #hidden = new Map<HTMLElement, InlineStyles>();
	/** Rows that came to their own places at once. */
	readonly #arrived: HTMLElement[] = [];
	/** Where each row was seen before the list changed. */
	#seen: Map<HTMLElement, Point> | null = null;

	constructor(list: HTMLElement) {
		this.#list = list;
		this.#height = new ListHeight(list);
	}

	/** The row of `list` an event's target is in, when a drag may start there. */
	static grabbedIn(
		list: HTMLElement,
		target: EventTarget | null,
	): HTMLElement | null {
		if (!(target instanceof Element)) return null;
		let row = target.closest<HTMLElement>(ROW);
		while (row && row.parentElement !== list)
			row = row.parentElement?.closest<HTMLElement>(ROW) ?? null;
		if (!row) return null;
		const handle = target.closest(HANDLE);
		const canGrab = handle
			? RowElements.isHandleOf(row, handle)
			: !RowElements.hasHandle(row) && target.closest(EDITABLE) === null;
		return canGrab ? row : null;
	}

	/** One in a list inside the row is a handle of that list's row. */
	private static isHandleOf(row: HTMLElement, handle: Element): boolean {
		return handle.closest(ROW) === row;
	}

	private static hasHandle(row: HTMLElement): boolean {
		return [...row.querySelectorAll(HANDLE)].some(handle =>
			RowElements.isHandleOf(row, handle),
		);
	}

	static keyOf<Key>(row: HTMLElement, keys: readonly Key[]): Key | undefined {
		return keys.find(key => String(key) === row.dataset.dragKey);
	}

	/** Takes the rows as they now are. */
	take(keys: readonly Key[]): void {
		const byName = new Map<string | undefined, HTMLElement>();
		for (const row of this.#list.children) {
			if (row instanceof HTMLElement)
				byName.set(row.dataset.dragKey, row);
		}
		this.#rows = new Map(
			keys.flatMap(key => {
				const row = byName.get(String(key));
				return row ? [[key, row] as const] : [];
			}),
		);
	}

	/** The rows' own places, one below another. */
	spans(): RowSpan<Key>[] {
		const gap = this.gap ?? 0;
		const rows = this.shown.map(([key, row]) => ({
			key,
			top: this.homeOf(row).y,
			height: row.offsetHeight,
		}));
		return rows.map(({ key, top, height }, index) => {
			const next = rows[index + 1];
			return { key, top, extent: next ? next.top - top : height + gap };
		});
	}

	/** The rows of a list CSS breaks over several columns. */
	multicolumnRows(): MulticolumnRow<Key>[] {
		const rows = this.shown.map(([key, row]) => {
			const { marginTop, marginBottom } = getComputedStyle(row);
			return {
				key,
				home: this.homeOf(row),
				height: RowElements.heightOf(row),
				marginTop: layoutLength(marginTop),
				marginBottom: layoutLength(marginBottom),
				isSplit: row.getClientRects().length > 1,
			};
		});
		// `:first-child` and `:last-child` often take the outer margins away, which a row gets back elsewhere.
		const [first, second] = rows;
		const [beforeLast, last] = rows.slice(-2);
		if (first && second) first.marginTop ||= second.marginTop;
		if (beforeLast && last) last.marginBottom ||= beforeLast.marginBottom;
		return rows;
	}

	/** The space between two rows; null where there are no two, and CSS does not tell it. */
	get gap(): number | null {
		const pair: HTMLElement[] = [];
		for (const row of this.#rows.values()) {
			if (RowElements.isShown(row)) pair.push(row);
			if (pair.length === 2) break;
		}
		const [first, second] = pair;
		if (first && second) {
			const { offsetTop, offsetHeight } = first;
			const gap = second.offsetTop - offsetTop - offsetHeight;
			if (gap >= 0) return gap;
		}
		const gap = parseFloat(getComputedStyle(this.#list).rowGap);
		return isNaN(gap) ? null : gap;
	}

	/** Where each row's own place is, from the list's top left corner. */
	homes(): Map<Key, Point> {
		return new Map(this.shown.map(([key, row]) => [key, this.homeOf(row)]));
	}

	/** For a key without a row here, the size of the first row. */
	sizeOf(key: Key): { width: number; height: number } {
		const row = this.#rows.get(key) ?? [...this.#rows.values()][0];
		return row?.getBoundingClientRect() ?? { width: 0, height: 0 };
	}

	/** Puts lifted rows at their offsets at once, above the others. */
	hold(offsets: ReadonlyMap<Key, Point>): void {
		for (const [key, offset] of offsets) {
			const row = this.#rows.get(key);
			if (!row) continue;
			if (!this.#held.has(row)) this.raise(row);
			this.#offsets.set(row, offset);
			row.style.translate = RowElements.translateOf(offset);
		}
	}

	/** Leaves the places of the rows empty. */
	hide(keys: Iterable<Key>): void {
		for (const key of keys) {
			const row = this.#rows.get(key);
			if (!row || this.#hidden.has(row)) continue;
			// `visibility` would take the cursor out of a field in it.
			const styles = { opacity: '0', pointerEvents: 'none' };
			this.#hidden.set(row, new InlineStyles(row, styles));
		}
	}

	/** Shows the hidden rows again at once. */
	show(): void {
		for (const styles of this.#hidden.values()) styles.remove();
		this.#hidden.clear();
	}

	/** Shows the hidden rows again, sliding to their places from `corner` on the page. */
	reveal(corner: Point): void {
		const rows = [...this.#hidden.keys()];
		this.show();
		this.slideFrom(corner, rows);
	}

	/** Slides rows that are new in the list to their places from `corner` on the page. */
	bringIn(keys: readonly Key[], corner: Point): void {
		this.slideFrom(
			corner,
			keys.flatMap(key => this.#rows.get(key) ?? []),
		);
	}

	private slideFrom(corner: Point, rows: readonly HTMLElement[]): void {
		for (const row of rows) {
			const now = RowElements.offsetNow(row);
			const seen = RowElements.cornerOf(row);
			const from = {
				x: corner.x - seen.x + now.x,
				y: corner.y - seen.y + now.y,
			};
			this.raise(row);
			this.slide(row, from, this.#offsets.get(row) ?? NOWHERE);
		}
		this.settle();
		this.release();
	}

	/** Lets the lifted rows down; they stay above the others until they have slid into place. */
	release(): void {
		this.#held.clear();
	}

	/**
	 * Slides every row that is not held to its offset, a row without one to its own place, and
	 * the list to `growth` more than they take there.
	 */
	arrange(offsets: ReadonlyMap<Key, Point>, growth = 0): void {
		const isChanged = this.#seen !== null;
		if (isChanged) this.#height.release();
		const starts = this.starts();
		this.#seen = null;
		const moved = new Map<HTMLElement, Point>();
		for (const [key, row] of this.#rows) {
			const offset = offsets.get(key) ?? NOWHERE;
			if (this.#held.has(row)) continue;
			const current = this.#offsets.get(row) ?? NOWHERE;
			const isThere = current.x === offset.x && current.y === offset.y;
			if (isThere && !isChanged && !this.#raised.has(row)) continue;
			moved.set(row, offset);
		}
		RowElements.stopTransitions([...moved.keys()]);
		for (const [row, offset] of moved)
			this.slide(row, starts.get(row) ?? offset, offset);
		this.settle();
		this.#height.grow(growth, this.ownHeight);
	}

	/** Remembers where the rows are seen, for `arrange` to slide them from there once the list has changed. */
	remember(): void {
		this.#seen = new Map(
			[...this.#rows.values()].map(row => [
				row,
				RowElements.cornerOf(row),
			]),
		);
	}

	forget(): void {
		this.#seen = null;
	}

	/** What the rows take in their own places. */
	private get ownHeight(): number {
		const rows = [...this.#rows.values()];
		const [first, last] = [rows[0], rows.at(-1)];
		if (!first || !last) return 0;
		return last.offsetTop + last.offsetHeight - first.offsetTop;
	}

	private get shown(): [Key, HTMLElement][] {
		return [...this.#rows].filter(([, row]) => RowElements.isShown(row));
	}

	/** One of `display: none` is nowhere. */
	private static isShown(row: HTMLElement): boolean {
		return row.offsetHeight > 0 || row.getClientRects().length > 0;
	}

	/** Of all parts of a row that may be split between columns. */
	private static heightOf(row: HTMLElement): number {
		const parts = [...row.getClientRects()];
		if (parts.length === 1) return layoutHeight(row);
		return parts.reduce((sum, part) => sum + part.height, 0);
	}

	/** Where a row's own place is, from the list's top left corner. */
	private homeOf(row: HTMLElement): Point {
		const list = this.#list;
		return row.offsetParent === list
			? {
					x: row.offsetLeft + list.clientLeft,
					y: row.offsetTop + list.clientTop,
				}
			: {
					x: row.offsetLeft - list.offsetLeft,
					y: row.offsetTop - list.offsetTop,
				};
	}

	/** The offset each row is seen at now, from its own place. */
	private starts(): Map<HTMLElement, Point> {
		const rows = [...this.#rows.values()].filter(
			row => !this.#held.has(row),
		);
		const seen = this.#seen;
		if (!seen) {
			return new Map(rows.map(row => [row, RowElements.offsetNow(row)]));
		}
		for (const row of rows) {
			this.stopSlide(row);
			row.style.translate = '';
		}
		return new Map(
			rows.flatMap(row => {
				const from = seen.get(row);
				if (!from) return [];
				const { x, y } = RowElements.cornerOf(row);
				return [[row, { x: from.x - x, y: from.y - y }] as const];
			}),
		);
	}

	private static cornerOf(row: HTMLElement): Point {
		const { left, top } = row.getBoundingClientRect();
		return { x: left, y: top };
	}

	private static offsetNow(row: HTMLElement): Point {
		// `none`, one length for x alone, or both.
		const [x, y] = getComputedStyle(row).translate.split(' ');
		return { x: parseFloat(x!) || 0, y: y ? parseFloat(y) : 0 };
	}

	private static translateOf({ x, y }: Point): string {
		return `${x}px ${y}px`;
	}

	private slide(row: HTMLElement, from: Point, to: Point): void {
		this.stopSlide(row);
		const isHome = to.x === 0 && to.y === 0;
		if (isHome) this.#offsets.delete(row);
		else this.#offsets.set(row, to);
		row.style.translate = isHome ? '' : RowElements.translateOf(to);
		if (Math.hypot(from.x - to.x, from.y - to.y) < VISIBLE_PX) {
			if (isHome) this.#arrived.push(row);
			return;
		}
		const slide = row.animate(
			{ translate: [from, to].map(RowElements.translateOf) },
			SLIDE.timing,
		);
		this.#slides.set(row, slide);
		slide.onfinish = () => {
			// The row may have been picked up again before this is told.
			if (this.#slides.get(row) !== slide) return;
			this.#slides.delete(row);
			if (isHome) this.lower(row);
		};
	}

	/** Turns off the app's own transitions, which would delay the rows, until these are lowered. */
	private static stopTransitions(rows: readonly HTMLElement[]): void {
		// Any duration above zero, in a list such as `0s, 0.15s`.
		const transitioned = rows.filter(row =>
			/[1-9]/.test(getComputedStyle(row).transitionDuration),
		);
		for (const row of transitioned) row.style.transitionProperty = 'none';
	}

	/** Lowers the rows that came to their own places without a slide. */
	private settle(): void {
		const arrived = this.#arrived.splice(0);
		const stopped = arrived.find(row => row.style.transitionProperty);
		// Computes the style before the transitions come back, or they would run from the old place.
		if (stopped) void getComputedStyle(stopped).translate;
		for (const row of arrived) this.lower(row);
	}

	private stopSlide(row: HTMLElement): void {
		this.#slides.get(row)?.cancel();
		this.#slides.delete(row);
	}

	private raise(row: HTMLElement): void {
		this.stopSlide(row);
		this.#held.add(row);
		this.#raised.add(row);
		row.style.transitionProperty = 'none';
		row.style.zIndex = '1';
		if (getComputedStyle(row).position === 'static')
			row.style.position = 'relative';
	}

	private lower(row: HTMLElement): void {
		if (row.style.transitionProperty) row.style.transitionProperty = '';
		if (!this.#raised.delete(row)) return;
		row.style.zIndex = '';
		row.style.position = '';
	}
}

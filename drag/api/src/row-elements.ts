import type { RowSpan } from './lifted-block';

const SLIDE_MS = 150;
const SLIDE_EASING = 'ease-out';
const VISIBLE_PX = 0.5;
const ROW = '[data-drag-key]';
const HANDLE = '[data-drag-handle]';
const EDITABLE = 'input, textarea, select, [contenteditable]';

/**
 * The row elements of a plain list, and how each is moved from its own place. Uses the CSS
 * `translate` property, which leaves `transform` to the app.
 */
export class RowElements<Key> {
	readonly #list: HTMLElement;
	#rows = new Map<Key, HTMLElement>();
	readonly #offsets = new Map<HTMLElement, number>();
	readonly #slides = new Map<HTMLElement, Animation>();
	readonly #held = new Set<HTMLElement>();
	/** Held rows, and those let down that have not reached their own place yet. */
	readonly #raised = new Set<HTMLElement>();
	/** Where each row was seen before the list changed. */
	#seen: Map<HTMLElement, number> | null = null;

	constructor(list: HTMLElement) {
		this.#list = list;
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
		const canGrab = row.querySelector(HANDLE)
			? target.closest(HANDLE) !== null
			: target.closest(EDITABLE) === null;
		return canGrab ? row : null;
	}

	static keyOf<Key>(row: HTMLElement, keys: readonly Key[]): Key | undefined {
		return keys.find(key => String(key) === row.dataset.dragKey);
	}

	/** Takes the rows as they now are, each measured in its own place. */
	measure(keys: readonly Key[]): RowSpan<Key>[] {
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
		return this.spans();
	}

	/** Puts lifted rows at their offsets at once, above the others. */
	hold(offsets: ReadonlyMap<Key, number>): void {
		for (const [key, offset] of offsets) {
			const row = this.#rows.get(key);
			if (!row) continue;
			if (!this.#held.has(row)) this.raise(row);
			this.#offsets.set(row, offset);
			row.style.translate = `0 ${offset}px`;
		}
	}

	/** Lets the lifted rows down; they stay above the others until they have slid into place. */
	release(): void {
		for (const row of this.#held) row.style.transitionProperty = '';
		this.#held.clear();
	}

	/** Slides every row that is not held to its offset, a row without one to its own place. */
	arrange(offsets: ReadonlyMap<Key, number>): void {
		const isChanged = this.#seen !== null;
		const starts = this.starts();
		this.#seen = null;
		for (const [key, row] of this.#rows) {
			const offset = offsets.get(key) ?? 0;
			if (this.#held.has(row)) continue;
			const isThere = (this.#offsets.get(row) ?? 0) === offset;
			if (isThere && !isChanged && !this.#raised.has(row)) continue;
			this.slide(row, starts.get(row) ?? offset, offset);
		}
	}

	/** Remembers where the rows are seen, for `arrange` to slide them from there once the list has changed. */
	remember(): void {
		this.#seen = new Map(
			[...this.#rows.values()].map(row => [
				row,
				row.getBoundingClientRect().top,
			]),
		);
	}

	forget(): void {
		this.#seen = null;
	}

	private spans(): RowSpan<Key>[] {
		const list = this.#list;
		const rows = [...this.#rows].map(([key, row]) => ({
			key,
			top:
				row.offsetParent === list
					? row.offsetTop + list.clientTop
					: row.offsetTop - list.offsetTop,
			height: row.offsetHeight,
		}));
		const [first, second] = rows;
		const gap = first && second ? second.top - first.top - first.height : 0;
		return rows.map(({ key, top, height }, index) => {
			const next = rows[index + 1];
			return { key, top, extent: next ? next.top - top : height + gap };
		});
	}

	/** The offset each row is seen at now, from its own place. */
	private starts(): Map<HTMLElement, number> {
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
				const top = seen.get(row);
				return top === undefined
					? []
					: [[row, top - row.getBoundingClientRect().top] as const];
			}),
		);
	}

	private static offsetNow(row: HTMLElement): number {
		const [, y] = getComputedStyle(row).translate.split(' ');
		return y ? parseFloat(y) : 0;
	}

	private slide(row: HTMLElement, from: number, to: number): void {
		this.stopSlide(row);
		if (to) this.#offsets.set(row, to);
		else this.#offsets.delete(row);
		row.style.translate = to ? `0 ${to}px` : '';
		if (Math.abs(from - to) < VISIBLE_PX) {
			if (!to) this.lower(row);
			return;
		}
		const slide = row.animate(
			{ translate: [`0 ${from}px`, `0 ${to}px`] },
			{ duration: RowElements.slideMs(), easing: SLIDE_EASING },
		);
		this.#slides.set(row, slide);
		slide.onfinish = () => {
			this.#slides.delete(row);
			if (!to) this.lower(row);
		};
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
		if (!this.#raised.delete(row)) return;
		row.style.zIndex = '';
		row.style.position = '';
	}

	private static slideMs(): number {
		return matchMedia('(prefers-reduced-motion: reduce)').matches
			? 0
			: SLIDE_MS;
	}
}

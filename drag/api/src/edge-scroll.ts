const EDGE_PX = 48;
const MAX_PX_PER_MS = 2.3;

/** Scrolls a list while the pointer is held near the top or bottom edge of what scrolls it. */
export class EdgeScroll {
	readonly #scroller: HTMLElement | null;
	#speed = 0;
	/** What a frame was too short to scroll: an element scrolls by whole pixels. */
	#remainder = 0;

	constructor(list: HTMLElement) {
		this.#scroller = EdgeScroll.scrollerOf(list);
	}

	get bounds(): DOMRect | null {
		return this.#scroller?.getBoundingClientRect() ?? null;
	}

	aim(y: number): void {
		const { bounds } = this;
		if (!bounds) return;
		const above = bounds.top + EDGE_PX - y;
		const below = y - (bounds.bottom - EDGE_PX);
		if (above > 0) this.#speed = -EdgeScroll.speedAt(above);
		else if (below > 0) this.#speed = EdgeScroll.speedAt(below);
		else this.stop();
	}

	stop(): void {
		this.#speed = 0;
		this.#remainder = 0;
	}

	/** Returns whether the list moved under the pointer. */
	tick(elapsedMs: number): boolean {
		if (!this.#speed || !this.#scroller) return false;
		const distance = this.#speed * elapsedMs + this.#remainder;
		const whole = Math.trunc(distance);
		this.#remainder = distance - whole;
		const before = this.#scroller.scrollTop;
		this.#scroller.scrollTop += whole;
		return this.#scroller.scrollTop !== before;
	}

	private static speedAt(depth: number): number {
		return Math.min(1, depth / EDGE_PX) * MAX_PX_PER_MS;
	}

	private static scrollerOf(list: HTMLElement): HTMLElement | null {
		let element: HTMLElement | null = list;
		while (element && element !== document.body) {
			const { overflowY } = getComputedStyle(element);
			if (overflowY === 'auto' || overflowY === 'scroll') return element;
			element = element.parentElement;
		}
		return null;
	}
}

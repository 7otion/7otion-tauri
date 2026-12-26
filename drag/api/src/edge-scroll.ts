import type { Point } from './drag-session.svelte';

const EDGE_PX = 48;

const AXES = {
	x: {
		coordinate: 'x',
		overflow: 'overflowX',
		content: 'scrollWidth',
		view: 'clientWidth',
		scrolled: 'scrollLeft',
		start: 'left',
		end: 'right',
		// Columns are wide, and would rush by at the speed of rows.
		maxPxPerMs: 1.2,
	},
	y: {
		coordinate: 'y',
		overflow: 'overflowY',
		content: 'scrollHeight',
		view: 'clientHeight',
		scrolled: 'scrollTop',
		start: 'top',
		end: 'bottom',
		maxPxPerMs: 2.3,
	},
} as const;

/** Scrolls a list along one axis while the pointer is held near an edge of what scrolls it. */
export class EdgeScroll {
	readonly #axis: (typeof AXES)[keyof typeof AXES];
	readonly #scroller: HTMLElement | null;
	/** Scrolls no further than to the end of this. */
	readonly #limit: HTMLElement | null;
	#speed = 0;
	/** What a frame was too short to scroll: an element scrolls by whole pixels. */
	#remainder = 0;

	constructor(
		list: HTMLElement,
		axis: keyof typeof AXES,
		limit: HTMLElement | null = null,
	) {
		this.#axis = AXES[axis];
		this.#scroller = this.scrollerOf(list);
		this.#limit = limit;
	}

	get bounds(): DOMRect | null {
		return this.#scroller?.getBoundingClientRect() ?? null;
	}

	/** Whether `element` is among what it scrolls. */
	carries(element: HTMLElement): boolean {
		const scroller = this.#scroller;
		return scroller !== element && !!scroller?.contains(element);
	}

	aim(point: Point): void {
		const { bounds } = this;
		if (!bounds) return;
		const { coordinate, start, end } = this.#axis;
		const at = point[coordinate];
		const before = bounds[start] + EDGE_PX - at;
		const beyond = at - (bounds[end] - EDGE_PX);
		if (before > 0) this.#speed = -this.speedAt(before);
		else if (beyond > 0) this.#speed = this.speedAt(beyond);
		else this.stop();
	}

	stop(): void {
		this.#speed = 0;
		this.#remainder = 0;
	}

	/** Returns whether the list moved under the pointer. */
	tick(elapsedMs: number): boolean {
		if (!this.#speed || !this.#scroller || this.isAtLimit) return false;
		const { scrolled, start } = this.#axis;
		const distance = this.#speed * elapsedMs + this.#remainder;
		const whole = Math.trunc(distance);
		this.#remainder = distance - whole;
		const before = this.#scroller[scrolled];
		// `scroll-behavior: smooth` would begin anew with every frame.
		this.#scroller.scrollBy({ [start]: whole, behavior: 'instant' });
		return this.#scroller[scrolled] !== before;
	}

	private get isAtLimit(): boolean {
		if (!this.#limit || this.#limit === this.#scroller) return false;
		const { start, end } = this.#axis;
		const limit = this.#limit.getBoundingClientRect();
		const bounds = this.bounds!;
		return this.#speed < 0
			? limit[start] >= bounds[start]
			: limit[end] <= bounds[end];
	}

	private speedAt(depth: number): number {
		return Math.min(1, depth / EDGE_PX) * this.#axis.maxPxPerMs;
	}

	private scrollerOf(list: HTMLElement): HTMLElement | null {
		const { overflow, content, view } = this.#axis;
		let element: HTMLElement | null = list;
		while (element && element !== document.body) {
			const value = getComputedStyle(element)[overflow];
			// What scrolls sideways alone is `auto` both ways.
			const isLonger = element[content] > element[view];
			if ((value === 'auto' || value === 'scroll') && isLonger)
				return element;
			element = element.parentElement;
		}
		return null;
	}
}

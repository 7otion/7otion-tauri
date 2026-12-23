const ROW_LEFT_PX = 0;
const ROW_WIDTH_PX = 200;

/** A slide begun with `animate`, at the point `page.slideTo` puts it. */
export class FakeAnimation {
	progress = 0;
	onfinish: (() => void) | null = null;

	constructor(
		private readonly element: FakeElement,
		readonly from: number,
		readonly to: number,
	) {}

	get offset(): number {
		return this.from + (this.to - this.from) * this.progress;
	}

	cancel(): void {
		this.element.animations.delete(this);
	}
}

type Rect = Pick<DOMRect, 'top' | 'height' | 'bottom' | 'left' | 'width'>;

/** What the library uses of an element, laid out as a column of its children. */
export class FakeElement extends EventTarget {
	readonly children: FakeElement[] = [];
	readonly dataset: Record<string, string | undefined> = {};
	readonly attributes = new Set<string>();
	readonly animations = new Set<FakeAnimation>();
	readonly style = {
		translate: '',
		zIndex: '',
		position: '',
		transitionProperty: '',
		cursor: '',
	};
	readonly offsetParent = null;
	readonly clientTop = 0;
	parentElement: FakeElement | null = null;
	overflowY = 'visible';
	/** Where it stands on the page, for an element that is not a row. */
	pageTop = 0;
	height = 0;
	gap = 0;
	#scrollTop = 0;

	constructor(readonly tagName: string) {
		super();
	}

	append(...children: FakeElement[]): this {
		for (const child of children) child.parentElement = this;
		this.children.push(...children);
		return this;
	}

	replaceChildren(...children: FakeElement[]): void {
		this.children.length = 0;
		this.append(...children);
	}

	get contentHeight(): number {
		const gaps = Math.max(0, this.children.length - 1) * this.gap;
		return this.children.reduce(
			(sum, child) => sum + child.offsetHeight,
			gaps,
		);
	}

	get offsetHeight(): number {
		return this.height || this.contentHeight;
	}

	get offsetTop(): number {
		const parent = this.parentElement;
		if (!parent || this.dataset.dragKey === undefined) return 0;
		const above = parent.children.slice(0, parent.children.indexOf(this));
		return above.reduce(
			(sum, row) => sum + row.offsetHeight + parent.gap,
			0,
		);
	}

	get scrollTop(): number {
		return this.#scrollTop;
	}

	set scrollTop(value: number) {
		const most = Math.max(0, this.contentHeight - this.offsetHeight);
		this.#scrollTop = Math.min(Math.max(value, 0), most);
	}

	/** How far it is seen from its own place. */
	get shift(): number {
		const [slide] = this.animations;
		if (slide) return slide.offset;
		const [, y] = this.style.translate.split(' ');
		return y ? parseFloat(y) : 0;
	}

	getBoundingClientRect(): Rect {
		const parent = this.parentElement;
		const origin = parent
			? parent.getBoundingClientRect().top - parent.scrollTop
			: this.pageTop;
		const top = origin + this.offsetTop + this.shift;
		const height = this.offsetHeight;
		return {
			top,
			height,
			bottom: top + height,
			left: ROW_LEFT_PX,
			width: ROW_WIDTH_PX,
		};
	}

	animate({ translate }: { translate: [string, string] }): FakeAnimation {
		const [from, to] = translate.map(value =>
			parseFloat(value.split(' ')[1]!),
		) as [number, number];
		const slide = new FakeAnimation(this, from, to);
		this.animations.add(slide);
		return slide;
	}

	matches(selector: string): boolean {
		return selector.split(', ').some(part => {
			const attribute = /^\[(.+)\]$/.exec(part)?.[1];
			if (attribute === 'data-drag-key')
				return this.dataset.dragKey !== undefined;
			return attribute
				? this.attributes.has(attribute)
				: this.tagName === part;
		});
	}

	closest(selector: string): FakeElement | null {
		if (this.matches(selector)) return this;
		return this.parentElement?.closest(selector) ?? null;
	}

	querySelector(selector: string): FakeElement | null {
		for (const child of this.children) {
			if (child.matches(selector)) return child;
			const found = child.querySelector(selector);
			if (found) return found;
		}
		return null;
	}

	contains(other: FakeElement | null): boolean {
		if (!other) return false;
		return other === this || this.contains(other.parentElement);
	}
}

/** The browser around the elements: its pointer, its frames, and what is under a point. */
class Page {
	readonly body = new FakeElement('body');
	/** What `elementFromPoint` answers. */
	under: FakeElement | null = null;
	#y = 0;
	#frames = new Map<number, (now: number) => void>();
	#lastFrame = 0;

	install(): void {
		Object.assign(globalThis, {
			window: new EventTarget(),
			Element: FakeElement,
			HTMLElement: FakeElement,
			document: {
				body: this.body,
				elementFromPoint: () => this.under,
			},
			getComputedStyle: (element: FakeElement) => ({
				overflowY: element.overflowY,
				position: element.style.position || 'static',
				translate: element.shift ? `0px ${element.shift}px` : 'none',
			}),
			matchMedia: () => ({ matches: false }),
			requestAnimationFrame: (run: (now: number) => void) => {
				this.#frames.set(++this.#lastFrame, run);
				return this.#lastFrame;
			},
			cancelAnimationFrame: (id: number) => this.#frames.delete(id),
		});
	}

	/** Whether anything still waits for a frame, as a drag does until it ends. */
	get isTicking(): boolean {
		return this.#frames.size > 0;
	}

	/** Presses the middle of `target`, a row or something in one, listened for on `on`. */
	press(
		on: FakeElement,
		target: FakeElement,
		init: { button?: number } = {},
	): void {
		const { top, height } = target.getBoundingClientRect();
		this.#y = top + height / 2;
		const event = this.pointer('pointerdown', init);
		Object.defineProperty(event, 'target', { value: target });
		on.dispatchEvent(event);
	}

	moveTo(y: number): void {
		this.#y = y;
		window.dispatchEvent(this.pointer('pointermove'));
	}

	release(): void {
		window.dispatchEvent(this.pointer('pointerup'));
	}

	/** Returns whether the page's own handlers would still get it. */
	click(): boolean {
		return window.dispatchEvent(new Event('click', { cancelable: true }));
	}

	pressKey(key: string): Event {
		const event = new Event('keydown', { cancelable: true });
		Object.assign(event, { key });
		window.dispatchEvent(event);
		return event;
	}

	/** Runs one frame, `elapsedMs` after now. */
	frame(elapsedMs: number): void {
		const waiting = [...this.#frames.values()];
		this.#frames.clear();
		for (const run of waiting) run(performance.now() + elapsedMs);
	}

	/** Puts every slide of `list`'s rows at `progress`, from 0 to 1; at 1 they finish. */
	slideTo(list: FakeElement, progress: number): void {
		for (const row of list.children) {
			for (const slide of [...row.animations]) {
				slide.progress = progress;
				if (progress < 1) continue;
				slide.cancel();
				slide.onfinish?.();
			}
		}
	}

	private pointer(type: string, init: { button?: number } = {}): Event {
		return Object.assign(new Event(type, { cancelable: true }), {
			button: 0,
			isPrimary: true,
			clientX: 50,
			clientY: this.#y,
			...init,
		});
	}
}

export const page = new Page();

import type { Point } from '../../src/drag-session.svelte';

const LIST_WIDTH_PX = 200;
export const ITEM_WIDTH_PX = 100;

/** A slide begun with `animate`, at the point `page.slideTo` puts it. */
export class FakeAnimation {
	progress = 0;
	onfinish: (() => void) | null = null;

	constructor(
		private readonly element: FakeElement,
		readonly from: Point,
		readonly to: Point,
	) {}

	get offset(): Point {
		const { from, to, progress } = this;
		return {
			x: from.x + (to.x - from.x) * progress,
			y: from.y + (to.y - from.y) * progress,
		};
	}

	cancel(): void {
		this.element.animations.delete(this);
	}
}

type Rect = Omit<DOMRect, 'x' | 'y' | 'toJSON'>;

/** What the library uses of an element, laid out as a column of its children or as a grid of them. */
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
		opacity: '',
		pointerEvents: '',
		flexShrink: '',
		alignContent: '',
		height: '',
	};
	readonly offsetParent = null;
	readonly isConnected = true;
	readonly clientTop = 0;
	readonly clientLeft = 0;
	parentElement: FakeElement | null = null;
	overflowX = 'visible';
	overflowY = 'visible';
	columnWidth = 'auto';
	display = 'block';
	transitionDuration = '0s';
	/** Where it stands on the page, for an element that is not a row. */
	pageTop = 0;
	width = 0;
	height = 0;
	gap = 0;
	/** How many children stand one below another before the next column; null for all of them. */
	lines: number | null = null;
	#scrollLeft = 0;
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

	/** Its children in the first column, which is all of them in a list. */
	private get firstColumn(): FakeElement[] {
		return this.children.slice(0, this.lines ?? this.children.length);
	}

	get scrollHeight(): number {
		const children = this.firstColumn;
		const gaps = Math.max(0, children.length - 1) * this.gap;
		return children.reduce((sum, child) => sum + child.offsetHeight, gaps);
	}

	get scrollWidth(): number {
		if (!this.lines) return this.children[0]?.offsetWidth ?? 0;
		const columns = Math.ceil(this.children.length / this.lines);
		return columns * (ITEM_WIDTH_PX + this.gap) - this.gap;
	}

	get offsetHeight(): number {
		if (this.display === 'none') return 0;
		return (
			parseFloat(this.style.height) || this.height || this.scrollHeight
		);
	}

	get offsetWidth(): number {
		if (this.width) return this.width;
		if (this.parentElement?.lines) return ITEM_WIDTH_PX;
		return this.lines ? this.scrollWidth : LIST_WIDTH_PX;
	}

	get clientHeight(): number {
		return this.offsetHeight;
	}

	get clientWidth(): number {
		return this.offsetWidth;
	}

	get offsetLeft(): number {
		const parent = this.parentElement;
		if (!parent?.lines) return 0;
		const column = Math.floor(parent.children.indexOf(this) / parent.lines);
		return column * (ITEM_WIDTH_PX + parent.gap);
	}

	get offsetTop(): number {
		const parent = this.parentElement;
		if (!parent || this.dataset.dragKey === undefined) return 0;
		const at = parent.children.indexOf(this);
		const inColumn = parent.lines ? at % parent.lines : at;
		const above = parent.children.slice(at - inColumn, at);
		return above.reduce(
			(sum, row) => sum + row.offsetHeight + parent.gap,
			0,
		);
	}

	get scrollTop(): number {
		return this.#scrollTop;
	}

	set scrollTop(value: number) {
		const most = Math.max(0, this.scrollHeight - this.clientHeight);
		this.#scrollTop = Math.min(Math.max(value, 0), most);
	}

	get scrollLeft(): number {
		return this.#scrollLeft;
	}

	set scrollLeft(value: number) {
		const most = Math.max(0, this.scrollWidth - this.clientWidth);
		this.#scrollLeft = Math.min(Math.max(value, 0), most);
	}

	scrollBy({ top = 0, left = 0 }: ScrollToOptions): void {
		this.scrollTop += top;
		this.scrollLeft += left;
	}

	/** How far it is seen from its own place. */
	get shift(): Point {
		const [slide] = this.animations;
		return slide ? slide.offset : pointOf(this.style.translate);
	}

	getBoundingClientRect(): Rect {
		const parent = this.parentElement;
		const around = parent?.getBoundingClientRect();
		const left =
			(around ? around.left - parent!.scrollLeft : 0) +
			this.offsetLeft +
			this.shift.x;
		const top =
			(around ? around.top - parent!.scrollTop : this.pageTop) +
			this.offsetTop +
			this.shift.y;
		const width = this.offsetWidth;
		const height = this.offsetHeight;
		return {
			top,
			height,
			bottom: top + height,
			left,
			width,
			right: left + width,
		};
	}

	/** One for each column, as of a list CSS breaks into several. */
	getClientRects(): Rect[] {
		if (this.display === 'none') return [];
		const whole = this.getBoundingClientRect();
		if (!this.lines) return [whole];
		const columns = Math.ceil(this.children.length / this.lines);
		return Array.from({ length: columns }, (_, column) => {
			const left = whole.left + column * (ITEM_WIDTH_PX + this.gap);
			const width = ITEM_WIDTH_PX;
			return { ...whole, left, width, right: left + width };
		});
	}

	/** A change of its height is over at once here. */
	animate({ translate }: { translate?: [string, string] }): FakeAnimation {
		if (!translate)
			return new FakeAnimation(this, pointOf(''), pointOf(''));
		const [from, to] = translate.map(pointOf) as [Point, Point];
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

	querySelectorAll(selector: string): FakeElement[] {
		return this.children.flatMap(child => [
			...(child.matches(selector) ? [child] : []),
			...child.querySelectorAll(selector),
		]);
	}

	contains(other: FakeElement | null): boolean {
		if (!other) return false;
		return other === this || this.contains(other.parentElement);
	}
}

function pointOf(translate: string): Point {
	const [x, y] = translate.split(' ');
	return { x: parseFloat(x!) || 0, y: y ? parseFloat(y) : 0 };
}

type PointerInit = Partial<
	Pick<PointerEvent, 'button' | 'buttons' | 'pointerId' | 'isPrimary'>
>;

/** Another finger than the one that drags. */
export const SECOND_FINGER: PointerInit = { pointerId: 2, isPrimary: false };

/** The browser around the elements: its pointer, its frames, and what is under a point. */
class Page {
	readonly body = new FakeElement('body');
	/** What `elementFromPoint` answers. */
	under: FakeElement | null = null;
	#pointer: Point = { x: 0, y: 0 };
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
				display: element.display,
				transitionDuration: element.transitionDuration,
				columnWidth: element.columnWidth,
				columnCount: 'auto',
				columnFill: 'auto',
				columnGap: '0px',
				overflowX: element.overflowX,
				overflowY: element.overflowY,
				height: `${element.offsetHeight}px`,
				position: element.style.position || 'static',
				translate: `${element.shift.x}px ${element.shift.y}px`,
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
	press(on: FakeElement, target: FakeElement, init: PointerInit = {}): void {
		const { left, top, width, height } = target.getBoundingClientRect();
		this.#pointer = { x: left + width / 2, y: top + height / 2 };
		const event = this.pointer('pointerdown', init);
		Object.defineProperty(event, 'target', { value: target });
		on.dispatchEvent(event);
	}

	moveTo(y: number, x = this.#pointer.x, init: PointerInit = {}): void {
		this.#pointer = { x, y };
		window.dispatchEvent(this.pointer('pointermove', init));
	}

	release(init: PointerInit = {}): void {
		window.dispatchEvent(this.pointer('pointerup', init));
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
			for (const slide of row.animations) {
				slide.progress = progress;
				if (progress < 1) continue;
				slide.cancel();
				slide.onfinish?.();
			}
		}
	}

	private pointer(type: string, init: PointerInit = {}): Event {
		return Object.assign(new Event(type, { cancelable: true }), {
			button: 0,
			buttons: type === 'pointerup' ? 0 : 1,
			pointerId: 1,
			isPrimary: true,
			clientX: this.#pointer.x,
			clientY: this.#pointer.y,
			...init,
		});
	}
}

export const page = new Page();

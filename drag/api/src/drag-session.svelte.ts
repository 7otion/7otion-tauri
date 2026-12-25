export type Point = {
	x: number;
	y: number;
};

/** Rows on their way. `keys` are the source's own, so a list that takes them in checks `source` first. */
export type Drag = {
	source: DragHost;
	keys: readonly any[];
	/** The key of the row under the pointer when it was picked up. */
	grabbed: any;
	/** From the top left corner of the grabbed row to the pointer. */
	offset: Point;
	width: number;
	height: number;
};

export interface DragHost {
	/** @internal Whether rows let go now would be dropped here. */
	readonly isAimedAt: boolean;
	/** @internal */
	begin(drag: Drag): void;
	/** @internal */
	track(point: Point): void;
	/** @internal */
	tick(elapsedMs: number): void;
	/** @internal Whether rows landed in this list. */
	drop(): Promise<boolean>;
	/** @internal */
	cancel(): void;
	/** @internal */
	end(drag: Drag, landed: boolean): void;
}

const ACTIVATION_PX = 4;
const CLICK_SUPPRESSION_MS = 50;

/** The one drag a pointer can make at a time, told to every list. */
export class DragSession {
	static readonly current = new DragSession();

	readonly #hosts = new Set<DragHost>();
	#isArmed = false;
	#letGo: (() => void) | null = null;

	active = $state.raw<Drag | null>(null);
	point = $state.raw<Point>({ x: 0, y: 0 });
	/** Whether rows let go now would be dropped into another list than their own. */
	isOverAnother = false;

	register(host: DragHost): () => void {
		this.#hosts.add(host);
		return () => {
			if (this.active?.source === host) this.cancel();
			this.#hosts.delete(host);
		};
	}

	/** Waits for the pointer to travel, so a click stays a click; `pick` then says what is dragged. */
	arm(event: PointerEvent, pick: (origin: Point) => Drag | null): void {
		if (event.button !== 0 || !event.isPrimary) return;
		if (this.#isArmed || this.active) return;
		const origin = DragSession.pointOf(event);
		const listeners = new AbortController();
		const { signal } = listeners;
		const disarm = () => {
			this.#isArmed = false;
			listeners.abort();
		};
		const move = (moved: PointerEvent) => {
			const point = DragSession.pointOf(moved);
			const travelled = Math.hypot(
				point.x - origin.x,
				point.y - origin.y,
			);
			if (travelled < ACTIVATION_PX) return;
			disarm();
			const drag = pick(origin);
			if (drag) this.begin(drag, point);
		};
		this.#isArmed = true;
		window.addEventListener('pointermove', move, { signal });
		window.addEventListener('pointerup', disarm, { signal });
		window.addEventListener('pointercancel', disarm, { signal });
		DragSession.keepPointer(signal);
	}

	cancel(): void {
		void this.finish(true);
	}

	private begin(drag: Drag, point: Point): void {
		this.active = drag;
		this.point = point;
		this.#letGo = this.hold();
		for (const host of this.#hosts) host.begin(drag);
		this.track();
	}

	/** Follows the pointer until what it returns is called. */
	private hold(): () => void {
		const listeners = new AbortController();
		const { signal } = listeners;
		const move = (event: PointerEvent) => {
			this.point = DragSession.pointOf(event);
			this.track();
		};
		const cancel = () => this.cancel();
		const keydown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return;
			event.preventDefault();
			event.stopImmediatePropagation();
			this.cancel();
		};
		window.addEventListener('pointermove', move, { signal });
		window.addEventListener('pointerup', () => void this.finish(false), {
			signal,
		});
		window.addEventListener('pointercancel', cancel, { signal });
		window.addEventListener('blur', cancel, { signal });
		window.addEventListener('keydown', keydown, { signal, capture: true });
		// The wheel moves the rows under a pointer that holds still.
		window.addEventListener('scroll', () => this.track(), {
			signal,
			capture: true,
		});
		DragSession.keepPointer(signal);
		const stopTicking = this.startTicking();
		const { cursor } = document.body.style;
		document.body.style.cursor = 'grabbing';
		return () => {
			listeners.abort();
			stopTicking();
			document.body.style.cursor = cursor;
		};
	}

	private startTicking(): () => void {
		let last = performance.now();
		const loop = (now: number) => {
			frame = requestAnimationFrame(loop);
			const elapsedMs = Math.max(0, now - last);
			last = now;
			for (const host of this.#hosts) host.tick(elapsedMs);
		};
		let frame = requestAnimationFrame(loop);
		return () => cancelAnimationFrame(frame);
	}

	/** The source comes last: where it shows its rows depends on the others. */
	private track(): void {
		const source = this.active?.source;
		if (!source) return;
		const others = [...this.#hosts].filter(host => host !== source);
		for (const host of others) host.track(this.point);
		this.isOverAnother = others.some(host => host.isAimedAt);
		source.track(this.point);
	}

	private async finish(isCanceled: boolean): Promise<void> {
		const drag = this.active;
		if (!drag) return;
		this.#letGo?.();
		this.#letGo = null;
		this.active = null;
		if (isCanceled) DragSession.suppressClickOfRelease();
		else DragSession.suppressNextClick();
		const hosts = [...this.#hosts];
		const pending = [...hosts];
		let landed = false;
		try {
			if (!isCanceled)
				while (pending.length)
					if (await pending.shift()!.drop()) landed = true;
		} finally {
			for (const host of pending) host.cancel();
			for (const host of hosts) host.end(drag, landed);
		}
	}

	private static pointOf(event: PointerEvent): Point {
		return { x: event.clientX, y: event.clientY };
	}

	/** Selecting text, or the browser's own dragging of an image or a link, would take the pointer away. */
	private static keepPointer(signal: AbortSignal): void {
		const prevent = (event: Event) => event.preventDefault();
		window.addEventListener('selectstart', prevent, { signal });
		window.addEventListener('dragstart', prevent, { signal });
	}

	/** A canceled drag ends with the button still held; a new press means it was let go unseen. */
	private static suppressClickOfRelease(): void {
		const listeners = new AbortController();
		const { signal } = listeners;
		const release = () => {
			listeners.abort();
			DragSession.suppressNextClick();
		};
		window.addEventListener('pointerup', release, { signal });
		window.addEventListener('pointerdown', () => listeners.abort(), {
			signal,
			capture: true,
		});
	}

	/** Letting go over the row that was grabbed is a click to the browser. */
	private static suppressNextClick(): void {
		const listeners = new AbortController();
		const swallow = (event: MouseEvent) => {
			event.stopPropagation();
			event.preventDefault();
			listeners.abort();
		};
		window.addEventListener('click', swallow, {
			signal: listeners.signal,
			capture: true,
		});
		setTimeout(() => listeners.abort(), CLICK_SUPPRESSION_MS);
	}
}

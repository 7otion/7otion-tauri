import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import type { Movement } from './drag-list-options';

export type Point = {
	x: number;
	y: number;
};

/** Rows on their way. `keys` are the source's own, so a list that takes them in checks `source` first. */
export type Drag = {
	source: DragHost;
	/** In the order of the source, without those it has lost since. */
	keys: readonly any[];
	/** The key of the row under the pointer when it was picked up. */
	grabbed: any;
	/** From the top left corner of the grabbed row to the pointer. */
	offset: Point;
	width: number;
	height: number;
	/** Of each row, by its key. */
	heights: ReadonlyMap<any, number>;
	/** Between two rows of the source. */
	gap: number;
};

/** The rows of a drag, and the pointer they are at. */
type Carried = {
	drag: Drag;
	point: Point;
};

/** What the pointer that was pressed does. */
type PointerHandlers = {
	move: (event: PointerEvent) => void;
	release: () => void;
	/** It was let go where the page did not see it, or taken away. */
	lose: () => void;
};

export interface DragHost {
	/** @internal Whether rows let go now would be dropped here. */
	readonly isAimedAt: boolean;
	/** @internal Whether it takes in the rows of the drag going on. */
	readonly isOpen: boolean;
	/** @internal Whether the rows of the drag going on are its own, and sorted in it. */
	readonly isSorting: boolean;
	/** @internal Whether its rows make room for those of another list. */
	readonly makesRoom: boolean;
	/** @internal Where rows may be let go. */
	readonly areaElement: HTMLElement;
	/** @internal Which way its own rows go; undefined where there is nothing to choose. */
	readonly movement: Movement | undefined;
	/** @internal */
	begin(drag: Drag): void;
	/** @internal Whether its own rows, or those it takes in, are over it. */
	covers(point: Point): boolean;
	/** @internal Whether rows that are over it stay so. */
	keeps(point: Point): boolean;
	/** @internal For the source of the drag, and the list its rows are over. */
	track(point: Point): void;
	/** @internal For every other list. */
	leave(): void;
	/** @internal Returns whether the rows moved under the pointer. */
	tick(elapsedMs: number): boolean;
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

	/** By their source: rows let go that the list they went to does not show yet. */
	readonly #inFlight = new SvelteMap<DragHost, Carried>();

	active = $state.raw<Drag | null>(null);
	point = $state.raw<Point>({ x: 0, y: 0 });
	/** Whether another list takes them in, so that they can leave their own. */
	canLeave = false;
	/** Whether the rows are carried by a ghost all the way, as no list can show them outside itself. */
	isLoose = $state(false);
	/** The list other than their own that rows let go now would be dropped into. */
	aimedAt: DragHost | null = null;
	/** Where the pointer counts as being sideways, for rows that go only up and down. */
	#lockedX: number | null = null;

	register(host: DragHost): () => void {
		this.#hosts.add(host);
		untrack(() => this.join(host));
		return () => {
			if (this.active?.source === host) this.cancel();
			this.#hosts.delete(host);
			if (this.aimedAt === host) this.aimedAt = null;
		};
	}

	/** Waits for the pointer to travel, so a click stays a click; `pick` then says what is dragged. */
	arm(event: PointerEvent, pick: (origin: Point) => Drag | null): void {
		if (event.button !== 0 || !event.isPrimary) return;
		if (this.#isArmed || this.active) return;
		const origin = DragSession.pointOf(event);
		const listeners = new AbortController();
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
			if (drag) this.begin(drag, origin, moved);
		};
		this.#isArmed = true;
		DragSession.listen(event.pointerId, listeners.signal, {
			move,
			release: disarm,
			lose: disarm,
		});
	}

	cancel(): void {
		void this.finish(true);
	}

	/** The rows of `source` on their way, until they are shown where they went. */
	carriedFrom(source: DragHost): Carried | null {
		const { active } = this;
		if (active?.source === source)
			return { drag: active, point: this.point };
		return this.#inFlight.get(source) ?? null;
	}

	/** The rows of `drag` are shown where they went, or never will be. */
	land(drag: Drag): void {
		const { source } = drag;
		if (this.#inFlight.get(source)?.drag === drag)
			this.#inFlight.delete(source);
	}

	/** Lands the rows `source` let go once none of them is among its `keys`: another list has them, shown or not. */
	landWithout(source: DragHost, keys: readonly any[]): void {
		const drag = this.#inFlight.get(source)?.drag;
		if (drag && !drag.keys.some(key => keys.includes(key))) this.land(drag);
	}

	private begin(drag: Drag, origin: Point, moved: PointerEvent): void {
		this.active = drag;
		this.#letGo = this.hold(moved.pointerId);
		for (const host of this.#hosts) host.begin(drag);
		const { movement, isSorting } = drag.source;
		this.canLeave = this.others.some(host => host.isOpen);
		this.isLoose = this.canLeave || movement === 'free' || !isSorting;
		const isLocked = this.isLoose && movement === 'vertical';
		this.#lockedX = isLocked ? origin.x : null;
		this.follow(DragSession.pointOf(moved));
	}

	/** Tells a list that appears of the drag going on. Rows that no ghost carries can't come to it. */
	private join(host: DragHost): void {
		if (!this.active || !this.isLoose) return;
		host.begin(this.active);
		this.canLeave ||= host.isOpen;
	}

	private get others(): DragHost[] {
		return [...this.#hosts].filter(host => host !== this.active?.source);
	}

	private follow({ x, y }: Point): void {
		this.point = { x: this.#lockedX ?? x, y };
		this.track();
	}

	/** Follows the pointer until what it returns is called. */
	private hold(pointerId: number): () => void {
		const listeners = new AbortController();
		const { signal } = listeners;
		const keydown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return;
			event.preventDefault();
			event.stopImmediatePropagation();
			this.cancel();
		};
		DragSession.listen(pointerId, signal, {
			move: event => this.follow(DragSession.pointOf(event)),
			release: () => void this.finish(false),
			lose: () => this.cancel(),
		});
		window.addEventListener('keydown', keydown, { signal, capture: true });
		// The wheel moves the rows under a pointer that holds still.
		window.addEventListener('scroll', () => this.track(), {
			signal,
			capture: true,
		});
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
			const isMoved = [...this.#hosts].map(host => host.tick(elapsedMs));
			if (isMoved.includes(true)) this.track();
		};
		let frame = requestAnimationFrame(loop);
		return () => cancelAnimationFrame(frame);
	}

	/** The source comes last: where it shows its rows depends on the others. */
	private track(): void {
		const source = this.active?.source;
		if (!source) return;
		const { others, point } = this;
		const aimed = this.listAt(point, source);
		for (const host of others) if (host !== aimed) host.leave();
		aimed?.track(point);
		this.aimedAt = aimed?.isAimedAt ? aimed : null;
		source.track(point);
	}

	/** The other list the rows are over. Of areas inside each other the innermost counts; null when that is their own. */
	private listAt(point: Point, source: DragHost): DragHost | null {
		const covered = this.others.filter(host => host.covers(point));
		if (this.aimedAt?.keeps(point)) covered.unshift(this.aimedAt);
		if (!covered.length) return null;
		if (source.covers(point)) covered.push(source);
		const innermost = covered.find(host =>
			covered.every(({ areaElement }) =>
				areaElement.contains(host.areaElement),
			),
		);
		const over = innermost ?? covered[0]!;
		return over === source ? null : over;
	}

	private async finish(isCanceled: boolean): Promise<void> {
		const drag = this.active;
		if (!drag) return;
		this.#letGo?.();
		this.#letGo = null;
		// The source first, or it would see its rows gone before it knows of the drop.
		const hosts = [drag.source, ...this.others];
		if (this.aimedAt && !isCanceled)
			this.#inFlight.set(drag.source, { drag, point: this.point });
		this.active = null;
		this.aimedAt = null;
		if (isCanceled) DragSession.suppressClickOfRelease();
		else DragSession.suppressNextClick();
		let landed = false;
		try {
			if (isCanceled) for (const host of hosts) host.cancel();
			else landed = await DragSession.dropIn(hosts);
		} finally {
			if (!landed) this.land(drag);
			for (const host of hosts) host.end(drag, landed);
		}
	}

	/** All at the same moment: by the time one has saved, another drag may be going on. */
	private static async dropIn(hosts: readonly DragHost[]): Promise<boolean> {
		const taken = await Promise.all(hosts.map(host => host.drop()));
		return taken.includes(true);
	}

	/** To that pointer alone, and in the capture phase, since the app may stop an event. */
	private static listen(
		pointerId: number,
		signal: AbortSignal,
		{ move, release, lose }: PointerHandlers,
	): void {
		const options = { signal, capture: true };
		const ofPointer =
			(run: (event: PointerEvent) => void) => (event: PointerEvent) => {
				if (event.pointerId === pointerId) run(event);
			};
		const moved = ofPointer(event => {
			if (event.buttons === 0) lose();
			else move(event);
		});
		window.addEventListener('pointermove', moved, options);
		window.addEventListener('pointerup', ofPointer(release), options);
		window.addEventListener('pointercancel', ofPointer(lose), options);
		window.addEventListener('blur', lose, { signal });
		DragSession.keepPointer(signal);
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

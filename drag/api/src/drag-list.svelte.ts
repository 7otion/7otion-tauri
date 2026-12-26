import { untrack } from 'svelte';
import type { Attachment } from 'svelte/attachments';
import { SvelteSet } from 'svelte/reactivity';

import { ColumnSorting } from './column-sorting.svelte';
import type { DragListOptions, Movement } from './drag-list-options';
import {
	DragSession,
	type Drag,
	type DragHost,
	type Point,
} from './drag-session.svelte';
import { DropArea } from './drop-area';
import { EdgeScroll } from './edge-scroll';
import { GridSorting } from './grid-sorting';
import { type DropPlace, IncomingRows } from './incoming-rows.svelte';
import type { DropRule } from './lifted-block';
import { type Box, ListMeasures } from './list-measures';
import { ListOnPage } from './list-on-page';
import { RowElements } from './row-elements';
import type { Sorting } from './sorting';

export type Ghost<Key> = {
	key: Key;
	count: number;
	left: number;
	top: number;
	width: number;
	height: number;
};

/** Rows of another list let go into this one, which does not show them yet. */
type Arrival = {
	/** Where on the page the grabbed one was let go. */
	corner: Point;
	hasRoom: boolean;
};

/** Rows of this list let go into another one, while this one still has them. */
type Departure = {
	isClosed: boolean;
};

/** How long a dropped order is shown while the list has not taken it on. */
const UNSETTLED_MS = 400;

/**
 * A list whose rows can be dragged: sorted within it, or out of it into another one. Made in
 * the component that shows the list, so its effects run around that component's own.
 */
export class DragList<Key> implements DragHost {
	readonly #options: DragListOptions<Key>;
	readonly #session = DragSession.current;
	readonly #lifted = new SvelteSet<Key>();

	#page: ListOnPage | null = null;
	#measures: ListMeasures<Key> | null = null;
	/** Null for a virtual list, whose rows the app places. */
	#rows: RowElements<Key> | null = null;
	/** The one for up and down first. */
	#scrolls: EdgeScroll[] = [];
	#keys: readonly Key[] = [];
	/** Where the rows were when they were last looked at, for lists that move while the pointer holds still. */
	#lastOrigin: Point | null = null;
	#arrival: Arrival | null = null;
	#departure: Departure | null = null;
	#drag: Drag | null = null;

	#sorting = $state.raw<Sorting<Key> | null>(null);
	/** The order shown while a drag goes on, and after it until the list has taken it on. */
	#preview = $state.raw<readonly Key[] | null>(null);
	/** Whether the rows lifted out of a sorted list are outside it, over another one or none. */
	#isOut = false;
	/** Whether their places here are closed up meanwhile. */
	#isClosed = false;
	#area: DropArea | null = null;
	#incoming = $state.raw<IncomingRows<Key> | null>(null);

	constructor(options: DragListOptions<Key>) {
		this.#options = options;
		$effect.pre(() => {
			options.keys();
			untrack(() => {
				if (this.isUnsettled) this.#rows?.remember();
			});
		});
		$effect(() => {
			const keys = options.keys();
			untrack(() => this.follow(keys));
		});
	}

	/** The keys in the order to show them, which changes as rows are dragged. */
	readonly order = $derived.by((): readonly Key[] => {
		const keys = this.#options.keys();
		const preview = this.#preview;
		if (!preview) return keys;
		const present = new Set(keys);
		const placed = new Set(preview);
		return [
			...preview.filter(key => present.has(key)),
			...keys.filter(key => !placed.has(key)),
		];
	});

	/** Whether rows of this list are being dragged. */
	readonly isDragging = $derived.by(
		() => this.#session.active?.source === this,
	);

	/** The rows on their way, for `DragGhost`; none in a sorted list they cannot leave. */
	readonly ghost = $derived.by((): Ghost<Key> | null => {
		const drag = this.#session.active ?? this.#session.landing;
		if (drag?.source !== this) return null;
		if (this.#sorting && !this.#session.isLoose) return null;
		const { x, y } = this.cornerOf(drag);
		return {
			key: drag.grabbed as Key,
			count: drag.keys.length,
			left: x,
			top: y,
			width: drag.width,
			height: drag.height,
		};
	});

	/** Where rows of another list would land, for `DropLine`; null where the rows make room for them. */
	get dropPlace(): DropPlace | null {
		return this.makesRoom ? null : (this.#incoming?.place ?? null);
	}

	/** For the element whose children are the rows. */
	readonly attach: Attachment<HTMLElement> = element => {
		const listeners = new AbortController();
		this.#page = new ListOnPage(element);
		this.#rows = this.#options.virtual ? null : new RowElements(element);
		this.#measures = new ListMeasures(
			this.#page,
			this.#rows,
			this.#options,
		);
		element.addEventListener('pointerdown', event => this.arm(event), {
			signal: listeners.signal,
		});
		const unregister = this.#session.register(this);
		return () => {
			listeners.abort();
			unregister();
			this.cancel();
			this.#page = null;
			this.#measures = null;
			this.#rows = null;
		};
	};

	isLifted(key: Key): boolean {
		return this.#lifted.has(key);
	}

	/** Where a lifted row of a virtual list is, from the list's top edge; null for every other row, and while a ghost carries it. */
	topOf(key: Key): number | null {
		const sorting = this.#sorting;
		if (this.#session.isLoose || !(sorting instanceof ColumnSorting))
			return null;
		return sorting.topOf(key);
	}

	/**
	 * Starts a drag of `keys` from an element outside the list, such as a badge that counts the
	 * selection. The first of them that is in the list is the grabbed one.
	 */
	grab(event: PointerEvent, keys: readonly Key[]): void {
		const grabbed = keys.find(key => this.includes(key)) ?? keys[0];
		if (grabbed === undefined || !this.canDrag) return;
		this.#session.arm(event, origin => {
			if (!this.#page) return null;
			const box = this.#measures!.boxAround(origin, grabbed);
			return this.dragOf(keys, grabbed, origin, box);
		});
	}

	/** @internal */
	get isAimedAt(): boolean {
		return !!this.#incoming?.place;
	}

	/** @internal */
	get isOpen(): boolean {
		return this.#incoming !== null;
	}

	/** @internal */
	get makesRoom(): boolean {
		return this.#options.landing === 'gap';
	}

	/** @internal */
	get movement(): Movement | undefined {
		const { movement, reorder } = this.#options;
		if (movement || this.isGrid || !reorder) return movement;
		return 'vertical';
	}

	/** @internal */
	begin(drag: Drag): void {
		const isSource = drag.source === this;
		if (!this.#page || (!isSource && !this.accepts(drag))) return;
		this.#drag = drag;
		this.#scrolls = this.scrollsOf(this.#page.element, drag);
		this.#lastOrigin = this.#page.origin;
		this.#area = new DropArea(drag, () => this.areaElement);
		if (!isSource) {
			this.#incoming = this.expect(drag, this.#area);
			return;
		}
		for (const key of drag.keys) this.#lifted.add(key as Key);
		if (this.#options.reorder && this.includes(drag.grabbed as Key))
			this.#sorting = this.sortingFor(drag);
	}

	/** @internal */
	covers(point: Point): boolean {
		return this.isTakingIn && this.#area!.covers(point);
	}

	/** @internal */
	keeps(point: Point): boolean {
		return this.isTakingIn && this.#area!.keeps(point);
	}

	/** @internal */
	track(point: Point): void {
		const drag = this.#drag;
		if (!drag || !this.#page) return;
		if (this.#incoming) {
			for (const scroll of this.#scrolls) scroll.aim(point);
			this.#incoming.aim(point);
		} else if (this.#sorting) this.sort(drag, this.#sorting, point);
	}

	/** @internal */
	leave(): void {
		for (const scroll of this.#scrolls) scroll.stop();
		this.#incoming?.leave();
	}

	/** @internal */
	tick(elapsedMs: number): boolean {
		if (!this.#drag || !this.#page) return false;
		for (const scroll of this.#scrolls) scroll.tick(elapsedMs);
		const { x, y } = this.#page.origin;
		const last = this.#lastOrigin;
		this.#lastOrigin = { x, y };
		return last?.x !== x || last.y !== y;
	}

	/** @internal */
	async drop(): Promise<boolean> {
		const drag = this.#drag;
		const preview = this.#sorting && this.#preview;
		const place = this.#incoming?.place;
		const isTaken = drag && place && this.accepts(drag);
		if (isTaken) {
			const corner = this.cornerOf(drag);
			this.#arrival = { corner, hasRoom: this.makesRoom };
		}
		this.letGo();
		if (drag?.source === this)
			return preview ? this.settle(preview, drag) : false;
		if (!isTaken) return false;
		return (await this.#options.insert?.(drag, place.index)) ?? false;
	}

	/** @internal */
	cancel(): void {
		this.letGo();
		this.putBack();
	}

	/** @internal */
	end(drag: Drag, landed: boolean): void {
		const arrival = this.#arrival;
		const departure = this.#departure;
		if (arrival)
			this.afterwards(landed, () => {
				if (this.#arrival === arrival) this.close();
			});
		if (departure)
			this.afterwards(landed, () => {
				if (this.#departure === departure) this.reopen(drag, landed);
			});
		if (drag.source === this) this.#options.onEnd?.(landed);
	}

	/** A change the list has not taken on yet would be measured wrong. */
	private get canDrag(): boolean {
		if (this.#preview || this.#arrival || this.#departure) return false;
		return !this.#options.isLocked?.();
	}

	/** Whether the rows are shown in other places than their own. */
	private get isUnsettled(): boolean {
		return (
			this.#preview !== null ||
			!!this.#arrival?.hasRoom ||
			!!this.#departure?.isClosed
		);
	}

	private includes(key: Key): boolean {
		return untrack(this.#options.keys).includes(key);
	}

	private get isGrid(): boolean {
		return this.#options.layout === 'grid';
	}

	private scrollsOf(element: HTMLElement, { source }: Drag): EdgeScroll[] {
		if (!this.isGrid) {
			// Past a list there may be another one to drag its rows into.
			const vertical = new EdgeScroll(element, 'y');
			if (source.movement !== 'free') return [vertical];
			return [vertical, new EdgeScroll(element, 'x')];
		}
		return [
			new EdgeScroll(element, 'y', element),
			new EdgeScroll(element, 'x', element),
		];
	}

	private arm(event: PointerEvent): void {
		const row = RowElements.grabbedIn(this.#page!.element, event.target);
		if (!row || !this.canDrag) return;
		const grabbed = RowElements.keyOf(row, this.#options.keys());
		if (grabbed === undefined) return;
		const carried = this.#options.carried?.(grabbed) ?? [grabbed];
		if (!carried.includes(grabbed)) return;
		const box = this.#measures!.boxOf(row);
		this.#session.arm(event, origin =>
			this.#page ? this.dragOf(carried, grabbed, origin, box) : null,
		);
	}

	private dragOf(
		keys: readonly Key[],
		grabbed: Key,
		origin: Point,
		{ left, top, width, height }: Box,
	): Drag {
		return {
			source: this,
			keys,
			grabbed,
			offset: { x: origin.x - left, y: origin.y - top },
			width,
			height,
			totalHeight: this.#measures!.totalHeightOf(keys),
		};
	}

	/** Where on the page the top left corner of the grabbed row is carried. */
	private cornerOf({ offset }: Drag): Point {
		const { x, y } = this.#session.point;
		return { x: x - offset.x, y: y - offset.y };
	}

	private dropRule(drag: Drag): DropRule<Key> {
		const { canDropBetween } = this.#options;
		return (above, below) => canDropBetween?.(above, below, drag) ?? true;
	}

	private sortingFor(drag: Drag): Sorting<Key> {
		const grabbed = drag.grabbed as Key;
		const rule = this.dropRule(drag);
		if (!this.isGrid)
			return new ColumnSorting(
				this.#measures!.columns(),
				this.#lifted,
				grabbed,
				rule,
			);
		return new GridSorting(
			this.#measures!.homes(),
			this.#lifted,
			grabbed,
			rule,
			this.#options.makeRoom,
		);
	}

	private expect(drag: Drag, area: DropArea): IncomingRows<Key> {
		const page = this.#page!;
		return new IncomingRows({
			drag,
			list: page,
			columns: this.#measures!.columns(),
			canDropBetween: this.dropRule(drag),
			area,
			rows: this.makesRoom ? this.#rows : null,
			bounds: () => this.#scrolls[0]?.bounds ?? null,
		});
	}

	private sort(drag: Drag, sorting: Sorting<Key>, point: Point): void {
		const isReturning = this.#isOut;
		const { aimedAt, canLeave } = this.#session;
		this.#isOut = canLeave && (!!aimedAt || !this.#area!.covers(point));
		if (this.#isOut) {
			this.stepOut(sorting, (aimedAt ?? this).makesRoom);
			this.scrollAround(point, aimedAt !== null);
			return;
		}
		for (const scroll of this.#scrolls) scroll.aim(point);
		const { x, y } = this.#page!.origin;
		const isMoved = sorting.moveTo({
			x: point.x - x - drag.offset.x,
			y: point.y - y - drag.offset.y,
		});
		if (this.#session.isLoose) this.#rows?.hide(sorting.keys);
		else this.#rows?.hold(sorting.heldOffsets);
		if (!isMoved && !isReturning) return;
		this.#preview = sorting.order;
		this.#rows?.arrange(sorting.settledOffsets);
	}

	/** Puts the rows back in their own places, those of the lifted ones empty, or closed up. */
	private stepOut(sorting: Sorting<Key>, isClosed: boolean): void {
		this.#isClosed = isClosed;
		this.#preview = null;
		this.#rows?.hide(sorting.keys);
		if (isClosed)
			this.#rows?.arrange(sorting.closedOffsets, -sorting.closedHeight);
		else this.#rows?.arrange(new Map());
	}

	/** Past the list, what it is in goes on scrolling; over another one that is for that one to do. */
	private scrollAround(point: Point, isOverAnother: boolean): void {
		for (const scroll of this.#scrolls)
			if (isOverAnother || !scroll.carries(this.areaElement))
				scroll.stop();
			else scroll.aim(point);
	}

	private get isTakingIn(): boolean {
		return !!this.#incoming && !!this.#drag && this.accepts(this.#drag);
	}

	/** Where its rows, and those of another list, may be let go. */
	private get areaElement(): HTMLElement {
		return this.#options.dropArea?.() ?? this.#page!.element;
	}

	private accepts(drag: Drag): boolean {
		return this.#options.accepts?.(drag) ?? false;
	}

	/** Ends this list's part in the drag, with the order it came to still shown. */
	private letGo(): void {
		const drag = this.#drag;
		const sorting = this.#sorting;
		const isOut = this.#isOut;
		this.#drag = null;
		this.#scrolls = [];
		this.#lastOrigin = null;
		if (!this.#arrival) this.#incoming?.leave();
		this.#incoming = null;
		this.#area = null;
		this.#sorting = null;
		this.#isOut = false;
		this.#lifted.clear();
		if (!drag || !sorting || !this.#rows) return;
		if (isOut) {
			this.#departure = { isClosed: this.#isClosed };
			return;
		}
		this.#rows.release();
		this.#rows.arrange(sorting.settledOffsets);
		this.#rows.reveal(this.cornerOf(drag));
	}

	/** Once it is known that rows let go into another list have not landed, or are late to show. */
	private afterwards(landed: boolean, run: () => void): void {
		if (landed) setTimeout(run, UNSETTLED_MS);
		else run();
	}

	/** Closes the room made for rows that did not come. */
	private close(): void {
		this.#arrival = null;
		this.#rows?.arrange(new Map());
	}

	/** Shows rows that did not leave after all. */
	private reopen(drag: Drag, landed: boolean): void {
		this.#departure = null;
		this.#rows?.arrange(new Map());
		if (landed) this.#rows?.show();
		else this.#rows?.reveal(this.cornerOf(drag));
	}

	private async settle(order: readonly Key[], drag: Drag): Promise<boolean> {
		if (DragList.isSame(order, this.#options.keys())) {
			this.putBack();
			return false;
		}
		try {
			await this.#options.reorder!([...order], drag);
		} catch (error) {
			this.putBack();
			throw error;
		}
		setTimeout(() => {
			if (this.#preview === order) this.putBack();
		}, UNSETTLED_MS);
		return true;
	}

	/** Shows the list's own order again. */
	private putBack(): void {
		if (!this.#preview) return;
		this.#preview = null;
		this.#rows?.arrange(new Map());
	}

	/** After the list's rows changed on screen. */
	private follow(keys: readonly Key[]): void {
		const before = this.#keys;
		const isUnchanged = DragList.isSame(keys, before);
		this.#keys = keys;
		if (isUnchanged) this.#rows?.forget();
		else if (this.#drag) this.resume(this.#drag, keys);
		else if (this.#arrival) this.takeIn(this.#arrival, before, keys);
		else if (this.#departure) this.giveUp(keys);
		else if (this.#preview) this.takeOn(this.#preview, keys);
	}

	/** The rows let go here are shown by the list itself now. */
	private takeIn(
		{ corner, hasRoom }: Arrival,
		before: readonly Key[],
		keys: readonly Key[],
	): void {
		this.#arrival = null;
		this.#session.land();
		if (!hasRoom || !this.#rows) return;
		this.#rows.take(keys);
		this.#rows.arrange(new Map());
		const known = new Set(before);
		this.#rows.bringIn(
			keys.filter(key => !known.has(key)),
			corner,
		);
	}

	/** The rows let go into another list are gone from this one. */
	private giveUp(keys: readonly Key[]): void {
		this.#departure = null;
		if (!this.#rows) return;
		this.#rows.take(keys);
		this.#rows.show();
		this.#rows.arrange(new Map());
	}

	/** Goes on with a drag over the rows as they now are. */
	private resume(drag: Drag, keys: readonly Key[]): void {
		if (drag.source !== this) {
			const wasAimedAt = this.isAimedAt;
			this.#incoming = this.expect(drag, this.#area!);
			if (wasAimedAt) this.#incoming.aim(this.#session.point);
		}
		if (!this.#sorting) return;
		if (!keys.includes(drag.grabbed as Key)) {
			this.#rows?.take(keys);
			this.#session.cancel();
			return;
		}
		for (const key of this.#sorting.keys)
			if (!keys.includes(key)) this.#lifted.delete(key);
		this.#sorting = this.sortingFor(drag);
		this.sort(drag, this.#sorting, this.#session.point);
	}

	/** The list's own order replaces the dropped one; a virtual list may show others on the way there. */
	private takeOn(preview: readonly Key[], keys: readonly Key[]): void {
		if (this.#rows) this.#rows.take(keys);
		else if (!DragList.isSame(keys, preview)) return;
		this.putBack();
	}

	private static isSame<Key>(a: readonly Key[], b: readonly Key[]): boolean {
		return a.length === b.length && a.every((key, at) => key === b[at]);
	}
}

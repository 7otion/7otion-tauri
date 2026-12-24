import { untrack } from 'svelte';
import type { Attachment } from 'svelte/attachments';
import { SvelteSet } from 'svelte/reactivity';

import {
	DragSession,
	type Drag,
	type DragHost,
	type Point,
} from './drag-session.svelte';
import { EdgeScroll } from './edge-scroll';
import { LandingPlaces } from './landing-places';
import { LiftedBlock, type DropRule, type RowSpan } from './lifted-block';
import { RowElements } from './row-elements';

export type VirtualRows<Key> = {
	/** The height a row takes, any gap below it included. */
	heightOf: (key: Key) => number;
	/** The space above the first row. */
	paddingTop?: number;
};

export type DragListOptions<Key> = {
	/** The keys of the rows, in order. */
	keys: () => readonly Key[];
	/** Saves a new order, told which drag made it. Without it rows are not sorted here, only dragged out as a ghost. */
	reorder?: (keys: Key[], drag: Drag) => unknown;
	/** The keys that travel when `key` is grabbed, itself among them; none when it may not be dragged. */
	carried?: (key: Key) => readonly Key[];
	isLocked?: () => boolean;
	/** Whether the rows of a drag may be dropped between two rows of this list; null stands for its end. */
	canDropBetween?: (
		above: Key | null,
		below: Key | null,
		drag: Drag,
	) => boolean;
	/** Whether rows of another list may be dropped here. */
	accepts?: (drag: Drag) => boolean;
	/** Takes in rows of another list before the row at `index`. Returns whether any landed. */
	insert?: (drag: Drag, index: number) => Promise<boolean> | boolean;
	/** Runs once a drag of this list's rows is over; `landed` when a list took them in or was reordered. */
	onEnd?: (landed: boolean) => void;
	/** For a virtual list, which places its own rows by `order` and `topOf`. */
	virtual?: VirtualRows<Key>;
	/** Where rows of another list may be let go, when that is more than the list's element. */
	dropArea?: () => HTMLElement | null;
};

export type Ghost<Key> = {
	key: Key;
	count: number;
	left: number;
	top: number;
	width: number;
	height: number;
};

export type DropPlace = {
	index: number;
	count: number;
	left: number;
	top: number;
	width: number;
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

	#element: HTMLElement | null = null;
	/** Null for a virtual list, whose rows the app places. */
	#rows: RowElements<Key> | null = null;
	#scroll: EdgeScroll | null = null;
	#keys: readonly Key[] = [];
	#spans: readonly RowSpan<Key>[] = [];
	/** Where the rows of another list may land. */
	#places: LandingPlaces | null = null;
	#drag: Drag | null = null;

	#block = $state.raw<LiftedBlock<Key> | null>(null);
	#blockTop = $state(0);
	/** The order shown while a drag goes on, and after it until the list has taken it on. */
	#preview = $state.raw<readonly Key[] | null>(null);
	/** Whether the rows lifted out of a sorted list are over another one, which would take them in. */
	#isOut = $state(false);
	#place = $state.raw<DropPlace | null>(null);

	constructor(options: DragListOptions<Key>) {
		this.#options = options;
		$effect.pre(() => {
			options.keys();
			untrack(() => {
				if (this.#preview) this.#rows?.remember();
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

	/** The rows on their way out of the list, for `DragGhost`; none while they are sorted within it. */
	readonly ghost = $derived.by((): Ghost<Key> | null => {
		const drag = this.#session.active;
		if (drag?.source !== this) return null;
		if (this.#options.reorder && !this.#isOut) return null;
		const { point } = this.#session;
		return {
			key: drag.grabbed as Key,
			count: drag.keys.length,
			left: point.x - drag.offset.x,
			top: point.y - drag.offset.y,
			width: drag.width,
			height: drag.height,
		};
	});

	/** Where rows of another list would land, for `DropLine`. */
	get dropPlace(): DropPlace | null {
		return this.#place;
	}

	/** For the element whose children are the rows. */
	readonly attach: Attachment<HTMLElement> = element => {
		const listeners = new AbortController();
		this.#element = element;
		this.#rows = this.#options.virtual ? null : new RowElements(element);
		element.addEventListener('pointerdown', event => this.arm(event), {
			signal: listeners.signal,
		});
		const unregister = this.#session.register(this);
		return () => {
			listeners.abort();
			unregister();
			this.cancel();
			this.#element = null;
			this.#rows = null;
		};
	};

	isLifted(key: Key): boolean {
		return this.#lifted.has(key);
	}

	/** Where a lifted row of a virtual list is, from the list's top edge; null for every other row. */
	topOf(key: Key): number | null {
		const block = this.#block;
		if (!block?.has(key) || this.#isOut) return null;
		return this.#blockTop + block.offsetOf(key);
	}

	/** Starts a drag of `keys` from an element outside the list, such as a badge that counts the selection. */
	grab(event: PointerEvent, keys: readonly Key[]): void {
		const [grabbed] = keys;
		if (grabbed === undefined || !this.canDrag) return;
		this.#session.arm(event, origin => {
			const height = this.heightOf(grabbed);
			return this.dragOf(
				keys,
				grabbed,
				origin,
				origin.y - height / 2,
				height,
			);
		});
	}

	/** @internal */
	get isAimedAt(): boolean {
		return this.#place !== null;
	}

	/** @internal */
	begin(drag: Drag): void {
		const isSource = drag.source === this;
		if (!this.#element || (!isSource && !this.accepts(drag))) return;
		this.#drag = drag;
		this.#scroll = new EdgeScroll(this.#element);
		this.#spans = this.measure();
		if (!isSource) {
			this.#places = this.placesFor(drag);
			return;
		}
		for (const key of drag.keys) this.#lifted.add(key as Key);
		if (this.#options.reorder) this.#block = this.blockOf(drag);
	}

	/** @internal */
	track(point: Point): void {
		const drag = this.#drag;
		if (!drag) return;
		if (drag.source !== this) this.aim(drag, point);
		else if (this.#block) this.moveBlock(drag, this.#block, point);
	}

	/** @internal */
	tick(elapsedMs: number): void {
		if (this.#scroll?.tick(elapsedMs)) this.track(this.#session.point);
	}

	/** @internal */
	async drop(): Promise<boolean> {
		const drag = this.#drag;
		const place = this.#place;
		const preview = this.#block && this.#preview;
		this.letGo();
		if (!drag) return false;
		if (drag.source === this)
			return preview ? this.settle(preview, drag) : false;
		if (!place || !this.accepts(drag)) return false;
		return (await this.#options.insert?.(drag, place.index)) ?? false;
	}

	/** @internal */
	cancel(): void {
		this.letGo();
		this.putBack();
	}

	/** @internal */
	end(drag: Drag, landed: boolean): void {
		if (drag.source === this) this.#options.onEnd?.(landed);
	}

	/** A dropped order the list has not taken on yet would be measured wrong. */
	private get canDrag(): boolean {
		return !this.#preview && !this.#options.isLocked?.();
	}

	/** Where the rows begin on the page, which a list that scrolls itself carries along. */
	private get listTop(): number {
		const { top } = this.#element!.getBoundingClientRect();
		return top - this.#element!.scrollTop;
	}

	private arm(event: PointerEvent): void {
		const row = RowElements.grabbedIn(this.#element!, event.target);
		if (!row || !this.canDrag) return;
		const grabbed = RowElements.keyOf(row, this.#options.keys());
		if (grabbed === undefined) return;
		const carried = this.#options.carried?.(grabbed) ?? [grabbed];
		if (!carried.includes(grabbed)) return;
		const { top, height } = row.getBoundingClientRect();
		this.#session.arm(event, origin =>
			this.dragOf(carried, grabbed, origin, top, height),
		);
	}

	private dragOf(
		keys: readonly Key[],
		grabbed: Key,
		origin: Point,
		top: number,
		height: number,
	): Drag | null {
		if (!this.#element) return null;
		const { left, width } = this.#element.getBoundingClientRect();
		return {
			source: this,
			keys,
			grabbed,
			offset: { x: origin.x - left, y: origin.y - top },
			width,
			height,
		};
	}

	private heightOf(key: Key): number {
		const { virtual } = this.#options;
		if (virtual) return virtual.heightOf(key);
		return this.measure().find(span => span.key === key)?.extent ?? 0;
	}

	private measure(): RowSpan<Key>[] {
		const keys = untrack(this.#options.keys);
		if (this.#rows) return this.#rows.measure(keys);
		const { heightOf, paddingTop = 0 } = this.#options.virtual!;
		let top = paddingTop;
		return keys.map(key => {
			const span = { key, top, extent: heightOf(key) };
			top += span.extent;
			return span;
		});
	}

	private dropRule(drag: Drag): DropRule<Key> {
		const { canDropBetween } = this.#options;
		return (above, below) => canDropBetween?.(above, below, drag) ?? true;
	}

	private blockOf(drag: Drag): LiftedBlock<Key> {
		return new LiftedBlock(this.#spans, this.#lifted, this.dropRule(drag));
	}

	private placesFor(drag: Drag): LandingPlaces {
		const spans = this.#spans;
		const canDropBetween = this.dropRule(drag);
		return new LandingPlaces(
			spans.map(span => span.extent),
			spans[0]?.top ?? this.#options.virtual?.paddingTop ?? 0,
			index =>
				canDropBetween(
					spans[index - 1]?.key ?? null,
					spans[index]?.key ?? null,
				),
		);
	}

	private moveBlock(drag: Drag, block: LiftedBlock<Key>, point: Point): void {
		const isReturning = this.#isOut;
		this.#isOut = this.#session.isOverAnother;
		if (this.#isOut) {
			this.showUnsorted(block);
			return;
		}
		this.#scroll?.aim(point.y);
		const grabbedTop = point.y - this.listTop - drag.offset.y;
		const isMoved = block.moveTo(grabbedTop - block.offsetOf(drag.grabbed));
		this.#blockTop = block.top;
		if (this.#rows) this.#rows.hold(this.blockOffsets(block));
		if (!isMoved && !isReturning) return;
		this.#preview = block.order;
		if (this.#rows) this.#rows.arrange(this.settledOffsets(block));
	}

	/** Shows every row in its own place, while the lifted ones go on as a ghost. */
	private showUnsorted(block: LiftedBlock<Key>): void {
		this.#scroll?.stop();
		this.#preview = null;
		this.#rows?.hold(new Map(block.keys.map(key => [key, 0])));
		this.#rows?.arrange(new Map());
	}

	/** How far each lifted row is from its own place. */
	private blockOffsets(block: LiftedBlock<Key>): Map<Key, number> {
		return new Map(
			this.#spans
				.filter(span => block.has(span.key))
				.map(span => [
					span.key,
					block.top + block.offsetOf(span.key) - span.top,
				]),
		);
	}

	/** How far each row is from its own place in the order around the block. */
	private settledOffsets(block: LiftedBlock<Key>): Map<Key, number> {
		const tops = block.settledTops(this.#spans);
		return new Map(
			this.#spans.map(span => [span.key, tops.get(span.key)! - span.top]),
		);
	}

	private aim(drag: Drag, point: Point): void {
		const isInside = this.accepts(drag) && this.covers(point);
		if (!isInside) {
			this.#scroll?.stop();
			this.#place = null;
			return;
		}
		this.#scroll?.aim(point.y);
		this.#place = this.placeAt(drag, point.y - this.listTop);
	}

	private accepts(drag: Drag): boolean {
		return this.#options.accepts?.(drag) ?? false;
	}

	/** Whether the drop area is what is under the pointer, rather than something over it. */
	private covers(point: Point): boolean {
		const area = this.#options.dropArea?.() ?? this.#element!;
		const hit = document.elementFromPoint(point.x, point.y);
		return hit !== null && area.contains(hit);
	}

	private placeAt(drag: Drag, y: number): DropPlace | null {
		const place = this.#places?.nearest(y);
		if (!place) return null;
		const { left, width } = this.#element!.getBoundingClientRect();
		const bounds = this.#scroll?.bounds;
		const lineTop = this.listTop + place.top;
		return {
			index: place.index,
			count: drag.keys.length,
			left,
			top: bounds
				? Math.min(Math.max(lineTop, bounds.top), bounds.bottom)
				: lineTop,
			width,
		};
	}

	/** Ends this list's part in the drag, with the order it came to still shown. */
	private letGo(): void {
		const block = this.#block;
		const isOut = this.#isOut;
		this.#drag = null;
		this.#scroll = null;
		this.#places = null;
		this.#place = null;
		this.#block = null;
		this.#isOut = false;
		this.#lifted.clear();
		if (!block || !this.#rows) return;
		this.#rows.release();
		this.#rows.arrange(isOut ? new Map() : this.settledOffsets(block));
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
		const isUnchanged = DragList.isSame(keys, this.#keys);
		this.#keys = keys;
		if (isUnchanged) this.#rows?.forget();
		else if (this.#drag) this.resume(this.#drag, keys);
		else if (this.#preview) this.takeOn(this.#preview, keys);
	}

	/** Goes on with a drag over the rows as they now are. */
	private resume(drag: Drag, keys: readonly Key[]): void {
		this.#spans = this.measure();
		if (drag.source !== this) this.#places = this.placesFor(drag);
		if (!this.#block) return;
		if (!keys.includes(drag.grabbed as Key)) {
			this.#session.cancel();
			return;
		}
		for (const key of this.#block.keys)
			if (!keys.includes(key)) this.#lifted.delete(key);
		this.#block = this.blockOf(drag);
		this.moveBlock(drag, this.#block, this.#session.point);
	}

	/** The list's own order replaces the dropped one; a virtual list may show others on the way there. */
	private takeOn(preview: readonly Key[], keys: readonly Key[]): void {
		if (this.#rows) this.#rows.measure(keys);
		else if (!DragList.isSame(keys, preview)) return;
		this.putBack();
	}

	private static isSame<Key>(a: readonly Key[], b: readonly Key[]): boolean {
		return a.length === b.length && a.every((key, at) => key === b[at]);
	}
}

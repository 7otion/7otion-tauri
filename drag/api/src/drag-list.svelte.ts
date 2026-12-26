import { untrack } from 'svelte';
import type { Attachment } from 'svelte/attachments';
import { SvelteSet } from 'svelte/reactivity';

import { ColumnSorting } from './column-sorting.svelte';
import type { DragListOptions } from './drag-list-options';
import {
	DragSession,
	type Drag,
	type DragHost,
	type Point,
} from './drag-session.svelte';
import { EdgeScroll } from './edge-scroll';
import { GridSorting } from './grid-sorting';
import { LandingPlaces } from './landing-places';
import type { DropRule } from './lifted-block';
import { ListColumns } from './list-columns';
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

type Box = Pick<Ghost<unknown>, 'left' | 'top' | 'width' | 'height'>;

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
	/** The one for up and down first. */
	#scrolls: EdgeScroll[] = [];
	#keys: readonly Key[] = [];
	/** What the rows of another list are over, and where in it they may land. */
	#columns: ListColumns<Key> | null = null;
	#places: LandingPlaces | null = null;
	#drag: Drag | null = null;

	#sorting = $state.raw<Sorting<Key> | null>(null);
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
		if (this.#sorting && !this.#isOut) return null;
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
		const sorting = this.#sorting;
		if (this.#isOut || !(sorting instanceof ColumnSorting)) return null;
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
			if (!this.#element) return null;
			const box = this.boxAround(origin, grabbed);
			return this.dragOf(keys, grabbed, origin, box);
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
		this.#scrolls = this.scrollsOf(this.#element);
		if (!isSource) {
			this.openPlaces(drag);
			return;
		}
		for (const key of drag.keys) this.#lifted.add(key as Key);
		if (this.#options.reorder && this.includes(drag.grabbed as Key))
			this.#sorting = this.sortingFor(drag);
	}

	/** @internal */
	track(point: Point): void {
		const drag = this.#drag;
		if (!drag) return;
		if (drag.source !== this) this.aim(drag, point);
		else if (this.#sorting) this.sort(drag, this.#sorting, point);
	}

	/** @internal */
	tick(elapsedMs: number): void {
		let isScrolled = false;
		for (const scroll of this.#scrolls)
			if (scroll.tick(elapsedMs)) isScrolled = true;
		if (isScrolled) this.track(this.#session.point);
	}

	/** @internal */
	async drop(): Promise<boolean> {
		const drag = this.#drag;
		const place = this.#place;
		const preview = this.#sorting && this.#preview;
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

	private includes(key: Key): boolean {
		return untrack(this.#options.keys).includes(key);
	}

	private get isGrid(): boolean {
		return this.#options.layout === 'grid';
	}

	/** The list on the page, or its first column when it is broken into several. */
	private get firstPart(): DOMRect {
		const [first] = this.#element!.getClientRects();
		return first ?? this.#element!.getBoundingClientRect();
	}

	/** Where the rows begin on the page, which a list that scrolls itself carries along. */
	private get origin(): Point {
		const { scrollLeft, scrollTop } = this.#element!;
		const { left, top } = this.firstPart;
		return { x: left - scrollLeft, y: top - scrollTop };
	}

	private scrollsOf(element: HTMLElement): EdgeScroll[] {
		// Below a list there may be another one to drag its rows into.
		if (!this.isGrid) return [new EdgeScroll(element, 'y')];
		return [
			new EdgeScroll(element, 'y', element),
			new EdgeScroll(element, 'x', element),
		];
	}

	private arm(event: PointerEvent): void {
		const row = RowElements.grabbedIn(this.#element!, event.target);
		if (!row || !this.canDrag) return;
		const grabbed = RowElements.keyOf(row, this.#options.keys());
		if (grabbed === undefined) return;
		const carried = this.#options.carried?.(grabbed) ?? [grabbed];
		if (!carried.includes(grabbed)) return;
		const box = this.boxOf(row);
		this.#session.arm(event, origin =>
			this.#element ? this.dragOf(carried, grabbed, origin, box) : null,
		);
	}

	/** As wide as the list, or the column of it the row is in, unless it is a grid. */
	private boxOf(row: HTMLElement): Box {
		const { left, top, width, height } = row.getBoundingClientRect();
		if (this.isGrid) return { left, top, width, height };
		const middle = left + width / 2;
		const part =
			[...this.#element!.getClientRects()].find(
				rect => rect.left <= middle && middle <= rect.right,
			) ?? this.firstPart;
		return { left: part.left, top, width: part.width, height };
	}

	/** Of a row that is grabbed from outside the list. */
	private boxAround(origin: Point, key: Key): Box {
		if (this.isGrid) {
			const { width, height } = this.takeRows()!.sizeOf(key);
			const left = origin.x - width / 2;
			return { left, top: origin.y - height / 2, width, height };
		}
		const { left, width } = this.firstPart;
		const height = this.heightOf(key);
		return { left, top: origin.y - height / 2, width, height };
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
		};
	}

	private heightOf(key: Key): number {
		const { virtual } = this.#options;
		return virtual
			? virtual.heightOf(key)
			: this.takeRows()!.sizeOf(key).height;
	}

	/** The rows as they now are; null for a virtual list. */
	private takeRows(): RowElements<Key> | null {
		this.#rows?.take(untrack(this.#options.keys));
		return this.#rows;
	}

	private measure(): ListColumns<Key> {
		const rows = this.takeRows();
		if (rows) return new ListColumns(rows.columns());
		const { heightOf, paddingTop = 0 } = this.#options.virtual!;
		let top = paddingTop;
		const column = untrack(this.#options.keys).map(key => {
			const row = { key, left: 0, top, extent: heightOf(key) };
			top += row.extent;
			return row;
		});
		return new ListColumns(column.length ? [column] : [], paddingTop);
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
				this.measure(),
				this.#lifted,
				grabbed,
				rule,
			);
		return new GridSorting(
			this.takeRows()!.homes(),
			this.#lifted,
			grabbed,
			rule,
			this.#options.makeRoom,
		);
	}

	private openPlaces(drag: Drag): void {
		this.#columns = this.measure();
		const { strip, top } = this.#columns;
		const canDropBetween = this.dropRule(drag);
		this.#places = new LandingPlaces(
			strip.map(row => row.extent),
			top,
			index =>
				canDropBetween(
					strip[index - 1]?.key ?? null,
					strip[index]?.key ?? null,
				),
		);
	}

	private sort(drag: Drag, sorting: Sorting<Key>, point: Point): void {
		const isReturning = this.#isOut;
		this.#isOut = this.#session.isOverAnother;
		if (this.#isOut) {
			this.showUnsorted(sorting);
			return;
		}
		for (const scroll of this.#scrolls) scroll.aim(point);
		const { x, y } = this.origin;
		const isMoved = sorting.moveTo({
			x: point.x - x - drag.offset.x,
			y: point.y - y - drag.offset.y,
		});
		this.#rows?.hold(sorting.heldOffsets);
		if (!isMoved && !isReturning) return;
		this.#preview = sorting.order;
		this.#rows?.arrange(sorting.settledOffsets);
	}

	/** Shows every row in its own place, while the lifted ones go on as a ghost. */
	private showUnsorted(sorting: Sorting<Key>): void {
		for (const scroll of this.#scrolls) scroll.stop();
		this.#preview = null;
		this.#rows?.holdAtHome(sorting.heldOffsets.keys());
		this.#rows?.arrange(new Map());
	}

	private aim(drag: Drag, point: Point): void {
		const isInside = this.accepts(drag) && this.covers(point);
		if (!isInside) {
			for (const scroll of this.#scrolls) scroll.stop();
			this.#place = null;
			return;
		}
		for (const scroll of this.#scrolls) scroll.aim(point);
		this.#place = this.placeAt(drag, point);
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

	private placeAt(drag: Drag, { x, y }: Point): DropPlace | null {
		const { left, width } = this.firstPart;
		const column = this.#columns!.nearest(x - width / 2 - left);
		const top = column.toStrip(y - this.origin.y, 0);
		const place = this.#places!.nearest(top);
		if (!place) return null;
		const bounds = this.#scrolls[0]?.bounds;
		const lineTop = this.origin.y + column.toList(place.top);
		return {
			index: place.index,
			count: drag.keys.length,
			left: left + column.left,
			top: bounds
				? Math.min(Math.max(lineTop, bounds.top), bounds.bottom)
				: lineTop,
			width,
		};
	}

	/** Ends this list's part in the drag, with the order it came to still shown. */
	private letGo(): void {
		const sorting = this.#sorting;
		const isOut = this.#isOut;
		this.#drag = null;
		this.#scrolls = [];
		this.#columns = null;
		this.#places = null;
		this.#place = null;
		this.#sorting = null;
		this.#isOut = false;
		this.#lifted.clear();
		if (!sorting || !this.#rows) return;
		this.#rows.release();
		this.#rows.arrange(isOut ? new Map() : sorting.settledOffsets);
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
		if (drag.source !== this) this.openPlaces(drag);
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

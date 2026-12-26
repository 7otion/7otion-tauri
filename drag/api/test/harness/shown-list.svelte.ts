import { flushSync } from 'svelte';

import type { DragListOptions } from '../../src/drag-list-options';
import { DragList } from '../../src/drag-list.svelte';
import { FakeElement, ITEM_WIDTH_PX, page } from './page';

/** `Omit` alone would mix the options of a grid with those of a column. */
type WithoutKeys<Options> = Options extends unknown
	? Omit<Options, 'keys'>
	: never;

export type ShownOptions = WithoutKeys<DragListOptions<string>> & {
	/** Row heights by key; 20 for the others. */
	heights?: Record<string, number>;
	gap?: number;
	hasHandle?: boolean;
	/** The height of a scrolling element around the list. */
	viewport?: number;
	/** How many items of a grid, or rows of a list CSS breaks, stand one below another before the next column. */
	lines?: number;
	/** The width of an element around the list that scrolls sideways. */
	viewportWidth?: number;
};

const ROW_PX = 20;
export const LIST_TOP = 100;

const shown: ShownList[] = [];

/** A list on the page as a component shows it: its rows change between the effects `DragList` makes. */
export class ShownList {
	keys = $state.raw<readonly string[]>([]);
	readonly element = new FakeElement('ul');
	readonly scroller: FakeElement | null = null;
	list!: DragList<string>;
	readonly unmount: () => void;
	readonly #rows = new Map<string, FakeElement>();
	readonly #options: ShownOptions;

	constructor(keys: string, options: ShownOptions = {}) {
		this.keys = [...keys];
		this.#options = options;
		this.element.gap = options.gap ?? 0;
		this.element.lines = options.lines ?? null;
		const isBroken = options.lines && options.layout !== 'grid';
		const outer = isBroken ? this.columns(options.lines!) : this.element;
		if (options.viewport || options.viewportWidth) {
			this.scroller = new FakeElement('div').append(outer);
			// As in a browser, where one of the two makes both scroll.
			this.scroller.overflowX = 'auto';
			this.scroller.overflowY = 'auto';
			this.scroller.height = options.viewport ?? 0;
			this.scroller.width = options.viewportWidth ?? 0;
		}
		(this.scroller ?? outer).pageTop = LIST_TOP;
		this.unmount = $effect.root(() => {
			this.list = new DragList<string>({
				keys: () => this.keys,
				...options,
			});
			$effect.pre(() => this.render(this.keys));
			$effect(
				() =>
					this.list.attach(
						this.element as unknown as HTMLElement,
					) as () => void,
			);
		});
		flushSync();
		shown.push(this);
	}

	/** Ends every drag and takes every list of the last test off the page. */
	static clear(): void {
		window.dispatchEvent(new Event('blur'));
		for (const list of shown.splice(0)) list.unmount();
		page.release();
		page.click();
		page.under = null;
	}

	row(key: string): FakeElement {
		return this.#rows.get(key)!;
	}

	/** Where each row is seen, from the top of the list, in order. */
	get seen(): string {
		const top = this.element.getBoundingClientRect().top;
		return this.keys
			.map(
				key =>
					[
						key,
						this.row(key).getBoundingClientRect().top - top,
					] as const,
			)
			.sort(([, a], [, b]) => a - b)
			.map(([key, rowTop]) => `${key}${Math.round(rowTop)}`)
			.join(' ');
	}

	/** Where each item of a grid is seen, from the corner of the list, in the order of the list. */
	get corners(): string {
		const list = this.element.getBoundingClientRect();
		return this.keys
			.map(key => {
				const { left, top } = this.row(key).getBoundingClientRect();
				return `${key}${left - list.left},${top - list.top}`;
			})
			.join(' ');
	}

	/** Whether the library left nothing on the rows. */
	get isClean(): boolean {
		return this.element.children.every(
			row =>
				row.animations.size === 0 &&
				Object.values(row.style).every(value => value === ''),
		);
	}

	/** Presses `key`'s row, or its handle, and carries it `down` and `right`; the page is up to date after it, as between two events of a pointer. */
	drag(key: string, down: number, right = 0): void {
		const row = this.row(key);
		const { left, top, width, height } = row.getBoundingClientRect();
		page.press(this.element, row.children[0] ?? row);
		page.under ??= this.element;
		page.moveTo(top + height / 2 + down, left + width / 2 + right);
		flushSync();
	}

	/** An element around the list whose columns take `lines` rows each. */
	private columns(lines: number): FakeElement {
		const columns = new FakeElement('div').append(this.element);
		columns.columnWidth = `${ITEM_WIDTH_PX}px`;
		columns.height = lines * ROW_PX;
		columns.width = Math.ceil(this.keys.length / lines) * ITEM_WIDTH_PX;
		return columns;
	}

	private render(keys: readonly string[]): void {
		this.element.replaceChildren(
			...keys.map(key => this.#rows.get(key) ?? this.rowFor(key)),
		);
	}

	private rowFor(key: string): FakeElement {
		const row = new FakeElement('li');
		row.dataset.dragKey = key;
		row.height = this.#options.heights?.[key] ?? ROW_PX;
		if (this.#options.hasHandle) {
			const handle = new FakeElement('span');
			handle.attributes.add('data-drag-handle');
			handle.height = row.height;
			row.append(handle);
		}
		this.#rows.set(key, row);
		return row;
	}
}

/** Lets a drop, its save and the effects after it run. */
export async function settled(): Promise<void> {
	await new Promise(resolve => setTimeout(resolve, 0));
	flushSync();
	await new Promise(resolve => setTimeout(resolve, 0));
}

/** Long enough for a list to give up on a change that does not come. */
export async function givenUp(): Promise<void> {
	await new Promise(resolve => setTimeout(resolve, 410));
}

/** A save that lasts until the test ends it. */
export class Save {
	readonly calls: string[] = [];
	#finish: ((error?: Error) => void) | null = null;

	readonly run = (keys: string[]): Promise<void> => {
		this.calls.push(keys.join(''));
		return new Promise((resolve, reject) => {
			this.#finish = error => (error ? reject(error) : resolve());
		});
	};

	async finish(error?: Error): Promise<void> {
		this.#finish!(error);
		await settled();
	}
}

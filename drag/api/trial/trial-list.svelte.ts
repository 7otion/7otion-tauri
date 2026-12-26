import { flushSync, mount, unmount } from 'svelte';
import { DragList, type Drag, type DragListOptions } from '@7otion-tauri/drag';

import ShownListView from './shown-list.svelte';

export type Corner = { x: number; y: number };

export type Setup = {
	keys: string[];
	heightOf: (key: string) => number;
	/** Of the list. */
	style?: string;
	classOf?: (key: string) => string;
	/** The style of an element around the list. */
	around: string;
	/** The height of something above the list in it. */
	heading?: number;
	options: Omit<
		DragListOptions<string>,
		'keys' | 'reorder' | 'insert' | 'accepts'
	> & { accepts?: () => boolean };
};

/** What the library gives a row while it is dragged or makes room. */
const ROW_STYLES = [
	'flex-shrink',
	'opacity',
	'pointer-events',
	'position',
	'transition-property',
	'translate',
	'z-index',
];

/** A list on the page whose rows a trial drags. */
export class TrialList {
	readonly setup: Setup;
	readonly #around = document.createElement('div');
	readonly #view: object;
	keys = $state.raw<readonly string[]>([]);
	isShown = $state(true);
	element = $state.raw<HTMLElement | null>(null);
	list!: DragList<string>;
	/** Set by a trial: what is done with a new order, and with rows of another list. */
	reorder: (keys: string[]) => unknown = keys => (this.keys = keys);
	insert: (drag: Drag, index: number) => Promise<boolean> | boolean = () =>
		false;

	constructor(setup: Setup) {
		this.setup = setup;
		this.keys = setup.keys;
		this.#around.style.cssText = setup.around;
		if (setup.heading) {
			const heading = document.createElement('div');
			heading.className = 'heading';
			heading.style.height = `${setup.heading}px`;
			this.#around.append(heading);
		}
		document.body.append(this.#around);
		this.#view = mount(ShownListView, {
			target: this.#around,
			props: { shown: this },
		});
		flushSync();
	}

	/** Called by the component that shows the list. */
	connect(): DragList<string> {
		this.list = new DragList<string>({
			...this.setup.options,
			keys: () => this.keys,
			reorder: keys => this.reorder(keys),
			insert: (drag, index) => this.insert(drag, index),
		} as DragListOptions<string>);
		return this.list;
	}

	remove(): void {
		void unmount(this.#view);
		this.#around.remove();
	}

	row(key: string): HTMLElement {
		return this.rows.find(row => row.dataset.dragKey === key)!;
	}

	/** Where each row is seen. */
	get corners(): Map<string, Corner> {
		return new Map(
			this.rows.map(row => {
				const { left, top } = row.getBoundingClientRect();
				return [row.dataset.dragKey!, { x: left, y: top }];
			}),
		);
	}

	/** What a drag left on the list and its rows. */
	get leftovers(): string[] {
		const left = this.rows.flatMap(row =>
			ROW_STYLES.filter(name => row.style.getPropertyValue(name) !== ''),
		);
		if (this.element!.style.height) left.push('height');
		if (this.element!.getAnimations({ subtree: true }).length)
			left.push('a slide');
		return left;
	}

	private get rows(): HTMLElement[] {
		return [...(this.element?.children ?? [])] as HTMLElement[];
	}
}

/** How far the furthest of the rows in both is from where it was. */
export function furthest(
	before: ReadonlyMap<string, Corner>,
	after: ReadonlyMap<string, Corner>,
	keys: readonly string[],
): number {
	const distances = keys.map(key => {
		const [one, other] = [before.get(key), after.get(key)];
		return one && other ? Math.hypot(one.x - other.x, one.y - other.y) : 0;
	});
	return Math.max(0, ...distances);
}

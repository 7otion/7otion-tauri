import type {
	ComponentConstructorOptions,
	Snippet,
	SvelteComponent,
} from 'svelte';
import type { ClassValue } from 'svelte/elements';

import type { DragList } from './drag-list.svelte';

export type DragGhostProps<Key> = {
	list: DragList<Key>;
	/** The grabbed row, given its key and how many rows travel. */
	children: Snippet<[Key, number]>;
};

export type DropLineProps<Key> = {
	list: DragList<Key>;
	/** A label on the line, given the index the rows would land at and how many there are. */
	children?: Snippet<[number, number]>;
	/** The look of the line, in place of the plain one. */
	class?: ClassValue;
};

/**
 * The components' types, for an app's checker, which reads no component outside the app: each
 * is declared in the `.d.ts` beside it.
 */
export interface DragGhostComponent {
	new <Key>(
		options: ComponentConstructorOptions<DragGhostProps<Key>>,
	): SvelteComponent<DragGhostProps<Key>>;
}

export interface DropLineComponent {
	new <Key>(
		options: ComponentConstructorOptions<DropLineProps<Key>>,
	): SvelteComponent<DropLineProps<Key>>;
}

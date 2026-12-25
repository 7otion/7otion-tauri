import type {
	ComponentConstructorOptions,
	Snippet,
	SvelteComponent,
} from 'svelte';
import type { ClassValue } from 'svelte/elements';

export type LightboxItem = {
	key: string | number;
	/** The address of a picture. An item without one is drawn by `children`. */
	src?: string;
	/** The address of a small version, for the strip and while the picture loads. */
	thumb?: string | null;
	alt?: string;
	/** The picture's own size in pixels, to show it at its place before it has loaded. */
	width?: number | null;
	height?: number | null;
};

export type LightboxPart =
	| 'root'
	| 'bar'
	| 'count'
	| 'close'
	| 'stage'
	| 'picture'
	| 'content'
	| 'loading'
	| 'failed'
	| 'arrow'
	| 'strip'
	| 'thumb';

export type LightboxLabels = {
	viewer: string;
	close: string;
	previous: string;
	next: string;
	failed: string;
};

export type LightboxClasses = Partial<Record<LightboxPart, ClassValue>>;

export type LightboxProps<Item extends LightboxItem> = {
	items: readonly Item[];
	/** The key of the item to show. The viewer is closed with `null` or a key no item has. */
	shown: Item['key'] | null;
	/** Gets the key of the item the user goes to, or `null` when they close the viewer. */
	onshow: (key: Item['key'] | null) => void;
	/** Draws an item without `src`. */
	children?: Snippet<[Item]>;
	/** What stands in the bar at the top, beside the count and the close button. */
	bar?: Snippet<[Item]>;
	/** Draws an item without a picture in the strip. */
	thumbnail?: Snippet<[Item]>;
	hasStrip?: boolean;
	/** The width and height of a thumbnail, in pixels. */
	thumbSize?: number;
	/** Whether a picture smaller than the window is enlarged to fill it. */
	isEnlarged?: boolean;
	/** The largest a picture's pixel may get, in pixels of the page. */
	maxZoom?: number;
	labels?: Partial<LightboxLabels>;
	/** Classes for each part, on top of the viewer's own look and stronger than it. */
	classes?: LightboxClasses;
};

/**
 * The component's type, for an app's checker, which reads no component outside the app: it
 * is declared in the `.d.ts` beside it.
 */
export interface LightboxComponent {
	new <Item extends LightboxItem>(
		options: ComponentConstructorOptions<LightboxProps<Item>>,
	): SvelteComponent<LightboxProps<Item>>;
}

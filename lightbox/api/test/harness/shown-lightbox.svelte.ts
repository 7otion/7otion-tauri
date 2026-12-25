import { createRawSnippet, flushSync, mount, unmount } from 'svelte';

import {
	Lightbox,
	type LightboxItem,
	type LightboxPart,
	type LightboxProps,
} from '../../src/index';

type ShownOptions = Partial<Omit<LightboxProps<LightboxItem>, 'onshow'>>;

export const STAGE = { width: 1000, height: 600 };

const shown: ShownLightbox[] = [];

/** The page has no layout here: every element is as large as the stage. */
Object.defineProperties(HTMLElement.prototype, {
	clientWidth: { get: () => STAGE.width },
	clientHeight: { get: () => STAGE.height },
});
HTMLElement.prototype.getBoundingClientRect = () =>
	new DOMRect(0, 0, STAGE.width, STAGE.height);
HTMLElement.prototype.setPointerCapture = () => {};
/** The transitions end at once. */
HTMLElement.prototype.animate = () => {
	const animation = { cancel() {}, onfinish: null as (() => void) | null };
	queueMicrotask(() => animation.onfinish?.());
	return animation as unknown as Animation;
};

export function pictures(count: number): LightboxItem[] {
	return Array.from({ length: count }, (_, place) => ({
		key: place,
		src: `${place}.png`,
		alt: `Picture ${place}`,
		width: 2000,
		height: 1200,
	}));
}

/** A viewer on the page, in an app that shows what it asks for. */
export class ShownLightbox {
	readonly asked: LightboxProps<LightboxItem>['shown'][] = [];
	readonly #props: LightboxProps<LightboxItem>;
	readonly #component: object;

	constructor(options: ShownOptions = {}) {
		this.#props = $state({
			items: pictures(3),
			shown: 0,
			children: createRawSnippet(() => ({
				render: () => '<p>Own <input id="own" /></p>',
			})),
			...options,
			onshow: key => {
				this.asked.push(key);
				this.#props.shown = key;
			},
		});
		this.#component = mount(Lightbox<LightboxItem>, {
			target: document.body,
			props: this.#props,
		});
		flushSync();
		shown.push(this);
	}

	static async clear(): Promise<void> {
		await Promise.all(
			shown.splice(0).map(viewer => unmount(viewer.#component)),
		);
		document.body.replaceChildren();
	}

	/** Changes a prop from the app's side. */
	async set(props: ShownOptions): Promise<void> {
		Object.assign(this.#props, props);
		await this.settled();
	}

	parts(part: LightboxPart): HTMLElement[] {
		return [
			...document.querySelectorAll<HTMLElement>(
				`[data-lightbox='${part}']`,
			),
		];
	}

	/** The last one, as an item that is leaving comes before the new one. */
	part(part: LightboxPart): HTMLElement {
		return this.parts(part).at(-1)!;
	}

	get isOpen(): boolean {
		return this.parts('root').length > 0;
	}

	get scale(): number {
		return Number(
			/scale\((.+)\)/.exec(this.part('picture').style.transform)![1],
		);
	}

	/** Returns whether the page got to see the key. */
	async press(
		key: string,
		on: HTMLElement = this.part('root'),
		options: KeyboardEventInit = {},
	): Promise<boolean> {
		let isSeen = false;
		const see = () => (isSeen = true);
		window.addEventListener('keydown', see);
		on.dispatchEvent(
			new KeyboardEvent('keydown', {
				key,
				bubbles: true,
				cancelable: true,
				...options,
			}),
		);
		window.removeEventListener('keydown', see);
		await this.settled();
		return isSeen;
	}

	async click(element: HTMLElement): Promise<void> {
		await this.drag(element, 0);
		element.click();
		await this.settled();
	}

	/** Presses in the middle of the stage and lets go so far to the side. */
	async drag(element: HTMLElement, distance: number): Promise<void> {
		const send = (type: string, x: number) =>
			element.dispatchEvent(
				new PointerEvent(type, {
					clientX: STAGE.width / 2 + x,
					clientY: STAGE.height / 2,
					isPrimary: true,
					bubbles: true,
				}),
			);
		send('pointerdown', 0);
		if (distance) send('pointermove', distance);
		send('pointerup', distance);
		await this.settled();
	}

	async wheel(element: HTMLElement, deltaY: number): Promise<void> {
		element.dispatchEvent(
			new WheelEvent('wheel', {
				deltaY,
				clientX: STAGE.width / 2,
				clientY: STAGE.height / 2,
				bubbles: true,
				cancelable: true,
			}),
		);
		await this.settled();
	}

	private async settled(): Promise<void> {
		flushSync();
		await Bun.sleep(0);
		flushSync();
	}
}

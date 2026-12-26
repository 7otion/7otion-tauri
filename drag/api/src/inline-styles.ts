type StyleName =
	'alignContent' | 'flexShrink' | 'height' | 'opacity' | 'pointerEvents';

type Replaced = {
	name: StyleName;
	/** What the app has set itself. */
	own: string;
	/** What it was replaced by, as the browser writes it. */
	now: string;
};

/** Inline styles an element has for a while, in place of those the app has given it. */
export class InlineStyles {
	readonly #style: CSSStyleDeclaration;
	readonly #replaced: Replaced[] = [];

	constructor(
		element: HTMLElement,
		styles: Partial<Record<StyleName, string>>,
	) {
		this.#style = element.style;
		for (const [key, value] of Object.entries(styles)) {
			const name = key as StyleName;
			const own = this.#style[name];
			this.#style[name] = value;
			this.#replaced.push({ name, own, now: this.#style[name] });
		}
	}

	/** Leaves alone what the app has changed meanwhile. */
	remove(): void {
		for (const { name, own, now } of this.#replaced)
			if (this.#style[name] === now) this.#style[name] = own;
	}
}

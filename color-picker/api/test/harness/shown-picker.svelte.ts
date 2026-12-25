import { flushSync, mount, unmount } from 'svelte';

import {
	ColorPicker,
	type ColorPickerPart,
	type ColorPickerProps,
} from '../../src/index';

type ShownOptions = Partial<Omit<ColorPickerProps<string>, 'onpick'>> & {
	/** Whether the app leaves its color as it was. */
	isIgnoring?: boolean;
};

const shown: ShownPicker[] = [];

/** A picker on the page, in an app that keeps the color picked. */
export class ShownPicker {
	readonly picks: string[] = [];
	readonly #props: ColorPickerProps<string>;
	readonly #component: object;

	constructor({ isIgnoring = false, ...options }: ShownOptions = {}) {
		this.#props = $state({
			color: '#ff4d94',
			...options,
			onpick: color => {
				this.picks.push(color);
				if (!isIgnoring) this.#props.color = color;
			},
		});
		this.#component = mount(ColorPicker<string>, {
			target: document.body,
			props: this.#props,
		});
		flushSync();
		shown.push(this);
	}

	static clear(): void {
		for (const picker of shown.splice(0)) void unmount(picker.#component);
		document.body.replaceChildren();
	}

	/** Changes a prop from the app's side. */
	set(props: Partial<ColorPickerProps<string>>): void {
		Object.assign(this.#props, props);
		flushSync();
	}

	parts(part: ColorPickerPart): HTMLElement[] {
		return [
			...document.querySelectorAll<HTMLElement>(
				`[data-color-picker='${part}']`,
			),
		];
	}

	part(part: ColorPickerPart): HTMLElement {
		return this.parts(part)[0]!;
	}

	/** The names of the ready-made colors, and of the custom one, that are pressed. */
	get pressed(): string {
		return [...this.parts('preset'), this.part('custom')]
			.filter(button => button.getAttribute('aria-pressed') === 'true')
			.map(button => button.getAttribute('aria-label'))
			.join(' ');
	}

	get isOpen(): boolean {
		return this.parts('controls').length > 0;
	}

	get hexField(): HTMLInputElement {
		return this.part('input') as HTMLInputElement;
	}

	/** Hue, then lightness. */
	get sliders(): [HTMLInputElement, HTMLInputElement] {
		return this.parts('slider') as [HTMLInputElement, HTMLInputElement];
	}

	click(name: string): void {
		document
			.querySelector<HTMLElement>(`button[aria-label='${name}']`)!
			.click();
		flushSync();
	}

	slide(slider: HTMLInputElement, to: number): void {
		slider.value = String(to);
		this.send(slider, new Event('input', { bubbles: true }));
	}

	letGo(slider: HTMLInputElement): void {
		this.send(slider, new Event('change', { bubbles: true }));
	}

	type(text: string): void {
		this.hexField.value = text;
		this.send(this.hexField, new Event('input', { bubbles: true }));
		this.leaveHexField();
	}

	leaveHexField(): void {
		this.send(this.hexField, new Event('blur'));
	}

	pressEnter(): void {
		const options = { key: 'Enter', bubbles: true };
		this.send(this.hexField, new KeyboardEvent('keydown', options));
	}

	private send(element: HTMLElement, event: Event): void {
		element.dispatchEvent(event);
		flushSync();
	}
}

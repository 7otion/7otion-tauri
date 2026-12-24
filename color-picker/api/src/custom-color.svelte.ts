import { type Hex, type Hsl, hexToHsl, hslToHex, isHex } from './color';

type CustomColorOptions = {
	color: () => string;
	isPreset: (color: string) => boolean;
	minLightness: () => number;
	pick: (color: Hex) => void;
};

/** The hue and saturation stay known where the hex has lost them, as in black or at 360°. */
type Draft = { readonly hex: Hex; readonly hsl: Hsl };

const DEFAULT_COLOR: Hex = '#d98cff';
const DEFAULT_SATURATION = 0.7;
/** How far a color's lightness can be off from being written in 8 bits a channel. */
const ROUNDING = 1 / 255;

/** The color the user makes, changed live and picked when they let go. */
export class CustomColor {
	readonly #options: CustomColorOptions;
	/** The last one made here, kept while a preset is picked. */
	#last: Draft = draftOf(DEFAULT_COLOR);
	/** Whether the user is making one, which can come to be the same as a preset. */
	#isMaking = false;
	#draft: Draft = $derived.by(() => {
		const color = this.#options.color();
		if (!isHex(color) || color === this.#last.hex) return this.#last;
		return draftOf(color);
	});
	#isOpen: boolean = $derived.by(() => {
		const color = this.#options.color();
		if (!this.#options.isPreset(color)) return true;
		return this.#isMaking && color === this.#last.hex;
	});
	#wasLightened = $state(false);

	constructor(options: CustomColorOptions) {
		this.#options = options;
	}

	get hex(): Hex {
		return this.#draft.hex;
	}

	get hsl(): Hsl {
		return this.#draft.hsl;
	}

	get isOpen(): boolean {
		return this.#isOpen;
	}

	/** Whether the last color was too dark and is picked lighter. */
	get wasLightened(): boolean {
		return this.#wasLightened;
	}

	open(): void {
		this.#isOpen = true;
		this.commit();
	}

	close(): void {
		this.#last = this.#draft;
		this.#isMaking = false;
		this.#isOpen = false;
		this.#wasLightened = false;
	}

	setHue(hue: number): void {
		const { saturation, lightness } = this.hsl;
		this.change({
			hue,
			saturation: saturation || DEFAULT_SATURATION,
			lightness,
		});
	}

	setLightness(lightness: number): void {
		this.change({ ...this.hsl, lightness });
	}

	/** Picks the color typed, with or without its `#`. Returns whether it was one. */
	type(text: string): boolean {
		const digits = text.trim().toLowerCase().replace(/^#/, '');
		const hex = `#${digits}`;
		if (!isHex(hex)) return false;
		if (hex === this.hex) return true;
		this.#draft = draftOf(hex);
		this.commit();
		return true;
	}

	commit(): void {
		const minLightness = this.#options.minLightness();
		this.#wasLightened = this.hsl.lightness < minLightness - ROUNDING;
		if (this.#wasLightened) this.setLightness(minLightness);
		this.#last = this.#draft;
		this.#isMaking = true;
		if (this.hex !== this.#options.color()) this.#options.pick(this.hex);
	}

	private change(hsl: Hsl): void {
		this.#draft = { hex: hslToHex(hsl), hsl };
	}
}

function draftOf(hex: Hex): Draft {
	return { hex, hsl: hexToHsl(hex) };
}

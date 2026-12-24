import type { Component } from 'svelte';
import type { ClassValue } from 'svelte/elements';

import type { Hex } from './color';
import type { ColorPreset } from './presets';

export type ColorPickerPart =
	| 'root'
	| 'presets'
	| 'preset'
	| 'custom'
	| 'dot'
	| 'plus'
	| 'controls'
	| 'label'
	| 'input'
	| 'slider'
	| 'note';

export type ColorPickerLabels = {
	custom: string;
	hex: string;
	hue: string;
	lightness: string;
	lightened: string;
};

export type ColorPickerProps<Value extends string = Hex> = {
	/** The picked color: the `value` of a preset, or any `#rrggbb`. */
	color: Value | Hex;
	onpick: (color: Value | Hex) => void;
	presets?: readonly ColorPreset<Value>[];
	/** The width of a ready-made color's dot, in pixels. */
	size?: number;
	/** The most dots in one row, the custom one included. */
	columns?: number;
	/** The darkest a custom color may be, from 0 to 1. */
	minLightness?: number;
	labels?: Partial<ColorPickerLabels>;
	/** Classes for each part, on top of the picker's own look and stronger than it. */
	classes?: Partial<Record<ColorPickerPart, ClassValue>>;
};

/**
 * The component's type, for an app's checker, which reads no component outside the app: it
 * is declared in the `.d.ts` beside it.
 */
export interface ColorPickerComponent {
	<Value extends string = Hex>(
		...args: Parameters<Component<ColorPickerProps<Value>>>
	): ReturnType<Component<ColorPickerProps<Value>>>;
	/** What `svelte-check` reads instead: it loses the type parameter of a function. */
	new <Value extends string = Hex>(options: {
		target: Element;
		props?: ColorPickerProps<Value>;
	}): {
		$$prop_def: ColorPickerProps<Value>;
		$$events_def: object;
		$$slot_def: object;
		$on: (event: string, handler: (event: never) => void) => () => void;
	};
}

import type { Hex } from './color';

export type ColorPreset<Value extends string = Hex> = {
	/** What `onpick` gets: a color, or the app's own name for one. */
	value: Value;
	/** Its name, for screen readers. */
	label: string;
	/** The CSS color it is shown in; `value` itself when left out. */
	color?: string;
};

export const DEFAULT_PRESETS: readonly ColorPreset[] = [
	{ value: '#8b848a', label: 'Ash' },
	{ value: '#ff4d94', label: 'Pink' },
	{ value: '#ff6b78', label: 'Blood' },
	{ value: '#ff9f63', label: 'Ember' },
	{ value: '#f0c35e', label: 'Gold' },
	{ value: '#4fdcae', label: 'Emerald' },
	{ value: '#5fd6e0', label: 'Teal' },
	{ value: '#6cb8ff', label: 'Sapphire' },
	{ value: '#b79bff', label: 'Amethyst' },
];

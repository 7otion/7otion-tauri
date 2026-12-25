import { afterEach, describe, expect, test } from 'bun:test';

import { DEFAULT_PRESETS } from '../src/index';
import { ShownPicker } from './harness/shown-picker.svelte';

const NAMED = [
	{ value: 'ash', label: 'Ash', color: 'var(--ash)' },
	{ value: 'pink', label: 'Pink', color: 'var(--pink)' },
];

afterEach(() => ShownPicker.clear());

describe('ready-made colors', () => {
	test('the default ones, with the picked one pressed', () => {
		const picker = new ShownPicker();
		expect(picker.parts('preset')).toHaveLength(DEFAULT_PRESETS.length);
		expect(picker.pressed).toBe('Pink');
		expect(picker.isOpen).toBe(false);
	});

	test("the app's own, by its own names", () => {
		const picker = new ShownPicker({ presets: NAMED, color: 'ash' });
		expect(picker.pressed).toBe('Ash');
		expect(picker.part('dot').style.backgroundColor).toBe('var(--ash)');
		picker.click('Pink');
		expect(picker.picks).toEqual(['pink']);
		expect(picker.pressed).toBe('Pink');
	});

	test('one without a color is shown in its value', () => {
		const picker = new ShownPicker({
			presets: [{ value: '#123456', label: 'Navy' }],
		});
		expect(picker.part('dot').style.backgroundColor).toBe('#123456');
	});

	test('clicking the picked one picks nothing', () => {
		const picker = new ShownPicker();
		picker.click('Pink');
		expect(picker.picks).toEqual([]);
	});

	test('size and columns reach the styles', () => {
		const { style } = new ShownPicker({ size: 24, columns: 3 }).part(
			'root',
		);
		expect(style.getPropertyValue('--color-picker-size')).toBe('24px');
		expect(style.getPropertyValue('--color-picker-columns')).toBe('3');
	});
});

describe('a custom color', () => {
	test('opening it picks nothing, nor does leaving the hex as it is', () => {
		const picker = new ShownPicker({ presets: NAMED, color: 'ash' });
		picker.click('Custom');
		picker.leaveHexField();
		expect(picker.isOpen).toBe(true);
		expect(picker.hexField.value).toBe('#d98cff');
		expect(picker.picks).toEqual([]);
		expect(picker.pressed).toBe('Ash');
		picker.click('Ash');
		expect(picker.isOpen).toBe(false);
		expect(picker.picks).toEqual([]);
	});

	test('the one it starts from is picked with Enter, once', () => {
		const picker = new ShownPicker({ presets: NAMED, color: 'ash' });
		picker.click('Custom');
		picker.pressEnter();
		picker.pressEnter();
		expect(picker.picks).toEqual(['#d98cff']);
		expect(picker.pressed).toBe('Custom');
	});

	test('a slider picks from the one it starts from', () => {
		const picker = new ShownPicker({ presets: NAMED, color: 'ash' });
		picker.click('Custom');
		const [hue] = picker.sliders;
		picker.slide(hue, 120);
		expect(picker.pressed).toBe('Ash');
		picker.letGo(hue);
		expect(picker.picks).toHaveLength(1);
		expect(picker.pressed).toBe('Custom');
	});

	test('a ready-made one the app sets closes it before anything is picked', () => {
		const picker = new ShownPicker({ presets: NAMED, color: 'ash' });
		picker.click('Custom');
		picker.set({ color: 'pink' });
		expect(picker.isOpen).toBe(false);
	});

	test('it starts from the ready-made one picked, when that is a hex', () => {
		const picker = new ShownPicker();
		picker.click('Custom');
		expect(picker.picks).toEqual([]);
		expect(picker.isOpen).toBe(true);
		expect(picker.hexField.value).toBe('#ff4d94');
	});

	test('a color that is no preset opens it', () => {
		const picker = new ShownPicker({ color: '#c0ffee' });
		expect(picker.pressed).toBe('Custom');
		expect(picker.hexField.value).toBe('#c0ffee');
	});

	test('a preset that is the color it starts from does not open it', () => {
		const picker = new ShownPicker({
			presets: [{ value: '#d98cff', label: 'Violet' }],
			color: '#d98cff',
		});
		expect(picker.pressed).toBe('Violet');
	});

	test('sliding changes it live and picks it once let go', () => {
		const picker = new ShownPicker({ color: '#ff8080' });
		const [hue] = picker.sliders;
		picker.slide(hue, 120);
		expect(picker.hexField.value).toBe('#80ff80');
		expect(picker.picks).toEqual([]);
		picker.letGo(hue);
		expect(picker.picks).toEqual(['#80ff80']);
	});

	test('the hue stays at the end it was slid to', () => {
		const picker = new ShownPicker({ color: '#80ff80' });
		const [hue] = picker.sliders;
		picker.slide(hue, 360);
		picker.letGo(hue);
		expect(picker.picks).toEqual(['#ff8080']);
		expect(hue.value).toBe('360');
	});

	test('the hue is kept through black', () => {
		const picker = new ShownPicker({ color: '#80ff80', minLightness: 0 });
		const [hue, lightness] = picker.sliders;
		picker.slide(lightness, 0);
		picker.letGo(lightness);
		expect(picker.picks).toEqual(['#000000']);
		picker.slide(lightness, 75);
		expect(hue.value).toBe('120');
		expect(picker.hexField.value).toBe('#80ff80');
	});

	test('a grey takes color from the hue and none from the lightness', () => {
		const picker = new ShownPicker({ color: '#999999' });
		const [hue, lightness] = picker.sliders;
		picker.slide(lightness, 80);
		expect(picker.hexField.value).toBe('#cccccc');
		picker.slide(hue, 0);
		expect(picker.hexField.value).toBe('#f0a8a8');
	});

	test('passing through a preset leaves it open', () => {
		const picker = new ShownPicker({ color: '#c0ffee' });
		picker.type('#ff4d94');
		expect(picker.picks).toEqual(['#ff4d94']);
		expect(picker.pressed).toBe('Custom');
	});

	test('the last one is kept while a preset is picked', () => {
		const picker = new ShownPicker({ presets: NAMED, color: '#c0ffee' });
		picker.click('Ash');
		expect(picker.isOpen).toBe(false);
		picker.click('Custom');
		expect(picker.hexField.value).toBe('#c0ffee');
		picker.pressEnter();
		expect(picker.picks).toEqual(['ash', '#c0ffee']);
	});

	test('a color changed by the app is followed', () => {
		const picker = new ShownPicker({ color: '#c0ffee' });
		picker.set({ color: '#aabbcc' });
		expect(picker.hexField.value).toBe('#aabbcc');
		picker.set({ color: '#ff4d94' });
		expect(picker.pressed).toBe('Pink');
		expect(picker.isOpen).toBe(false);
	});

	test('an app that does not take the color is asked again', () => {
		const picker = new ShownPicker({ color: '#c0ffee', isIgnoring: true });
		picker.type('#aabbcc');
		picker.letGo(picker.sliders[0]);
		expect(picker.picks).toEqual(['#aabbcc', '#aabbcc']);
	});
});

describe('typing a hex', () => {
	test('with or without the #, in any case', () => {
		const picker = new ShownPicker({ color: '#c0ffee' });
		picker.type(' AABBCC ');
		expect(picker.picks).toEqual(['#aabbcc']);
		expect(picker.hexField.value).toBe('#aabbcc');
	});

	test('anything else is taken back', () => {
		const picker = new ShownPicker({ color: '#c0ffee' });
		picker.type('coffee');
		picker.type('nonsense');
		expect(picker.picks).toEqual([]);
		expect(picker.hexField.value).toBe('#c0ffee');
	});
});

describe('the darkest a custom color may be', () => {
	test('a darker one is lightened, and says so', () => {
		const picker = new ShownPicker({ color: '#c0ffee' });
		picker.type('#330000');
		expect(picker.picks).toEqual(['#ff1919']);
		expect(picker.parts('note')).toHaveLength(1);
		picker.type('#c0ffee');
		expect(picker.parts('note')).toHaveLength(0);
	});

	test('one slid to the very end is not too dark later', () => {
		for (let hue = 0; hue < 360; hue += 7) {
			const made = new ShownPicker({ color: '#c0ffee' });
			made.slide(made.sliders[0], hue);
			made.slide(made.sliders[1], 55);
			made.letGo(made.sliders[1]);
			const color = made.picks[0]!;
			ShownPicker.clear();

			const picker = new ShownPicker({ color });
			picker.letGo(picker.sliders[1]);
			expect(picker.parts('note')).toHaveLength(0);
			expect(picker.picks).toEqual([]);
			ShownPicker.clear();
		}
	});

	test('the app chooses it', () => {
		const picker = new ShownPicker({ color: '#c0ffee', minLightness: 0.1 });
		picker.type('#330000');
		expect(picker.picks).toEqual(['#330000']);
	});
});

test('the app gives its own texts, some or all', () => {
	const picker = new ShownPicker({
		color: '#c0ffee',
		labels: { hue: 'Farbton' },
	});
	expect(
		picker.parts('label').map(label => label.textContent.trim()),
	).toEqual(['Hex', 'Farbton', 'Lightness']);
});

test('every part takes classes', () => {
	const picker = new ShownPicker({
		color: '#c0ffee',
		classes: {
			root: 'a',
			presets: 'b',
			preset: 'c',
			custom: 'd',
			dot: 'e',
			controls: 'f',
			label: 'g',
			input: 'h',
			slider: ['i', { j: true, k: false }],
			note: 'l',
			plus: 'm',
		},
	});
	const classesOf = (part: Parameters<typeof picker.part>[0]) =>
		picker.part(part).getAttribute('class');
	expect(classesOf('root')).toContain('a');
	expect(classesOf('presets')).toContain('b');
	expect(classesOf('preset')).toContain('c');
	expect(classesOf('custom')).toContain('d');
	expect(classesOf('dot')).toContain('e');
	expect(classesOf('controls')).toContain('f');
	expect(classesOf('label')).toContain('g');
	expect(classesOf('input')).toContain('h');
	expect(classesOf('slider')).toContain('i j');
	picker.type('#330000');
	expect(classesOf('note')).toContain('l');
	picker.click('Pink');
	expect(classesOf('plus')).toContain('m');
});

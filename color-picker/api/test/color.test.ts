import { expect, test } from 'bun:test';

import { type Hex, hexToHsl, hslToHex, isHex } from '../src/color';

test('a hex is six lowercase digits after a #', () => {
	expect(isHex('#0a1b2c')).toBe(true);
	for (const text of ['#0A1B2C', '0a1b2c', '#abc', '#0a1b2g', 'pink', ''])
		expect(isHex(text)).toBe(false);
});

test('the corners of the color wheel', () => {
	const wheel: [number, Hex][] = [
		[0, '#ff0000'],
		[60, '#ffff00'],
		[120, '#00ff00'],
		[180, '#00ffff'],
		[240, '#0000ff'],
		[300, '#ff00ff'],
		[360, '#ff0000'],
	];
	for (const [hue, hex] of wheel) {
		expect(hslToHex({ hue, saturation: 1, lightness: 0.5 })).toBe(hex);
		expect(hexToHsl(hex)).toEqual({
			hue: hue % 360,
			saturation: 1,
			lightness: 0.5,
		});
	}
});

test('greys have no saturation', () => {
	expect(hexToHsl('#000000').lightness).toBe(0);
	expect(hexToHsl('#ffffff').lightness).toBe(1);
	expect(hexToHsl('#808080').saturation).toBe(0);
});

test('a hex comes back from its hue, saturation and lightness nearly as it was', () => {
	const channels = (hex: Hex) =>
		[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
	for (let color = 0; color <= 0xffffff; color += 4099) {
		const hex: Hex = `#${color.toString(16).padStart(6, '0')}`;
		const back = channels(hslToHex(hexToHsl(hex)));
		// The hue is a whole degree, up to 2 steps of a channel off.
		for (const [at, channel] of channels(hex).entries())
			expect(Math.abs(channel - back[at]!)).toBeLessThanOrEqual(3);
	}
});

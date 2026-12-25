import { describe, expect, test } from 'bun:test';

import { cornerOf, fitScale, keptOnStage, scaledAt } from '../src/view';

const STAGE = { width: 1000, height: 500 };

describe('fitting', () => {
	test('a large picture is made smaller, by the side that is in the way', () => {
		expect(fitScale({ width: 2000, height: 500 }, STAGE, false)).toBe(0.5);
		expect(fitScale({ width: 1000, height: 2000 }, STAGE, false)).toBe(
			0.25,
		);
	});

	test('a small one keeps its size, or is enlarged when asked', () => {
		const picture = { width: 100, height: 100 };
		expect(fitScale(picture, STAGE, false)).toBe(1);
		expect(fitScale(picture, STAGE, true)).toBe(5);
	});
});

test('zooming keeps the spot under the pointer', () => {
	const view = { scale: 0.5, x: 30, y: -10 };
	const point = { x: 200, y: 100 };
	const next = scaledAt(view, 2, point);
	const spot = (from: typeof view) => [
		(point.x - from.x) / from.scale,
		(point.y - from.y) / from.scale,
	];
	expect(spot(next)).toEqual(spot(view));
});

describe('keeping it on the stage', () => {
	const picture = { width: 1000, height: 250 };

	test('it goes no further than its own edge', () => {
		const view = { scale: 2, x: 9000, y: -9000 };
		expect(keptOnStage(view, picture, STAGE)).toEqual({
			scale: 2,
			x: 500,
			y: -0,
		});
	});

	test('a side that fits stays in the middle', () => {
		const view = { scale: 1.5, x: 100, y: 60 };
		expect(keptOnStage(view, picture, STAGE)).toEqual({
			scale: 1.5,
			x: 100,
			y: 0,
		});
	});
});

test('its corner is on a whole pixel', () => {
	const view = { scale: 1, x: 0.4, y: 0 };
	const picture = { width: 301, height: 101 };
	expect(cornerOf(view, picture, STAGE)).toEqual({ x: 350, y: 200 });
});

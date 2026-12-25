import type { LightboxItem } from '@7otion-tauri/lightbox';

export type DemoItem = LightboxItem & {
	name: string;
	kind?: 'clock' | 'text';
};

type Scene = {
	name: string;
	width: number;
	height: number;
	/** From the top of the sky to the nearest hill. */
	colors: [string, string, string, string];
};

const SCENES: Scene[] = [
	{
		name: 'Harbor at dusk',
		width: 3000,
		height: 2000,
		colors: ['#2b2350', '#e8785a', '#573a6b', '#1d1833'],
	},
	{
		name: 'Pine ridge',
		width: 2400,
		height: 1600,
		colors: ['#9fc6d6', '#eef3e8', '#5d8a80', '#173a36'],
	},
	{
		name: 'Tall canyon',
		width: 1200,
		height: 2600,
		colors: ['#f0b46a', '#fbe3bf', '#c0573a', '#4b1d1c'],
	},
	{
		name: 'Long coast',
		width: 5200,
		height: 1100,
		colors: ['#5aa9d6', '#dff1f4', '#3b7f8c', '#12363f'],
	},
	{
		name: 'Night valley',
		width: 2000,
		height: 2000,
		colors: ['#0a1030', '#33407a', '#1c2550', '#070a1c'],
	},
	{
		name: 'Small postcard',
		width: 420,
		height: 280,
		colors: ['#f6c1c7', '#fff0dc', '#d9828b', '#6d3049'],
	},
];

const SPRITE = [
	'......kkkk......',
	'......kcck......',
	'.....kkkkkk.....',
	'......kwwk......',
	'......kwwk......',
	'.....kkwwkk.....',
	'....kw....wk....',
	'...kw......wk...',
	'..kw........wk..',
	'..kggggggggggk..',
	'.kgggwgggggggdk.',
	'.kggwggggwgggdk.',
	'.kgggggggggggdk.',
	'..kggggggggddk..',
	'...kkddddddkk...',
	'.....kkkkkk.....',
];
const SPRITE_COLORS: Record<string, string> = {
	k: '#2a2238',
	c: '#a9744f',
	w: '#dceef2',
	g: '#4fbf8b',
	d: '#2f8f6d',
};

export async function paintScenes(): Promise<DemoItem[]> {
	return Promise.all(
		SCENES.map(async (scene, place) => {
			const canvas = paint(scene, place + 1);
			const small = resized(canvas, 200);
			return {
				key: scene.name,
				name: scene.name,
				alt: scene.name,
				src: await addressOf(canvas),
				thumb: await addressOf(small),
				width: scene.width,
				height: scene.height,
			};
		}),
	);
}

export async function paintSprite(): Promise<DemoItem> {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = SPRITE.length;
	const context = canvas.getContext('2d')!;
	for (const [y, row] of SPRITE.entries())
		for (const [x, letter] of [...row].entries()) {
			const color = SPRITE_COLORS[letter];
			if (!color) continue;
			context.fillStyle = color;
			context.fillRect(x, y, 1, 1);
		}
	return {
		key: 'sprite',
		name: 'Sprite, 16 × 16',
		alt: 'Sprite',
		src: await addressOf(canvas),
	};
}

/** Small ones, made as they are asked for by the browser. */
export function paintMany(count: number): DemoItem[] {
	return Array.from({ length: count }, (_, place) => {
		const hue = (place * 47) % 360;
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800"><rect width="1200" height="800" fill="hsl(${hue} 45% 32%)"/><circle cx="${200 + ((place * 131) % 800)}" cy="300" r="170" fill="hsl(${(hue + 40) % 360} 70% 62%)"/><text x="600" y="520" fill="white" font-family="Segoe UI" font-size="260" font-weight="700" text-anchor="middle">${place + 1}</text></svg>`;
		return {
			key: place,
			name: `Picture ${place + 1}`,
			alt: `Picture ${place + 1}`,
			src: `data:image/svg+xml,${encodeURIComponent(svg)}`,
			width: 1200,
			height: 800,
		};
	});
}

function paint(
	{ width, height, colors }: Scene,
	seed: number,
): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d')!;
	const random = randomFrom(seed);
	const [top, horizon, far, near] = colors;
	const sky = context.createLinearGradient(0, 0, 0, height * 0.7);
	sky.addColorStop(0, top);
	sky.addColorStop(1, horizon);
	context.fillStyle = sky;
	context.fillRect(0, 0, width, height);
	context.fillStyle = 'rgb(255 250 235 / 0.9)';
	context.beginPath();
	const radius = Math.min(width, height) * 0.07;
	context.arc(width * 0.68, height * 0.3, radius, 0, Math.PI * 2);
	context.fill();
	for (let layer = 0; layer < 5; layer++) {
		context.fillStyle = `color-mix(in oklab, ${far}, ${near} ${layer * 25}%)`;
		paintHill(context, height * (0.5 + layer * 0.1), random);
	}
	return canvas;
}

function paintHill(
	context: CanvasRenderingContext2D,
	base: number,
	random: () => number,
): void {
	const { width, height } = context.canvas;
	const waves = Array.from({ length: 4 }, (_, place) => ({
		length: (900 / (place + 1)) * (0.7 + random()),
		size: 70 / (place + 1),
		start: random() * 10,
	}));
	const heightAt = (x: number) =>
		waves.reduce(
			(sum, { length, size, start }) =>
				sum + Math.sin(x / length + start) * size,
			base,
		);
	context.beginPath();
	context.moveTo(0, height);
	for (let x = 0; x <= width; x += 4) context.lineTo(x, heightAt(x));
	context.lineTo(width, height);
	context.fill();
	for (let x = 0; x < width; x += 8 + random() * 40) {
		const tall = 12 + random() * 34;
		context.beginPath();
		context.moveTo(x - tall * 0.24, heightAt(x) + 3);
		context.lineTo(x, heightAt(x) - tall);
		context.lineTo(x + tall * 0.24, heightAt(x) + 3);
		context.fill();
	}
}

function resized(source: HTMLCanvasElement, width: number): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = Math.round((source.height / source.width) * width);
	canvas
		.getContext('2d')!
		.drawImage(source, 0, 0, canvas.width, canvas.height);
	return canvas;
}

function addressOf(canvas: HTMLCanvasElement): Promise<string> {
	return new Promise(resolve => {
		canvas.toBlob(blob => resolve(URL.createObjectURL(blob!)));
	});
}

function randomFrom(seed: number): () => number {
	let state = seed * 7919;
	return () => {
		state = (state * 16807) % 2147483647;
		return state / 2147483647;
	};
}

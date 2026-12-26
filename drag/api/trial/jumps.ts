import { flushSync } from 'svelte';

import { LAYOUTS, PLAIN_LAYOUTS, type LayoutKind } from './layouts';
import { finishSlides, Pointer } from './pointer';
import { Random } from './random';
import type { Outcome } from './trial';
import {
	furthest,
	TrialList,
	type Corner,
	type Setup,
} from './trial-list.svelte';

const TRIES = 100;
/** Rows in one column are measured in whole pixels, so many of them may be off by one or two. */
const TOLERANCE_PX = 2.1;
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const ACCEPTS = { accepts: () => true, landing: 'gap' } as const;

const pointer = new Pointer();
const rules = document.createElement('style');
document.head.append(rules);

/** Is what the page shows after a drop what was seen just before it? For a list sorted in every layout. */
export async function sorting(): Promise<Outcome[]> {
	const outcomes: Outcome[] = [];
	for (const [what, kind] of Object.entries(LAYOUTS))
		outcomes.push(await tryOut(what, random => sortOnce(kind, random)));
	return outcomes;
}

/** The same for a row carried into another list that makes room, beside its own or broken over columns. */
export async function betweenLists(): Promise<Outcome[]> {
	const outcomes: Outcome[] = [];
	for (const [what, kind] of Object.entries(PLAIN_LAYOUTS))
		outcomes.push(
			await tryOut(`into another list: ${what}`, random =>
				carryOnce(kind, kind, random),
			),
		);
	const [source, target] = [
		LAYOUTS['a flex list with a gap']!,
		LAYOUTS['over columns']!,
	];
	const intoColumns = (random: Random) => carryOnce(source, target, random);
	return [
		...outcomes,
		await tryOut('into another list: over columns', intoColumns),
	];
}

/** `once` returns how far a row jumped, or null when nothing was dropped. */
async function tryOut(
	what: string,
	once: (random: Random) => Promise<number | null>,
): Promise<Outcome> {
	const outcome: Outcome = { what, tries: 0, failures: [] };
	for (let seed = 1; seed <= TRIES; seed++) {
		const jump = await once(new Random(seed));
		if (jump === null) continue;
		outcome.tries++;
		if (jump > TOLERANCE_PX)
			outcome.failures.push(`${seed}: jumps by ${Math.round(jump)} px`);
	}
	return outcome;
}

async function sortOnce(
	kind: LayoutKind,
	random: Random,
): Promise<number | null> {
	const setup = setupFor(kind, random, '40px', random.between(4, 20));
	const carried = carriedOf(setup, random);
	const shown = new TrialList({
		...setup,
		options: kind.isGrid
			? {
					layout: 'grid',
					makeRoom: random.pick(['on-the-way', 'in-order']),
					carried: () => carried,
				}
			: {
					movement: random.pick(['vertical', 'free']),
					carried: () => carried,
				},
	});
	// The save lasts until the slides are over, so that only what it changes is seen.
	let arrive: (() => void) | null = null;
	shown.reorder = order =>
		new Promise<void>(resolve => {
			arrive = () => {
				shown.keys = order;
				flushSync();
				resolve();
			};
		});
	pointer.lift(shown.row(carried[0]!));
	for (let moves = 0; moves < 3; moves++)
		pointer.moveTo(pointIn(shown.element!, random));
	const held = await cornersOf(shown);
	pointer.letGo();
	const dropped = await cornersOf(shown);
	(arrive as (() => void) | null)?.();
	const after = await cornersOf(shown);
	shown.remove();
	if (!arrive) return null;
	const others = setup.keys.filter(key => !carried.includes(key));
	return Math.max(
		furthest(held, after, others),
		furthest(dropped, after, setup.keys),
	);
}

async function carryOnce(
	fromKind: LayoutKind,
	toKind: LayoutKind,
	random: Random,
): Promise<number | null> {
	const fromSetup = setupFor(fromKind, random, '40px', random.between(1, 6));
	const toSetup = setupFor(toKind, random, '320px', random.between(2, 12));
	const carried = carriedOf(fromSetup, random);
	const options = {
		...ACCEPTS,
		movement: 'free' as const,
		carried: () => carried,
	};
	const from = new TrialList({ ...fromSetup, options });
	const to = new TrialList({
		...toSetup,
		keys: toSetup.keys.map(key => key.toUpperCase()),
		options,
	});
	to.insert = ({ keys }, index) => {
		from.keys = from.keys.filter(key => !keys.includes(key));
		to.keys = [
			...to.keys.slice(0, index),
			...keys,
			...to.keys.slice(index),
		];
		return true;
	};
	pointer.lift(from.row(carried[0]!));
	pointer.moveTo(pointIn(to.element!, random));
	const held = [await cornersOf(from), await cornersOf(to)];
	const isOver = to.list.isAimedAt;
	pointer.letGo();
	const after = [await cornersOf(from), await cornersOf(to)];
	const others = [...from.keys, ...to.keys].filter(
		key => !carried.includes(key),
	);
	from.remove();
	to.remove();
	if (!isOver) return null;
	return Math.max(
		...held.map((corners, at) => furthest(corners, after[at]!, others)),
	);
}

function setupFor(
	kind: LayoutKind,
	random: Random,
	left: string,
	count: number,
): Omit<Setup, 'options'> {
	const { css, list, around, heading } = kind.make(random);
	rules.textContent = css;
	return {
		keys: [...LETTERS].slice(0, count),
		heightOf: key => (kind.isGrid ? 50 : heightOf(key, kind)),
		classOf: key => (LETTERS.indexOf(key) % 4 === 3 ? 'special' : ''),
		style: list,
		around: `position: absolute; top: 40px; left: ${left}; ${around}`,
		heading,
	};
}

/** From 20 to 70 px, the same for a row in whichever list it is. */
function heightOf(key: string, { hasFractions }: LayoutKind): number {
	const random = new Random(key.charCodeAt(0));
	const height = random.between(20, 70);
	return hasFractions ? height + random.next() : height;
}

/** The grabbed row first. */
function carriedOf(
	{ keys }: Omit<Setup, 'options'>,
	random: Random,
): [string, ...string[]] {
	const grabbed = random.pick(keys);
	const more = random.happens(0.4) ? [random.pick(keys)] : [];
	return [grabbed, ...more.filter(key => key !== grabbed)];
}

function pointIn(list: HTMLElement, random: Random): Corner {
	const part = random.pick([...list.getClientRects()]);
	return {
		x: part.left + random.next() * part.width,
		y: part.top + random.next() * part.height,
	};
}

/** Once everything has slid to its place. */
async function cornersOf(shown: TrialList): Promise<Map<string, Corner>> {
	await new Promise(resolve => setTimeout(resolve, 0));
	flushSync();
	finishSlides();
	return shown.corners;
}

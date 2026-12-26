import { flushSync } from 'svelte';

import { finishSlides, Pointer } from './pointer';
import { Random } from './random';
import type { Outcome } from './trial';
import { TrialList, type Corner } from './trial-list.svelte';

const RUNS = 200;
/** What the library waits for goes by this much faster, or a run would take seconds. */
const HASTE = 20;

const realSetTimeout = window.setTimeout;

/**
 * Presses, moves, drops, slow and failing saves, rows and lists that come and go, all at
 * random. Afterwards nothing may be left on the page, and no row lost.
 */
export async function anything(): Promise<Outcome[]> {
	Object.assign(window, {
		setTimeout: (run: () => void, ms = 0) =>
			realSetTimeout(run, ms / HASTE),
	});
	const failures: string[] = [];
	for (let seed = 1; seed <= RUNS; seed++) {
		const run = new Run(new Random(seed));
		const faults = await run.play();
		if (faults.size) failures.push(`${seed}: ${[...faults].join(', ')}`);
	}
	Object.assign(window, { setTimeout: realSetTimeout });
	return [{ what: 'anything at any time', tries: RUNS, failures }];
}

class Run {
	readonly #random: Random;
	readonly #pointer = new Pointer();
	readonly #lists: TrialList[];
	/** The rows that have not been deleted. */
	readonly #alive = new Set<string>();
	readonly #faults = new Set<string>();
	#isHeld = false;
	#saves = 0;
	#lastKey = 0;

	constructor(random: Random) {
		this.#random = random;
		const movement = random.pick(['vertical', 'free'] as const);
		const landing = random.pick(['line', 'gap'] as const);
		const canCross = random.happens(0.7);
		this.#lists = [0, 1, 2].map(at => {
			const place = { across: 40 + at * 250, down: 40 };
			if (movement === 'vertical')
				Object.assign(place, { across: 40, down: 30 + at * 250 });
			const hasColumns = at === 1 && random.happens(0.3);
			const shape = hasColumns
				? 'width: 460px; height: 90px; columns: 100px; column-fill: auto'
				: 'width: 200px; min-height: 60px';
			return this.listAt(
				`position: absolute; left: ${place.across}px; top: ${place.down}px; ${shape}`,
				{ movement, landing, accepts: () => canCross },
			);
		});
	}

	/** Returns what was wrong in the end. */
	async play(): Promise<ReadonlySet<string>> {
		const steps = this.#random.between(6, 22);
		for (let step = 0; step < steps; step++) {
			await pause(0);
			await this.step();
		}
		if (this.#isHeld) this.letGo();
		await this.comeToRest();
		this.lookOver();
		for (const list of this.#lists) list.remove();
		return this.#faults;
	}

	private listAt(
		around: string,
		options: TrialList['setup']['options'],
	): TrialList {
		const count = this.#random.between(0, 5);
		const list = new TrialList({
			keys: Array.from({ length: count }, () => this.newKey()),
			heightOf: key => 20 + ((Number(key) * 7) % 30),
			around,
			options: {
				...options,
				carried: (key: string) =>
					this.#random.happens(0.3)
						? list.keys.filter(
								each => each === key || Number(each) % 2,
							)
						: [key],
			} as TrialList['setup']['options'],
		});
		list.reorder = order => this.save(() => this.reorder(list, order));
		list.insert = ({ keys }, index) =>
			this.save(() => this.insert(list, keys, index));
		return list;
	}

	private newKey(): string {
		const key = String(++this.#lastKey);
		this.#alive.add(key);
		return key;
	}

	private async step(): Promise<void> {
		const random = this.#random;
		const roll = random.next();
		if (roll < 0.5) this.useMouse();
		else if (roll < 0.65) this.endPress();
		else if (roll < 0.78) this.changeRows(random.pick(this.#lists));
		else if (roll < 0.82) {
			const list = random.pick(this.#lists);
			list.isShown = !list.isShown;
			flushSync();
		} else if (roll < 0.92) await pause(random.pick([2, 12, 30]));
		else finishSlides();
	}

	private useMouse(): void {
		if (this.#isHeld) {
			this.#pointer.moveTo(this.somewhere());
			return;
		}
		const list = this.#random.pick(this.#lists);
		if (!list.isShown || !list.keys.length) return;
		this.#isHeld = true;
		this.#pointer.lift(list.row(this.#random.pick(list.keys)));
	}

	private endPress(): void {
		if (!this.#isHeld) return;
		if (this.#random.happens(0.8)) this.letGo();
		else {
			this.#isHeld = false;
			this.#pointer.escape();
		}
	}

	private letGo(): void {
		this.#isHeld = false;
		this.#pointer.letGo();
	}

	private somewhere(): Corner {
		const random = this.#random;
		const box = random.pick(this.#lists).element?.getBoundingClientRect();
		if (!box || random.happens(0.15))
			return { x: random.between(0, 1100), y: random.between(0, 780) };
		return {
			x: box.left + random.between(5, 195),
			y: box.top + random.between(-5, Math.max(20, box.height + 10)),
		};
	}

	private changeRows(list: TrialList): void {
		const random = this.#random;
		const keys = [...list.keys];
		const at = random.between(0, Math.max(0, keys.length - 1));
		if (random.happens(0.4)) keys.splice(at, 0, this.newKey());
		else if (random.happens(0.5))
			for (const gone of keys.splice(at, 1)) this.#alive.delete(gone);
		else keys.push(...keys.splice(at, 1));
		list.keys = keys;
		flushSync();
	}

	/** Some saves are done at once, some take a while, and some fail. */
	private save(run: () => boolean): Promise<boolean> | boolean {
		if (this.#isHeld) this.#faults.add('saves while a row is held');
		const ms = this.#random.pick([0, 10, 40, 80]);
		const isRefused = this.#random.happens(0.2);
		if (!ms) return !isRefused && run();
		this.#saves++;
		return pause(ms).then(() => {
			this.#saves--;
			return !isRefused && run();
		});
	}

	private reorder(list: TrialList, order: readonly string[]): boolean {
		const known = new Set(list.keys);
		const added = list.keys.filter(key => !order.includes(key));
		list.keys = [...order.filter(key => known.has(key)), ...added];
		return true;
	}

	private insert(
		into: TrialList,
		keys: readonly string[],
		index: number,
	): boolean {
		for (const list of this.#lists)
			list.keys = list.keys.filter(key => !keys.includes(key));
		const rows = [...into.keys];
		rows.splice(index, 0, ...keys.filter(key => this.#alive.has(key)));
		into.keys = rows;
		return true;
	}

	/** Until nothing is saved, waited for or sliding any more. */
	private async comeToRest(): Promise<void> {
		for (const list of this.#lists) list.isShown = true;
		flushSync();
		while (this.#saves > 0) await pause(10);
		await pause(50);
		for (let frames = 0; frames < 3; frames++) {
			finishSlides();
			await new Promise(resolve => requestAnimationFrame(resolve));
		}
	}

	private lookOver(): void {
		for (const { list, keys, leftovers } of this.#lists) {
			for (const left of leftovers) this.#faults.add(`left ${left}`);
			if (list.isDragging) this.#faults.add('still drags');
			if (list.ghost) this.#faults.add('left a ghost');
			if (list.dropPlace) this.#faults.add('left a line');
			if (list.order.join() !== keys.join())
				this.#faults.add('shows another order than it has');
			if (keys.some(key => !this.#alive.has(key)))
				this.#faults.add('brought a deleted row back');
		}
		if (document.body.style.cursor) this.#faults.add('left the cursor');
		const rows = this.#lists.flatMap(({ keys }) => keys);
		if (new Set(rows).size !== rows.length)
			this.#faults.add('shows a row twice');
		if (rows.length < this.#alive.size) this.#faults.add('lost a row');
	}
}

function pause(ms: number): Promise<void> {
	return new Promise(resolve => realSetTimeout(resolve, ms));
}

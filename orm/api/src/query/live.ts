import { tick } from 'svelte';

import type { Database } from '../database/database';
import type { Changes } from '../model/types';
import type { Model } from '../model/model';
import { Unawaited } from '../errors';
import { Notices } from '../reactivity/notices';
import type { Table } from '../schema/table';
import { decides, viewDeciders } from './reads';

export type WriteKind = 'created' | 'updated' | 'deleted';

/** One row a commit changed, and how. */
export interface Entry {
	model: Model;
	kind: WriteKind;
	changes: Changes<any>;
	/** What its model held as the row was deleted; it may hold other values by now, saved again in the same transaction. */
	was?: Readonly<Record<string, unknown>>;
	/** The signature of the key the row had before the write, or of the one it was created with. */
	key: string | null;
	/** `Clock.now()` when the write landed. */
	at: number;
	/** A second instance of a row, which another entry tells of already. */
	isStray?: boolean;
	/** The instance another read made of the row, held for its key when the write that gave it to `model` answered. */
	second?: Model;
	/** The instance held for the key then of a row before this one, which must have been gone. */
	ousted?: Model;
}

/** A held value put right after each commit that touched rows of `modelClass`. */
export interface Live {
	readonly modelClass: object;
	/** @internal `write` is the commit's number from `LiveRegistry.begin`. */
	reconcile(entries: readonly Entry[], write: number): Promise<void>;
	/** @internal Asks the database again, for a value read before a commit it was not yet registered to see. */
	refetch(): Promise<void>;
	/** @internal Released by its owner: what it asks for no longer matters. */
	readonly released?: boolean;
}

/** The live values of one database, by the class whose rows decide them, held weakly. */
export class LiveRegistry {
	private static readonly ofDatabase = new WeakMap<Database, LiveRegistry>();
	private readonly held = new Map<object, Set<WeakRef<Live>>>();
	private readonly collected = new FinalizationRegistry<{
		refs: Set<WeakRef<Live>>;
		ref: WeakRef<Live>;
	}>(({ refs, ref }) => void refs.delete(ref));
	/** The last turn taken, which the next waits for. */
	private last: Promise<unknown> = Promise.resolve();
	/** The shared reads not yet over, which the next turn waits for. */
	private readonly reads = new Set<Promise<void>>();
	/** The values the next catch-up asks again for. */
	private readonly behind = new Set<Live>();
	/** The values whose last asking failed: the next commit asks for them anew, since what they hold missed one. */
	private readonly failed = new WeakSet<Live>();
	/** Per class, how many commits touching its rows have been put right. */
	private readonly commits = new Map<object, number>();
	/** How many writes have begun; a write's number is the count when it began. */
	private begun = 0;

	/** Numbers a write as it begins, before its first statement is sent. */
	begin(): number {
		return ++this.begun;
	}

	/** The number of the last write begun: a read answered now may hold any write up to it, settled or not. */
	get lastBegun(): number {
		return this.begun;
	}

	/** How many commits touching `modelClass`'s rows have been put right: a value read before that number moved may have missed one. */
	version(modelClass: object): number {
		return this.commits.get(modelClass) ?? 0;
	}

	/** Registers `live`, read when `version(live.modelClass)` was `seen`, asking again if a commit was put right meanwhile. */
	follow(live: Live, seen: number): void {
		this.add(live);
		if (this.version(live.modelClass) !== seen) this.catchUp(live);
	}

	/** Asks again for `live` in the next turn, with every other behind by then; nobody awaits it, so a failure goes to `Unawaited`. */
	catchUp(live: Live): void {
		this.behind.add(live);
		if (this.behind.size > 1) return;
		void this.turn(async () => {
			const behind = [...this.behind];
			this.behind.clear();
			const failures = await this.settled(
				behind.map(late => [late, () => late.refetch()]),
			);
			for (const failure of failures) Unawaited.hand(failure);
		});
	}

	/**
	 * Runs `work` alone, after every turn and shared read asked for before it: commits are put
	 * right one at a time. `work` runs no code of the app's.
	 */
	turn<T>(work: () => Promise<T>): Promise<T> {
		const mine = Promise.all([this.last, ...this.reads]).then(work);
		this.last = LiveRegistry.over(mine);
		return mine;
	}

	/**
	 * Runs `work`, which puts what one commit changed right, in a turn, and shows all of it at
	 * once when it is done. What reads it has run again before this resolves.
	 */
	async commit<T>(work: () => Promise<T>): Promise<T> {
		const done = await this.turn(async () => {
			Notices.hold();
			try {
				return await work();
			} finally {
				Notices.release();
			}
		});
		await tick();
		return done;
	}

	/**
	 * Runs `work`, which reads a new live value and registers it, between two turns and beside
	 * other shared reads. `work` runs no code of the app's.
	 */
	shared<T>(work: () => Promise<T>): Promise<T> {
		const mine = this.last.then(work);
		const over = LiveRegistry.over(mine);
		this.reads.add(over);
		void over.then(() => this.reads.delete(over));
		return mine;
	}

	/** Resolves when `work` has answered or failed. */
	private static over(work: Promise<unknown>): Promise<void> {
		return work.then(
			() => {},
			() => {},
		);
	}

	static of(database: Database): LiveRegistry {
		let registry = LiveRegistry.ofDatabase.get(database);
		if (!registry) {
			registry = new LiveRegistry();
			LiveRegistry.ofDatabase.set(database, registry);
		}
		return registry;
	}

	add(live: Live, modelClass: object = live.modelClass): void {
		let refs = this.held.get(modelClass);
		if (!refs) {
			refs = new Set();
			this.held.set(modelClass, refs);
		}
		const ref = new WeakRef(live);
		refs.add(ref);
		this.collected.register(live, { refs, ref });
	}

	/** The classes a value was registered under. */
	classes(): object[] {
		return [...this.held.keys()];
	}

	/** Whether a value held now goes by the rows of `modelClass`, itself or through a view. */
	follows(modelClass: object): boolean {
		if (this.under(modelClass).length > 0) return true;
		return this.views().some(
			viewClass =>
				viewDeciders(viewClass).some(
					decider => decider.modelClass === modelClass,
				) && this.under(viewClass).length > 0,
		);
	}

	private views(): object[] {
		return [...this.held.keys()].filter(
			modelClass => (modelClass as { table?: Table }).table?.isView,
		);
	}

	/** Stops putting `live` right, under every class it was added for. */
	remove(live: Live): void {
		for (const refs of this.held.values()) {
			for (const ref of refs) {
				if (ref.deref() === live) refs.delete(ref);
			}
		}
	}

	/** The values registered under `modelClass` that something still holds. */
	private under(modelClass: object): Live[] {
		const refs = this.held.get(modelClass) ?? new Set();
		const lives: Live[] = [];
		for (const ref of refs) {
			const live = ref.deref();
			if (live) lives.push(live);
			else refs.delete(ref);
		}
		return lives;
	}

	/** Asks again for every value the rows of `classes` decide. Runs in a turn. The failures, but for values released before they failed. */
	refetch(classes: readonly object[]): Promise<unknown[]> {
		const lives = new Set(
			classes.flatMap(modelClass => this.under(modelClass)),
		);
		return this.settled(
			[...lives].map(live => [live, () => live.refetch()]),
		);
	}

	/** Runs every one of `work` together; the failures, but for values released before they failed. */
	private async settled(
		work: readonly (readonly [Live, () => Promise<void>])[],
	): Promise<unknown[]> {
		const failures: unknown[] = [];
		await Promise.all(
			work.map(async ([live, run]) => {
				try {
					await run();
					this.failed.delete(live);
				} catch (error) {
					if (live.released) return;
					this.failed.add(live);
					failures.push(error);
				}
			}),
		);
		return failures;
	}

	/**
	 * Puts every value the classes of `entries` decide right, all of them together; one that
	 * fails keeps none of the others from it. Returns the failures, but for values released
	 * before they failed.
	 */
	async reconcile(
		entries: readonly Entry[],
		write: number,
	): Promise<unknown[]> {
		const byClass = new Map<object, Entry[]>();
		for (const entry of entries) {
			const modelClass = entry.model.constructor;
			const mine = byClass.get(modelClass);
			if (mine) mine.push(entry);
			else byClass.set(modelClass, [entry]);
		}

		const views = this.views().filter(viewClass => {
			const read = viewDeciders(viewClass);
			return entries.some(entry => decides(read, entry));
		});
		// Before anything is asked, so what is read from here on counts as having seen this commit.
		for (const modelClass of [...byClass.keys(), ...views])
			this.commits.set(modelClass, this.version(modelClass) + 1);

		const work = new Map<Live, () => Promise<void>>();
		for (const live of views.flatMap(viewClass => this.under(viewClass)))
			work.set(live, () => live.refetch());

		// One registered under several classes takes their entries in turn, never at once.
		const concerned = new Map<Live, Entry[][]>();
		for (const [modelClass, mine] of byClass) {
			for (const live of this.under(modelClass)) {
				if (work.has(live)) continue;
				const parts = concerned.get(live);
				if (parts) parts.push(mine);
				else concerned.set(live, [mine]);
			}
		}
		for (const [live, parts] of concerned) {
			work.set(live, async () => {
				if (this.failed.has(live)) return live.refetch();
				for (const mine of parts) await live.reconcile(mine, write);
			});
		}
		return this.settled([...work]);
	}
}

import { tick, untrack } from 'svelte';

import type { Database } from '../database/database';
import { Unawaited } from '../errors';
import { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { Decider } from '../query/collection.svelte';
import { LiveRegistry, type Entry, type Live } from '../query/live';
import { decides, decidersOf, type Reading } from '../query/reads';
import { Pause } from '../reactivity/pause.svelte';
import { Signal } from '../reactivity/signal.svelte';

export interface LoadedOptions {
	/**
	 * Models whose committed writes run it again, each alone or with the columns that decide
	 * (`Model.reading`); a model over a view stands for the tables it reads.
	 */
	reads?: () => readonly (ModelClass<any> | Reading<any>)[];
}

/** Bumped after each commit that wrote what its deciders name; one commit bumps once. */
class Writes implements Live {
	readonly signal = new Signal();
	readonly modelClass: ModelClass<any>;
	private registry: LiveRegistry | null = null;
	private readonly pause: Pause | null;

	constructor(private readonly deciders: readonly Decider[]) {
		this.modelClass = deciders[0]!.modelClass;
		this.pause = Pause.of(() => this.signal.bump());
		this.follow(this.modelClass.database);
	}

	/** Follows the writes of `database`, and no longer those of the one before. */
	follow(database: Database): void {
		const registry = LiveRegistry.of(database);
		if (registry === this.registry) return;
		this.release();
		this.registry = registry;
		for (const { modelClass } of this.deciders)
			registry.add(this, modelClass);
	}

	async reconcile(entries: readonly Entry[]): Promise<void> {
		if (entries.some(entry => decides(this.deciders, entry)))
			await this.refetch();
	}

	async refetch(): Promise<void> {
		if (!this.pause?.holds()) this.signal.bump();
	}

	release(): void {
		this.registry?.remove(this);
	}
}

/**
 * A value an async function answers, run again when the state it read before its first `await`
 * changes, or after a commit that wrote to a model `reads` names. A run overtaken by a later one
 * never lands. Made where an effect can be, a store's field or a component's script, and ended
 * with what made it.
 */
export class Loaded<T> {
	#current = $state.raw<T>(undefined as T);
	#loading = $state(false);
	#error = $state.raw<unknown>(null);
	#sequence = 0;
	#settling: Promise<unknown> = Promise.resolve();

	constructor(
		load: () => Promise<T>,
		initial: T,
		options: LoadedOptions = {},
	) {
		this.#current = initial;
		const read = decidersOf(options.reads?.() ?? []);
		const writes = read.length > 0 ? new Writes(read) : null;
		try {
			$effect(() => {
				writes?.signal.read();
				// What it reads from here on is the database connected now.
				if (Model.$default) writes?.follow(Model.$default);
				// Called here, so what it reads before its first await is what the effect follows.
				const running = Loaded.start(load);
				untrack(() => {
					this.#settling = this.take(running, ++this.#sequence);
				});
			});
			$effect(() => () => {
				this.#sequence++;
				writes?.release();
			});
		} catch (error) {
			writes?.release();
			throw error;
		}
	}

	get current(): T {
		return this.#current;
	}

	/** True from a run's start until the latest run has answered. */
	get loading(): boolean {
		return this.#loading;
	}

	/** What the latest run rejected with; null once one answers. */
	get error(): unknown {
		return this.#error;
	}

	/** Resolves with the value once the run begun last has answered. */
	async settled(): Promise<T> {
		let settling: Promise<unknown>;
		do {
			await tick();
			settling = this.#settling;
			await settling;
		} while (settling !== this.#settling);
		return untrack(() => this.#current);
	}

	private async take(running: Promise<T>, sequence: number): Promise<void> {
		this.#loading = true;
		try {
			const value = await running;
			if (sequence !== this.#sequence) return;
			this.#current = value;
			this.#error = null;
		} catch (error) {
			if (sequence !== this.#sequence) return;
			this.#error = error;
			Unawaited.hand(error);
		} finally {
			if (sequence === this.#sequence) this.#loading = false;
		}
	}

	/** A function that throws before returning a promise is a run that rejected. */
	private static start<T>(load: () => Promise<T>): Promise<T> {
		try {
			return Promise.resolve(load());
		} catch (error) {
			return Promise.reject(error);
		}
	}
}

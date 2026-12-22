import { tick, untrack } from 'svelte';

import type { ModelClass } from '../model/types';
import { LiveRegistry, type Live } from '../query/live';
import { Signal } from '../reactivity/signal.svelte';

export interface LoadedOptions {
	/** Models whose committed writes run it again; a model over a view stands for the tables it reads. */
	reads?: () => readonly ModelClass<any>[];
}

/** Bumped after each commit that wrote to a model it was added for; one commit bumps once. */
class Writes implements Live {
	readonly signal = new Signal();
	readonly modelClass: object;
	private readonly registries: LiveRegistry[] = [];

	constructor(models: readonly ModelClass<any>[]) {
		this.modelClass = models[0]!;
		for (const model of models) {
			const registry = LiveRegistry.of(model.database);
			registry.add(this, model);
			if (!this.registries.includes(registry))
				this.registries.push(registry);
		}
	}

	async reconcile(): Promise<void> {
		this.signal.bump();
	}

	async refetch(): Promise<void> {
		this.signal.bump();
	}

	release(): void {
		for (const registry of this.registries) registry.remove(this);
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
		const models = options.reads?.() ?? [];
		const writes = models.length > 0 ? new Writes(models) : null;
		try {
			$effect(() => {
				writes?.signal.read();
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
			if (sequence === this.#sequence) this.#error = error;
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

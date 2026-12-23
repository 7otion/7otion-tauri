import { tick, untrack } from 'svelte';

import { Unawaited } from '../errors';
import { LiveRegistry, type Live } from '../query/live';
import type { ModelClass } from '../model/types';
import { Asked } from '../query/asked';
import type { ModelQuery } from '../query/model-query';
import { Pause } from '../reactivity/pause.svelte';

export interface Releasable {
	release(): void;
	pause?: Pause | null;
}

export abstract class Followed<H extends Releasable> {
	#held = $state.raw<H>(undefined as unknown as H);
	#loaded = $state(false);
	#error = $state.raw<unknown>(null);
	#sequence = 0;
	#settling: Promise<H>;
	#loading: Promise<unknown> = Promise.resolve();
	/** The query asked for last; one built again the same is not asked for twice. */
	#asked: Asked | null = null;
	readonly #pause: Pause | null;

	constructor(build: () => ModelQuery<any, any>, initial: H) {
		this.#held = initial;
		this.#settling = Promise.resolve(initial);
		this.#pause = Pause.of(() => this.catchUp());
		$effect(() => {
			let query: ModelQuery<any, any>;
			try {
				query = build();
			} catch (error) {
				untrack(() => this.refused(error));
				return;
			}
			untrack(() => {
				const asked = Asked.of(query);
				if (asked && this.#asked?.sameAs(asked)) return;
				this.#asked = asked;
				this.#settling = this.load(query);
			});
		});
		$effect(() => () => {
			this.#sequence++;
			untrack(() => this.#held).release();
		});
	}

	protected abstract fetch(query: ModelQuery<any, any>): Promise<H>;

	protected get held(): H {
		return this.#held;
	}

	get loaded(): boolean {
		return this.#loaded;
	}

	/** What the last load rejected with; null otherwise. */
	get error(): unknown {
		return this.#error;
	}

	protected async whenSettled(): Promise<H> {
		let settling: Promise<H>;
		do {
			await tick();
			settling = this.#settling;
			await settling;
		} while (settling !== this.#settling);
		return untrack(() => this.#held);
	}

	private catchUp(): void {
		const held: Releasable & Partial<Live> = this.#held;
		// What is held before the first load lands follows nothing.
		if (!held.refetch) return;
		const { database } = held.modelClass as ModelClass;
		LiveRegistry.of(database).catchUp(held as Live);
	}

	/** A query that could not be built is a load that failed, the latest one. */
	private refused(error: unknown): void {
		this.#sequence++;
		this.#settling = Promise.resolve(this.#held);
		this.failed(error);
	}

	private failed(error: unknown): void {
		this.#error = error;
		// Built the same again, a query that failed is asked for again.
		this.#asked = null;
		Unawaited.hand(error);
	}

	/** A result from a load begun earlier than the latest is dropped; the latest wins whatever order they land in. */
	private load(query: ModelQuery<any, any>): Promise<H> {
		const sequence = ++this.#sequence;
		const loading = this.#loading.then(() =>
			sequence === this.#sequence
				? this.take(query, sequence)
				: this.#held,
		);
		this.#loading = loading;
		return loading;
	}

	private async take(
		query: ModelQuery<any, any>,
		sequence: number,
	): Promise<H> {
		let held: H;
		try {
			held = await this.fetch(query);
		} catch (error) {
			if (sequence === this.#sequence) this.failed(error);
			return this.#held;
		}
		if (sequence !== this.#sequence) {
			held.release();
			return this.#held;
		}
		const previous = this.#held;
		held.pause = this.#pause;
		this.#held = held;
		this.#error = null;
		this.#loaded = true;
		previous.release();
		return held;
	}
}

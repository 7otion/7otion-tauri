import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import { Signal } from '../reactivity/signal.svelte';
import {
	decidedBy,
	decidedElsewhere,
	follows,
	type Decided,
} from './collection.svelte';
import { LiveRegistry, type Entry, type Live } from './live';

export interface ValueSource<T> extends Decided {
	fetch(): Promise<T>;
	matches?(row: Model): boolean | undefined;
	moved?(held: T, kind: 'created' | 'deleted'): T;
	same?(a: T, b: T): boolean;
}

export class LiveValue<T> implements Live {
	private readonly signal = new Signal();
	/** @internal */
	released = false;

	constructor(
		private readonly source: ValueSource<T>,
		private held: T,
	) {
		const registry = LiveRegistry.of(source.modelClass.database);
		registry.follow(this, registry.version(source.modelClass));
		for (const modelClass of follows(source))
			registry.add(this, modelClass);
	}

	get modelClass(): ModelClass<any> {
		return this.source.modelClass;
	}

	get current(): T {
		this.signal.read();
		return this.held;
	}

	release(): void {
		this.released = true;
	}

	async reconcile(entries: readonly Entry[]): Promise<void> {
		if (this.released) return;
		const { source } = this;
		let held = this.held;
		let asks = false;
		for (const entry of entries) {
			if (decidedElsewhere(source, entry)) {
				asks = true;
				continue;
			}
			if (entry.model.constructor !== source.modelClass) continue;
			if (entry.kind === 'updated') {
				if (
					Object.keys(entry.changes).some(column =>
						decidedBy(source, column),
					)
				) {
					asks = true;
				}
				continue;
			}
			const matches = source.matches?.(entry.model);
			if (matches === false) continue;
			if (matches === true && source.moved) {
				held = source.moved(held, entry.kind);
			} else asks = true;
		}
		if (asks) await this.refetch();
		else this.take(held);
	}

	async refetch(): Promise<void> {
		if (this.released) return;
		const next = await this.source.fetch();
		if (this.released) return;
		this.take(next);
	}

	private take(next: T): void {
		const same = this.source.same ?? Object.is;
		if (same(next, this.held)) return;
		this.held = next;
		this.signal.bump();
	}
}

import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { Pause } from '../reactivity/pause.svelte';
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
	/** @internal */
	pause: Pause | null = null;
	/** A write numbered up to this may be in `held` already, though not yet put right. */
	private read: number;

	constructor(
		private readonly source: ValueSource<T>,
		private held: T,
	) {
		const registry = LiveRegistry.of(source.modelClass.database);
		this.read = registry.lastBegun;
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

	async reconcile(entries: readonly Entry[], write: number): Promise<void> {
		if (this.released) return;
		const { source } = this;
		let held = this.held;
		// Moved by a write the read may have counted, it would count it twice.
		const isRead = write <= this.read;
		let asks = false;
		/** The rows created or deleted so far. */
		const told = new Set<Model>();
		for (const entry of entries) {
			if (decidedElsewhere(source, entry)) {
				asks = true;
				continue;
			}
			if (entry.model.constructor !== source.modelClass) continue;
			// Of two instances of one row, either may show the values it was counted with.
			if (isRead || entry.isStray) {
				asks = true;
				continue;
			}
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
			// Deleted and saved again, however often, it shows the values it has last, not those it was counted with.
			const isAgain = told.has(entry.model);
			told.add(entry.model);
			if (isAgain || (entry.kind === 'deleted' && entry.model.$exists)) {
				asks = true;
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
		if (this.released || this.pause?.holds()) return;
		const next = await this.source.fetch();
		if (this.released) return;
		this.read = LiveRegistry.of(this.modelClass.database).lastBegun;
		this.take(next);
	}

	private take(next: T): void {
		const same = this.source.same ?? Object.is;
		if (same(next, this.held)) return;
		this.held = next;
		this.signal.bump();
	}
}

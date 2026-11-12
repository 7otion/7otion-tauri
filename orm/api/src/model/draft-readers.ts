import { createSubscriber } from 'svelte/reactivity';

import type { Model } from './model';

export class DraftReaders {
	private static readonly readers = new WeakMap<Model, DraftReaders>();
	private static writes = 0;
	private static readonly waiting = new Set<DraftReaders>();

	private readonly subscriptions = new Map<string, () => void>();
	private readonly shown = new Set<string>();
	private readonly unshown = new Set<string>();

	private constructor(private readonly model: Model) {}

	static read(model: Model, column: string): void {
		let readers = DraftReaders.readers.get(model);
		if (!readers) {
			readers = new DraftReaders(model);
			DraftReaders.readers.set(model, readers);
		}
		readers.subscribe(column);
	}

	static writing<T>(work: () => Promise<T>): Promise<T> {
		DraftReaders.writes++;
		let written: Promise<T>;
		try {
			written = work();
		} catch (error) {
			written = Promise.reject(error);
		}
		return written.finally(() => {
			if (--DraftReaders.writes > 0) return;
			const waiting = [...DraftReaders.waiting];
			DraftReaders.waiting.clear();
			for (const readers of waiting) readers.dropUnshown();
		});
	}

	private subscribe(column: string): void {
		let subscription = this.subscriptions.get(column);
		if (!subscription) {
			subscription = createSubscriber(() => {
				this.shown.add(column);
				this.unshown.delete(column);
				return () => this.unshow(column);
			});
			this.subscriptions.set(column, subscription);
		}
		subscription();
	}

	private unshow(column: string): void {
		this.shown.delete(column);
		this.unshown.add(column);
		if (DraftReaders.writes > 0) DraftReaders.waiting.add(this);
		else this.dropUnshown();
	}

	private dropUnshown(): void {
		const columns = [...this.unshown].filter(
			column =>
				!this.shown.has(column) &&
				this.model.$attributes.isPending(column),
		);
		this.unshown.clear();
		if (columns.length > 0) this.model.$discard(columns);
	}
}

import type { ModelQuery } from '../query/model-query';
import { Followed, type Releasable } from './followed.svelte';

interface Held<T> extends Releasable {
	readonly current: T;
}

export class Aggregate<T> extends Followed<Held<T>> {
	constructor(
		build: () => ModelQuery<any, any>,
		private readonly read: (
			query: ModelQuery<any, any>,
		) => Promise<Held<T>>,
		initial: T,
	) {
		super(build, { current: initial, release() {} });
	}

	protected fetch(query: ModelQuery<any, any>): Promise<Held<T>> {
		return this.read(query);
	}

	get current(): T {
		return this.held.current;
	}

	async settled(): Promise<T> {
		return (await this.whenSettled()).current;
	}
}

export class Count extends Aggregate<number> {
	constructor(build: () => ModelQuery<any, any>) {
		super(build, query => query.liveCount(), 0);
	}
}

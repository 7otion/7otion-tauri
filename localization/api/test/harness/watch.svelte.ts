import { flushSync } from 'svelte';

export class Watch<T> {
	runs = 0;
	readonly seen: T[] = [];
	readonly end: () => void;

	constructor(read: () => T) {
		this.end = $effect.root(() => {
			$effect(() => {
				this.runs++;
				this.seen.push(read());
			});
		});
		flushSync();
	}
}

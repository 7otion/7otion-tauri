import { flushSync } from 'svelte';

export function shownThroughDerived(read: () => unknown): () => void {
	const seen: unknown[] = [];
	const stop = $effect.root(() => {
		const value = $derived(read());
		$effect(() => {
			seen.push(value);
		});
	});
	flushSync();
	return stop;
}

export function readInDerivedOnly(read: () => unknown): {
	value: () => unknown;
	stop: () => void;
} {
	let value!: () => unknown;
	const stop = $effect.root(() => {
		const derived = $derived(read());
		value = () => derived;
	});
	flushSync();
	return { value, stop };
}

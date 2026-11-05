<script lang="ts" generics="Key extends string">
	import type { Snippet } from 'svelte';

	import type { LanguageStore } from './language-store.svelte';
	import type { MessageValues } from './messages';

	type Props = {
		language: LanguageStore<Key>;
		key: Key;
		values?: MessageValues;
		value: Snippet<[string, string]>;
	};

	let { language, key, values, value }: Props = $props();

	const parts = $derived(language.parts(key, values));
</script>

{#each parts as part, index (index)}{#if part.name}{@render value(part.text, part.name)}{:else}{part.text}{/if}{/each}

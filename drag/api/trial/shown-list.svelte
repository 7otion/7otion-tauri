<script lang="ts">
	import { DragGhost, DropLine } from '@7otion-tauri/drag';

	import type { TrialList } from './trial-list.svelte';

	let { shown }: { shown: TrialList } = $props();
	// svelte-ignore state_referenced_locally
	const { setup } = shown;
	// svelte-ignore state_referenced_locally
	const list = shown.connect();
</script>

{#if shown.isShown}
	<ul
		class="list"
		style={setup.style}
		bind:this={shown.element}
		{@attach list.attach}
	>
		{#each shown.keys as key (key)}
			<li
				data-drag-key={key}
				class={setup.classOf?.(key)}
				style:height="{setup.heightOf(key)}px"
			>
				{key}
			</li>
		{/each}
	</ul>
{/if}
<DragGhost {list}>
	{#snippet children(key)}{key}{/snippet}
</DragGhost>
<DropLine {list} />

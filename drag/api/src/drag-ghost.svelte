<script lang="ts" generics="Key">
	import type { Attachment } from 'svelte/attachments';

	import type { DragGhostProps } from './component';

	let { list, children }: DragGhostProps<Key> = $props();

	const ghost = $derived(list.ghost);

	/** The top layer is above dialogs, and no transformed or clipping parent reaches it. */
	const show: Attachment<HTMLElement> = element => element.showPopover();
</script>

{#if ghost}
	<div
		popover="manual"
		{@attach show}
		class="ghost"
		style:width="{ghost.width}px"
		style:height="{ghost.height}px"
		style:translate="{ghost.left}px {ghost.top}px"
	>
		{@render children(ghost.key, ghost.count)}
	</div>
{/if}

<style>
	.ghost {
		position: fixed;
		inset: 0 auto auto 0;
		margin: 0;
		padding: 0;
		border: 0;
		overflow: visible;
		background: none;
		color: inherit;
		pointer-events: none;
	}
</style>

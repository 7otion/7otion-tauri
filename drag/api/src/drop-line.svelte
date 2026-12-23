<script lang="ts" generics="Key">
	import type { Attachment } from 'svelte/attachments';

	import type { DropLineProps } from './component';

	let { list, children, class: className }: DropLineProps<Key> = $props();

	const place = $derived(list.dropPlace);

	const show: Attachment<HTMLElement> = element => element.showPopover();
</script>

{#if place}
	<div
		popover="manual"
		{@attach show}
		style:width="{place.width}px"
		style:translate="{place.left}px {place.top}px"
	>
		<!-- No class of the library's own: the app's could have the same name. -->
		<div
			class={className}
			style:height={className ? undefined : '2px'}
			style:background={className ? undefined : 'currentColor'}
		>
			{@render children?.(place.index, place.count)}
		</div>
	</div>
{/if}

<style>
	[popover] {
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

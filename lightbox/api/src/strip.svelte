<script lang="ts" generics="Item extends LightboxItem">
	import { type Snippet, untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion, Tween } from 'svelte/motion';

	import type { LightboxClasses, LightboxItem } from './component';
	import { press } from './press';
	import { clamp } from './view';

	type Props = {
		items: readonly Item[];
		/** The place of the shown item in the list. */
		index: number;
		/** The width and height of a thumbnail, in pixels. */
		size: number;
		classes: LightboxClasses;
		children?: Snippet<[Item]>;
		onpick: (item: Item) => void;
	};

	const GAP_PX = 6;
	const SCROLL_MS = 220;
	/** How many thumbnails are ready past each end. */
	const SPARE = 4;

	let { items, index, size, classes, children, onpick }: Props = $props();

	let width = $state(0);
	let isPlaced = false;
	const position = new Tween(0, { duration: SCROLL_MS, easing: cubicOut });

	const step = $derived(size + GAP_PX);
	const length = $derived(items.length * step - GAP_PX);
	/** Fewer than fill the strip stand in its middle. */
	const inset = $derived(Math.max(0, (width - length) / 2));
	const first = $derived(
		Math.max(0, Math.floor(position.current / step) - SPARE),
	);
	const last = $derived(Math.ceil((position.current + width) / step) + SPARE);

	$effect(() => {
		if (!width) return;
		const middle = index * step + size / 2 - width / 2;
		// It goes to an item when that is shown, and not back to it when scrolled away.
		untrack(() => {
			if (!isPlaced) scrollTo(middle, 0);
			else if (!isInSight(index)) scrollTo(middle);
		});
		isPlaced = true;
	});

	/** With the thumbnail beside it, so there is one to go to. */
	function isInSight(place: number): boolean {
		const start = (place - 1) * step;
		const end = (place + 2) * step;
		return start >= position.target && end <= position.target + width;
	}

	function scrollTo(target: number, duration = SCROLL_MS): void {
		void position.set(clamp(target, 0, Math.max(0, length - width)), {
			duration: prefersReducedMotion.current ? 0 : duration,
		});
	}

	function scrollOnWheel({ deltaX, deltaY }: WheelEvent): void {
		const isSideways = Math.abs(deltaX) > Math.abs(deltaY);
		scrollTo(position.target + (isSideways ? deltaX : deltaY));
	}

	/** In place of the browser's own mark for a picture it cannot read. */
	function hideBroken(event: Event): void {
		(event.currentTarget as HTMLElement).style.visibility = 'hidden';
	}

	function grab(): ({ x }: { x: number }) => void {
		const start = position.current;
		return ({ x }) => scrollTo(start - x, 0);
	}
</script>

{#snippet thumb(item: Item, place: number, address: string | undefined)}
	<!-- Not a stop for Tab, as the arrow keys go through the same items. -->
	<button
		type="button"
		tabindex="-1"
		data-lightbox="thumb"
		aria-label={item.alt || String(place + 1)}
		aria-current={place === index}
		class={classes.thumb}
		style:translate="{inset + place * step - position.current}px"
		onmousedown={event => event.preventDefault()}
		onclick={() => onpick(item)}
	>
		{#if address}
			{#key address}
				<img
					src={address}
					alt=""
					draggable="false"
					onerror={hideBroken}
				/>
			{/key}
		{:else}
			{@render children?.(item)}
		{/if}
	</button>
{/snippet}

<div
	bind:clientWidth={width}
	data-lightbox="strip"
	class={classes.strip}
	style:--lightbox-thumb="{size}px"
	onwheel={scrollOnWheel}
	{@attach press({ ondrag: grab })}
>
	{#if width}
		{#each items.slice(first, last) as item, offset (item.key)}
			{@render thumb(item, first + offset, item.thumb ?? item.src)}
		{/each}
	{/if}
</div>

<style>
	/* Tailwind's own order, so its utilities win here whichever stylesheet loads first. */
	@layer theme, base, components, utilities;

	@layer components {
		[data-lightbox='strip'] {
			position: relative;
			flex: none;
			height: var(--lightbox-thumb);
			margin: 12px;
			overflow: hidden;
			touch-action: none;
		}

		[data-lightbox='thumb'] {
			position: absolute;
			top: 0;
			left: 0;
			box-sizing: border-box;
			display: grid;
			place-items: center;
			width: var(--lightbox-thumb);
			height: var(--lightbox-thumb);
			margin: 0;
			padding: 0;
			border: 0;
			border-radius: 6px;
			overflow: hidden;
			background: color-mix(in srgb, currentColor 10%, transparent);
			color: inherit;
			opacity: 0.55;
			transition: opacity 120ms;
		}

		[data-lightbox='thumb']:hover {
			opacity: 0.85;
		}

		[data-lightbox='thumb'][aria-current='true'] {
			opacity: 1;
			outline: 2px solid currentColor;
			outline-offset: -2px;
		}

		img {
			display: block;
			width: 100%;
			height: 100%;
			object-fit: cover;
		}
	}
</style>

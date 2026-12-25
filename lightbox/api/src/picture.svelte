<script lang="ts">
	import { untrack } from 'svelte';
	import type { Attachment } from 'svelte/attachments';

	import type { LightboxClasses, LightboxItem } from './component';
	import { press } from './press';
	import type { Point, Size } from './view';
	import { Zoom } from './zoom.svelte';

	type Props = {
		item: LightboxItem & { src: string };
		stage: Size;
		isEnlarged: boolean;
		maxZoom: number;
		/** Said in place of a picture that cannot be read. */
		failedText: string;
		classes: LightboxClasses;
		/** Gets the picture's zoom, for the keys. */
		oncreate: (zoom: Zoom) => void;
		/** Gets 1 for the next item and -1 for the previous one. */
		onswipe: (step: 1 | -1) => void;
	};

	const WHEEL_SPEED = 0.0025;
	/** Fingers on a touchpad arrive as a wheel with Ctrl held, in much smaller steps. */
	const PINCH_SPEED = 0.01;
	const SWIPE_DISTANCE = 40;

	let {
		item,
		stage,
		isEnlarged,
		maxZoom,
		failedText,
		classes,
		oncreate,
		onswipe,
	}: Props = $props();

	let progress = $state<'loading' | 'loaded' | 'failed'>('loading');
	let loadedSize = $state.raw<Size | null>(null);
	let frame = $state<HTMLElement>();

	const size = $derived.by((): Size | null => {
		if (loadedSize) return loadedSize;
		const { width, height } = item;
		return width && height ? { width, height } : null;
	});
	const zoom = new Zoom({
		picture: () => size ?? { width: 1, height: 1 },
		stage: () => stage,
		isEnlarged: () => isEnlarged,
		maxZoom: () => maxZoom,
	});

	untrack(() => oncreate(zoom));

	const load: Attachment<HTMLImageElement> = image => {
		image.decode().then(
			() => {
				const { naturalWidth: width, naturalHeight: height } = image;
				// A vector picture may have no size of its own.
				if (width && height) loadedSize = { width, height };
				progress = 'loaded';
			},
			() => (progress = 'failed'),
		);
	};

	function pointOf(event: MouseEvent): Point {
		const box = frame!.parentElement!.getBoundingClientRect();
		return {
			x: event.clientX - box.left - box.width / 2,
			y: event.clientY - box.top - box.height / 2,
		};
	}

	function zoomOnWheel(event: WheelEvent): void {
		const speed = event.ctrlKey ? PINCH_SPEED : WHEEL_SPEED;
		zoom.by(Math.exp(-event.deltaY * speed), pointOf(event));
	}

	function swipe(): (distance: Point) => void {
		let isDone = false;
		return ({ x, y }) => {
			if (isDone || Math.abs(x) < SWIPE_DISTANCE) return;
			isDone = true;
			if (Math.abs(x) > Math.abs(y)) onswipe(x < 0 ? 1 : -1);
		};
	}
</script>

{#if progress === 'failed'}
	<p data-lightbox="failed" class={classes.failed}>{failedText}</p>
{:else}
	<div
		bind:this={frame}
		data-lightbox="picture"
		data-progress={progress}
		data-animated={zoom.isAnimated || undefined}
		data-zoom={zoom.isZoomed ? 'in' : zoom.canZoom ? 'fit' : undefined}
		class={classes.picture}
		hidden={!size}
		style:width="{size?.width}px"
		style:height="{size?.height}px"
		style:transform="translate({zoom.corner.x}px, {zoom.corner.y}px) scale({zoom.scale})"
		onwheel={zoomOnWheel}
		{@attach press({
			onclick: event => zoom.toggle(pointOf(event)),
			ondrag: () => (zoom.isZoomed ? zoom.grab() : swipe()),
		})}
	>
		{#if item.thumb && progress === 'loading'}
			<img src={item.thumb} alt="" draggable="false" />
		{/if}
		<img
			src={item.src}
			alt={item.alt ?? ''}
			draggable="false"
			{@attach load}
		/>
	</div>
	{#if progress === 'loading'}
		<div data-lightbox="loading" class={classes.loading}></div>
	{/if}
{/if}

<style>
	/* Tailwind's own order, so its utilities win here whichever stylesheet loads first. */
	@layer theme, base, components, utilities;

	@layer components {
		[data-lightbox='picture'] {
			position: absolute;
			top: 0;
			left: 0;
			transform-origin: 0 0;
			touch-action: none;
		}

		[data-lightbox='picture'][data-animated] {
			transition: transform 180ms cubic-bezier(0.2, 0.7, 0.3, 1);
		}

		[data-lightbox='picture'][data-zoom='fit'] {
			cursor: zoom-in;
		}

		[data-lightbox='picture'][data-zoom='in'] {
			cursor: grab;
		}

		[data-lightbox='picture'][data-zoom='in']:active {
			cursor: grabbing;
		}

		img {
			position: absolute;
			inset: 0;
			display: block;
			width: 100%;
			max-width: none;
			height: 100%;
		}

		[data-lightbox='loading'] {
			position: absolute;
			top: 50%;
			left: 50%;
			box-sizing: border-box;
			width: 32px;
			height: 32px;
			margin: -16px;
			border: 3px solid color-mix(in srgb, currentColor 25%, transparent);
			border-top-color: currentColor;
			border-radius: 9999px;
			pointer-events: none;
			animation:
				spin 800ms linear infinite,
				/* Only for a picture that keeps one waiting. */ appear 200ms
					400ms both;
		}

		[data-lightbox='failed'] {
			margin: 0;
			color: color-mix(in srgb, currentColor 65%, transparent);
			font-size: 14px;
		}

		@media (prefers-reduced-motion: reduce) {
			[data-lightbox='picture'][data-animated] {
				transition: none;
			}
		}
	}

	@keyframes spin {
		to {
			rotate: 360deg;
		}
	}

	@keyframes appear {
		from {
			opacity: 0;
		}
	}
</style>

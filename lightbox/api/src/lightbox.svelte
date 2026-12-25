<script lang="ts" generics="Item extends LightboxItem">
	import { untrack } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { on } from 'svelte/events';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fade } from 'svelte/transition';

	import type {
		LightboxItem,
		LightboxLabels,
		LightboxProps,
	} from './component';
	import Picture from './picture.svelte';
	import Strip from './strip.svelte';
	import type { Zoom } from './zoom.svelte';

	const LABELS: LightboxLabels = {
		viewer: 'Viewer',
		close: 'Close',
		previous: 'Previous',
		next: 'Next',
		failed: 'This picture cannot be shown.',
	};
	const OWN_PARTS =
		'[data-lightbox=bar], [data-lightbox=stage], [data-lightbox=strip]';
	const FADE_MS = 160;
	/** Items that follow each other sooner than this change at once: fading, they would pile up. */
	const HURRY_MS = 250;
	const KEY_ZOOM = 1.5;
	/** What takes the arrow keys, Home, End and + for itself. */
	const USES_KEYS =
		'input, textarea, select, audio, video, [contenteditable], [role=slider]';

	let {
		items,
		shown,
		onshow,
		children,
		bar,
		thumbnail,
		hasStrip = true,
		thumbSize = 64,
		isEnlarged = false,
		maxZoom = 8,
		labels,
		classes = {},
	}: LightboxProps<Item> = $props();

	let root = $state<HTMLDialogElement>();
	let stageWidth = $state(0);
	let stageHeight = $state(0);
	let isHurried = $state(false);
	let changedAt = 0;
	/** That of the last picture, which an item without one leaves here. */
	let zoom: Zoom | null = null;
	let last: Item | undefined;

	const index = $derived(items.findIndex(({ key }) => key === shown));
	const item = $derived(items[index]);
	/** The shown item, and on closing the last one, as the viewer is still there while it fades. */
	const current = $derived.by(() => (last = item ?? last));
	const currentKey = $derived(current?.key);
	/** Another one at each change, so that an item gone back to while it leaves begins anew. */
	const visit = $derived(visitOf(currentKey));
	const text = $derived({ ...LABELS, ...labels });
	const fadeMs = $derived(prefersReducedMotion.current ? 0 : FADE_MS);
	const slideMs = $derived(isHurried ? 0 : fadeMs);

	$effect(() => {
		if (!item) return;
		for (const { src } of [itemAt(index + 1), itemAt(index - 1)])
			if (src) preload(src);
	});

	/** Its item changes with the list, and stays as it was once another one is shown. */
	function visitOf(key: Item['key'] | undefined): { readonly item: Item } {
		let own = untrack(() => current);
		return {
			get item() {
				if (current?.key === key) own = current;
				return own!;
			},
		};
	}

	function preload(src: string): void {
		const image = new Image();
		image.src = src;
		// One that cannot be read says so when it is shown.
		image.decode().catch(() => {});
	}

	/** Past either end it goes on at the other. */
	function itemAt(place: number): Item {
		return items[(place + items.length) % items.length]!;
	}

	function show({ key }: Item): void {
		if (key === shown) return;
		const now = performance.now();
		isHurried = now - changedAt < HURRY_MS;
		changedAt = now;
		onshow(key);
	}

	function close(): void {
		onshow(null);
	}

	const openAsModal: Attachment<HTMLDialogElement> = dialog => {
		const opener = document.activeElement;
		dialog.showModal();
		dialog.focus();
		const removers = [
			on(dialog, 'keydown', onkeydown),
			on(document, 'keydown', onUnfocusedKey, { capture: true }),
		];
		return () => {
			for (const remove of removers) remove();
			if (opener instanceof HTMLElement)
				opener.focus({ preventScroll: true });
		};
	};

	/** A key pressed while nothing has the focus, as when what had it is gone. */
	function onUnfocusedKey(event: KeyboardEvent): void {
		if (item && event.target === document.body) onkeydown(event);
	}

	/** Whether it is a part of the viewer, and not a menu or a question the app has put into it. */
	function isOwn(target: EventTarget | null): boolean {
		return (
			target === root || (target as Element).closest(OWN_PARTS) !== null
		);
	}

	function onkeydown(event: KeyboardEvent): void {
		if (event.target !== document.body && !isOwn(event.target)) return;
		if (event.ctrlKey || event.altKey || event.metaKey) return;
		// The page's own shortcuts are for what lies behind.
		event.stopPropagation();
		if (event.defaultPrevented) return;
		const usesKeys = (event.target as Element).closest(USES_KEYS) !== null;
		if (usesKeys && event.key !== 'Escape') return;
		const action = actionOf(event.key);
		if (!action) return;
		event.preventDefault();
		action();
	}

	function actionOf(key: string): (() => void) | undefined {
		switch (key) {
			case 'Escape':
				return close;
			case 'ArrowLeft':
				return () => show(itemAt(index - 1));
			case 'ArrowRight':
				return () => show(itemAt(index + 1));
			case 'Home':
				return () => show(itemAt(0));
			case 'End':
				return () => show(itemAt(-1));
			case '+':
			case '=':
				return () => zoom?.by(KEY_ZOOM);
			case '-':
				return () => zoom?.by(1 / KEY_ZOOM);
			case '0':
				return () => zoom?.reset();
			default:
				return undefined;
		}
	}

	/** Closes on a click beside the item, and not on a drag that ends there. */
	const closeBeside: Attachment<HTMLElement> = slide => {
		let isPressed = false;
		const removers = [
			on(slide, 'pointerdown', ({ target }) => {
				isPressed = target === slide;
			}),
			on(slide, 'click', ({ target }) => {
				if (isPressed && target === slide) close();
			}),
		];
		return () => {
			for (const remove of removers) remove();
		};
	};

	/** The page behind is not to scroll. */
	function keepWheel(event: WheelEvent): void {
		const isInContent = (event.target as Element).closest(
			'[data-lightbox=content]',
		);
		if (isOwn(event.target) && !isInContent) event.preventDefault();
	}
</script>

{#snippet arrow(label: string, path: string, step: 1 | -1)}
	<button
		type="button"
		data-lightbox="arrow"
		data-side={step === 1 ? 'right' : 'left'}
		aria-label={label}
		class={classes.arrow}
		onclick={() => show(itemAt(index + step))}
	>
		<svg viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>
	</button>
{/snippet}

{#if item}
	<dialog
		bind:this={root}
		data-lightbox="root"
		aria-label={text.viewer}
		class={classes.root}
		onwheel={keepWheel}
		oncancel={event => event.preventDefault()}
		transition:fade={{ duration: fadeMs }}
		{@attach openAsModal}
	>
		<div data-lightbox="bar" class={classes.bar}>
			{#if items.length > 1}
				<span data-lightbox="count" class={classes.count}>
					{index + 1} / {items.length}
				</span>
			{/if}
			{@render bar?.(current!)}
			<button
				type="button"
				data-lightbox="close"
				aria-label={text.close}
				class={classes.close}
				onclick={close}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<path d="M6 6l12 12M18 6L6 18" />
				</svg>
			</button>
		</div>
		<div
			bind:clientWidth={stageWidth}
			bind:clientHeight={stageHeight}
			data-lightbox="stage"
			class={classes.stage}
		>
			{#if stageWidth && stageHeight}
				{#each [visit] as own (own)}
					<div
						data-lightbox="slide"
						in:fade={{ duration: slideMs }}
						out:fade={{ duration: slideMs, delay: slideMs / 2 }}
						{@attach closeBeside}
					>
						{#if own.item.src !== undefined}
							{#key own.item.src}
								<Picture
									item={{ ...own.item, src: own.item.src }}
									stage={{
										width: stageWidth,
										height: stageHeight,
									}}
									{isEnlarged}
									{maxZoom}
									failedText={text.failed}
									{classes}
									oncreate={created => (zoom = created)}
									onswipe={step => show(itemAt(index + step))}
								/>
							{/key}
						{:else}
							<div
								data-lightbox="content"
								class={classes.content}
							>
								{@render children?.(own.item)}
							</div>
						{/if}
					</div>
				{/each}
			{/if}
			{#if items.length > 1}
				{@render arrow(text.previous, 'M15 5l-7 7 7 7', -1)}
				{@render arrow(text.next, 'M9 5l7 7-7 7', 1)}
			{/if}
		</div>
		{#if hasStrip && items.length > 1}
			<Strip
				{items}
				{index}
				size={thumbSize}
				{classes}
				children={thumbnail}
				onpick={show}
			/>
		{/if}
	</dialog>
{/if}

<style>
	/* Tailwind's own order, so its utilities win here whichever stylesheet loads first. */
	@layer theme, base, components, utilities;

	@layer components {
		[data-lightbox='root'] {
			box-sizing: border-box;
			position: fixed;
			inset: 0;
			display: flex;
			flex-direction: column;
			width: 100%;
			max-width: none;
			height: 100%;
			max-height: none;
			margin: 0;
			padding: 0;
			border: 0;
			outline: none;
			overflow: hidden;
			background: #0e0e11;
			color: #ececf1;
			-webkit-user-select: none;
			user-select: none;
		}

		[data-lightbox='root']::backdrop {
			background: none;
		}

		[data-lightbox='bar'] {
			display: flex;
			flex: none;
			align-items: center;
			gap: 12px;
			box-sizing: border-box;
			height: 48px;
			padding: 0 8px 0 16px;
		}

		[data-lightbox='count'] {
			color: color-mix(in srgb, currentColor 65%, transparent);
			font-size: 13px;
			font-variant-numeric: tabular-nums;
		}

		[data-lightbox='close'],
		[data-lightbox='arrow'] {
			display: grid;
			place-items: center;
			margin: 0;
			padding: 0;
			border: 0;
			color: inherit;
			transition: background-color 120ms;
		}

		[data-lightbox='close'] {
			width: 34px;
			height: 34px;
			margin-left: auto;
			border-radius: 8px;
			background: none;
		}

		[data-lightbox='close']:hover {
			background: color-mix(in srgb, currentColor 12%, transparent);
		}

		[data-lightbox='arrow'] {
			position: absolute;
			top: 50%;
			width: 44px;
			height: 44px;
			margin-top: -22px;
			border-radius: 9999px;
			background: rgb(14 14 17 / 0.55);
		}

		[data-lightbox='arrow']:hover {
			background: rgb(14 14 17 / 0.85);
		}

		[data-side='left'] {
			left: 12px;
		}

		[data-side='right'] {
			right: 12px;
		}

		svg {
			width: 22px;
			height: 22px;
			fill: none;
			stroke: currentColor;
			stroke-width: 1.75;
			stroke-linecap: round;
			stroke-linejoin: round;
		}

		[data-lightbox='stage'] {
			position: relative;
			flex: 1;
			min-height: 0;
			overflow: hidden;
		}

		[data-lightbox='slide'] {
			position: absolute;
			inset: 0;
			display: grid;
			grid-template: minmax(0, 1fr) / minmax(0, 1fr);
			place-items: center;
		}

		[data-lightbox='content'] {
			box-sizing: border-box;
			max-width: 100%;
			max-height: 100%;
			padding: 0 72px;
			overflow: auto;
			overscroll-behavior: contain;
			-webkit-user-select: text;
			user-select: text;
		}
	}
</style>

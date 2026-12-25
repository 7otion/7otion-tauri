<script lang="ts" generics="Value extends string">
	import { hslToHex } from './color';
	import type { ColorPickerLabels, ColorPickerProps } from './component';
	import { CustomColor } from './custom-color.svelte';
	import { type ColorPreset, DEFAULT_PRESETS } from './presets';

	const LABELS: ColorPickerLabels = {
		custom: 'Custom',
		hex: 'Hex',
		hue: 'Hue',
		lightness: 'Lightness',
		lightened: 'Lightened so it stays readable on the dark background.',
	};
	const MAX_LIGHTNESS = 0.95;
	/** The lightness below which a color goes to black, and above which to white. */
	const FULL_COLOR = 0.5;
	const HUE_TRACK = `linear-gradient(90deg, ${[0, 60, 120, 180, 240, 300, 360]
		.map(hue => `hsl(${hue} 70% 60%)`)
		.join(', ')})`;

	let {
		color,
		onpick,
		presets = DEFAULT_PRESETS as readonly ColorPreset<Value>[],
		size = 14,
		columns = 10,
		minLightness = 0.55,
		labels,
		classes = {},
	}: ColorPickerProps<Value> = $props();

	const custom = new CustomColor({
		color: () => color,
		isPreset: value => presets.some(preset => preset.value === value),
		minLightness: () => minLightness,
		pick: hex => onpick(hex),
	});

	let hexText = $derived<string>(custom.hex);
	const text = $derived({ ...LABELS, ...labels });
	const lightnessTrack = $derived.by(() => {
		const range = MAX_LIGHTNESS - minLightness;
		const stops = [minLightness, FULL_COLOR, MAX_LIGHTNESS]
			.filter(lightness => lightness >= minLightness)
			.map(lightness => {
				const hex = hslToHex({ ...custom.hsl, lightness });
				return `${hex} ${((lightness - minLightness) / range) * 100}%`;
			});
		return `linear-gradient(90deg, ${stops.join(', ')})`;
	});

	function pickPreset(value: Value): void {
		custom.close();
		if (value !== color) onpick(value);
	}

	function commitHex(): void {
		if (!custom.type(hexText)) hexText = custom.hex;
	}

	function confirmHex(): void {
		if (!custom.confirm(hexText)) hexText = custom.hex;
	}
</script>

{#snippet dot(shown: string)}
	<span
		data-color-picker="dot"
		class={classes.dot}
		style:background-color={shown}
	></span>
{/snippet}

<div
	data-color-picker="root"
	class={classes.root}
	style:--color-picker-size="{size}px"
	style:--color-picker-columns={columns}
	style:--color-picker-custom={custom.hex}
>
	<div data-color-picker="presets" class={classes.presets}>
		{#each presets as preset (preset.value)}
			<button
				type="button"
				data-color-picker="preset"
				aria-label={preset.label}
				aria-pressed={!custom.isPicked && preset.value === color}
				class={classes.preset}
				onclick={() => pickPreset(preset.value)}
			>
				{@render dot(preset.color ?? preset.value)}
			</button>
		{/each}
		<button
			type="button"
			data-color-picker="custom"
			aria-label={text.custom}
			aria-pressed={custom.isPicked}
			aria-expanded={custom.isOpen}
			class={classes.custom}
			onclick={() => custom.open()}
		>
			{#if custom.isOpen}
				{@render dot(custom.hex)}
			{:else}
				<svg
					data-color-picker="plus"
					class={classes.plus}
					viewBox="0 0 16 16"
					aria-hidden="true"
				>
					<path d="M8 3v10M3 8h10" />
				</svg>
			{/if}
		</button>
	</div>
	{#if custom.isOpen}
		<div data-color-picker="controls" class={classes.controls}>
			<span data-color-picker="label" class={classes.label}>
				{text.hex}
			</span>
			<input
				data-color-picker="input"
				bind:value={hexText}
				aria-label={text.hex}
				class={classes.input}
				spellcheck="false"
				autocomplete="off"
				onblur={commitHex}
				onkeydown={event => {
					if (event.key !== 'Enter') return;
					event.preventDefault();
					confirmHex();
				}}
			/>
			<span data-color-picker="label" class={classes.label}>
				{text.hue}
			</span>
			<input
				data-color-picker="slider"
				type="range"
				min={0}
				max={360}
				value={custom.hsl.hue}
				aria-label={text.hue}
				class={classes.slider}
				style:--color-picker-track={HUE_TRACK}
				oninput={event =>
					custom.setHue(event.currentTarget.valueAsNumber)}
				onchange={() => custom.commit()}
			/>
			<span data-color-picker="label" class={classes.label}>
				{text.lightness}
			</span>
			<input
				data-color-picker="slider"
				type="range"
				min={Math.round(minLightness * 100)}
				max={MAX_LIGHTNESS * 100}
				value={custom.hsl.lightness * 100}
				aria-label={text.lightness}
				class={classes.slider}
				style:--color-picker-track={lightnessTrack}
				oninput={event =>
					custom.setLightness(
						event.currentTarget.valueAsNumber / 100,
					)}
				onchange={() => custom.commit()}
			/>
		</div>
		{#if custom.wasLightened}
			<p data-color-picker="note" class={classes.note}>
				{text.lightened}
			</p>
		{/if}
	{/if}
</div>

<style>
	/* Tailwind's own order, so its utilities win here whichever stylesheet loads first. */
	@layer theme, base, components, utilities;

	@layer components {
		[data-color-picker='root'] {
			display: flex;
			flex-direction: column;
			gap: 12px;
		}

		[data-color-picker='presets'] {
			display: grid;
			grid-template-columns: repeat(var(--color-picker-columns), 1fr);
			gap: 4px;
			width: calc(
				var(--color-picker-columns) * (var(--color-picker-size) + 25px)
			);
			max-width: 100%;
		}

		[data-color-picker='preset'],
		[data-color-picker='custom'] {
			display: grid;
			place-items: center;
			width: 100%;
			aspect-ratio: 1;
			margin: 0;
			padding: 0;
			border: 0;
			border-radius: 9999px;
			background: none;
			color: inherit;
		}

		[data-color-picker='preset']:hover,
		[data-color-picker='custom']:hover {
			background: color-mix(in srgb, currentColor 7.5%, transparent);
		}

		[data-color-picker='preset'][aria-pressed='true'],
		[data-color-picker='custom'][aria-pressed='true'] {
			background: color-mix(in srgb, currentColor 11%, transparent);
		}

		[data-color-picker='dot'] {
			width: var(--color-picker-size);
			height: var(--color-picker-size);
			border-radius: 9999px;
		}

		[data-color-picker='plus'] {
			width: calc(var(--color-picker-size) + 2px);
			height: calc(var(--color-picker-size) + 2px);
			fill: none;
			stroke: currentColor;
			stroke-width: 1.35;
			stroke-linecap: round;
			opacity: 0.52;
		}

		[data-color-picker='controls'] {
			display: grid;
			grid-template-columns: 72px minmax(0, 1fr);
			align-items: center;
			gap: 8px 12px;
			font-size: 13px;
			line-height: 1.43;
		}

		[data-color-picker='label'],
		[data-color-picker='note'] {
			color: color-mix(in srgb, currentColor 52%, transparent);
		}

		[data-color-picker='input'] {
			box-sizing: border-box;
			width: 112px;
			height: 28px;
			margin: 0;
			padding: 3px 11px;
			border: 1px solid var(--color-picker-custom);
			border-radius: 6px;
			background: color-mix(in srgb, currentColor 4.5%, transparent);
			color: inherit;
			font-family: Consolas, 'Cascadia Mono', monospace;
			font-size: 14px;
			transition: background-color 120ms;
		}

		[data-color-picker='input']:focus-visible {
			background: color-mix(in srgb, currentColor 7.5%, transparent);
		}

		[data-color-picker='slider'] {
			appearance: none;
			width: 100%;
			height: 14px;
			margin: 0;
			background: none;
		}

		[data-color-picker='slider']::-webkit-slider-runnable-track {
			height: 8px;
			border-radius: 9999px;
			background: var(--color-picker-track);
		}

		[data-color-picker='slider']::-moz-range-track {
			height: 8px;
			border-radius: 9999px;
			background: var(--color-picker-track);
		}

		[data-color-picker='slider']::-webkit-slider-thumb {
			appearance: none;
			width: 14px;
			height: 14px;
			margin-top: -3px;
			border-radius: 9999px;
			background: var(--color-picker-custom);
			box-shadow: 0 1px 2px rgb(0 0 0 / 0.4);
		}

		[data-color-picker='slider']::-moz-range-thumb {
			width: 14px;
			height: 14px;
			border: 0;
			border-radius: 9999px;
			background: var(--color-picker-custom);
			box-shadow: 0 1px 2px rgb(0 0 0 / 0.4);
		}

		[data-color-picker='note'] {
			margin: 0;
			font-size: 12px;
			line-height: 1.33;
		}
	}
</style>

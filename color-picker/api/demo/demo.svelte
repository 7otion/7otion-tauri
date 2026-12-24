<script lang="ts">
	import {
		ColorPicker,
		type ColorPreset,
		DEFAULT_PRESETS,
	} from '@7otion-tauri/color-picker';

	const EIGHT = DEFAULT_PRESETS.slice(0, 8);
	const PAINTS: ColorPreset[] = [
		{ value: '#1c1c1c', label: 'Ink' },
		{ value: '#c0392b', label: 'Brick' },
		{ value: '#d68910', label: 'Ochre' },
		{ value: '#1e8449', label: 'Pine' },
		{ value: '#1f618d', label: 'Denim' },
		{ value: '#6c3483', label: 'Plum' },
		{ value: '#a04000', label: 'Rust' },
	];

	let color = $state('#ff4d94');
	let size = $state(14);
	let columns = $state(10);
	let count = $state(DEFAULT_PRESETS.length);
	let small = $state('#4fdcae');
	let big = $state('#f0c35e');
	let paint = $state('#1f618d');
	let plain = $state('#6cb8ff');
</script>

<main>
	<section class="wide">
		<h2>Try it</h2>
		<p>Picked: <code>{color}</code></p>
		<div class="try">
			<div class="settings">
				<label>
					size <output>{size}</output>
					<input type="range" min="8" max="48" bind:value={size} />
				</label>
				<label>
					columns <output>{columns}</output>
					<input type="range" min="1" max="10" bind:value={columns} />
				</label>
				<label>
					presets <output>{count}</output>
					<input
						type="range"
						min="1"
						max={DEFAULT_PRESETS.length}
						bind:value={count}
					/>
				</label>
			</div>
			<ColorPicker
				{color}
				onpick={picked => (color = picked)}
				presets={DEFAULT_PRESETS.slice(0, count)}
				{size}
				{columns}
			/>
		</div>
	</section>

	<section>
		<h2>As it comes</h2>
		<p>No options. Its width is what the popover gives it.</p>
		<div class="popover">
			<ColorPicker color={plain} onpick={picked => (plain = picked)} />
		</div>
	</section>

	<section>
		<h2>3 × 3</h2>
		<p>Eight colors and the custom one, <code>{'columns={3}'}</code>.</p>
		<ColorPicker
			color={small}
			onpick={picked => (small = picked)}
			presets={EIGHT}
			columns={3}
		/>
	</section>

	<section>
		<h2>Big dots</h2>
		<p><code>{'size={32} columns={5}'}</code></p>
		<ColorPicker
			color={big}
			onpick={picked => (big = picked)}
			size={32}
			columns={5}
		/>
	</section>

	<section class="paper">
		<h2>Another look</h2>
		<p>Its own colors, any lightness, and a class for each part.</p>
		<ColorPicker
			color={paint}
			onpick={picked => (paint = picked)}
			presets={PAINTS}
			size={30}
			columns={4}
			minLightness={0}
			classes={{
				presets: 'paint-grid',
				preset: 'paint',
				custom: 'paint',
				dot: 'paint-dot',
				label: 'paint-label',
				input: 'paint-input',
				slider: 'paint-slider',
			}}
		/>
	</section>
</main>

<style>
	:global(body) {
		margin: 0;
		background: #111013;
		color: #f3eff2;
		font:
			14px/1.45 'Segoe UI',
			system-ui,
			sans-serif;
	}
	main {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 340px));
		justify-content: center;
		align-items: start;
		gap: 24px;
		padding: 32px 24px;
	}
	section {
		padding: 20px;
		border-radius: 12px;
		background: #18161a;
	}
	.wide {
		grid-column: 1 / -1;
	}
	h2 {
		margin: 0;
		font-size: 17px;
	}
	p {
		margin: 4px 0 16px;
		color: #bab3b9;
	}
	.try {
		display: grid;
		grid-template-columns: 200px minmax(0, 1fr);
		gap: 32px;
		min-height: 230px;
	}
	.settings {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.settings label {
		display: grid;
		grid-template-columns: 1fr auto;
		row-gap: 4px;
	}
	.settings input {
		grid-column: 1 / -1;
		width: 100%;
		margin: 0;
		accent-color: #ff4d94;
	}
	.popover {
		width: 272px;
	}
	.paper {
		background: #f4efe6;
		color: #2b2622;
	}
	.paper p {
		color: #6d645b;
	}
	.paper :global {
		.paint-grid {
			gap: 0;
			width: max-content;
			border: 1px solid #2b2622;
		}
		.paint {
			width: 46px;
			border-radius: 0;
		}
		.paint[aria-pressed='true'] {
			background: #2b2622;
			color: #f4efe6;
		}
		.paint-dot {
			border-radius: 4px;
			transform: rotate(45deg) scale(0.75);
		}
		.paint-label {
			color: #6d645b;
			font-style: italic;
		}
		.paint-input {
			border: 1px solid #2b2622;
			border-radius: 0;
			background: white;
		}
		.paint-slider::-webkit-slider-runnable-track {
			border-radius: 0;
		}
		.paint-slider::-webkit-slider-thumb {
			width: 8px;
			height: 18px;
			margin-top: -5px;
			border: 2px solid #2b2622;
			border-radius: 0;
		}
	}
</style>

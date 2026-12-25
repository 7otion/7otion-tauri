<script lang="ts">
	import { Lightbox } from '@7otion-tauri/lightbox';

	import Clock from './clock.svelte';
	import Gallery from './gallery.svelte';
	import {
		type DemoItem,
		paintMany,
		paintScenes,
		paintSprite,
	} from './pictures';

	type Key = DemoItem['key'];

	const MANY = paintMany(3000);
	const CLOCK: DemoItem = { key: 'clock', name: 'A component' };
	const BROKEN: DemoItem = {
		key: 'broken',
		name: 'A broken file',
		src: 'data:image/png;base64,AAAA',
	};

	let mixed = $state.raw<DemoItem[]>([]);
	let sprites = $state.raw<DemoItem[]>([]);
	let own = $state.raw<DemoItem[]>([]);
	let shown = $state<Key | null>(null);
	let shownOfMany = $state<Key | null>(null);
	let shownSprite = $state<Key | null>(null);
	let shownOwn = $state<Key | null>(null);
	let hasStrip = $state(true);
	let isEnlarged = $state(false);
	let removed = $state.raw<Key[]>([]);
	const kept = $derived(mixed.filter(({ key }) => !removed.includes(key)));

	void paintScenes().then(async scenes => {
		const sprite = await paintSprite();
		mixed = [
			...scenes.slice(0, 3),
			CLOCK,
			...scenes.slice(3),
			sprite,
			BROKEN,
		];
		sprites = [sprite, scenes[5]!];
	});

	function readFiles(files: FileList): void {
		own = [...files].map((file, place) => ({
			key: place,
			name: file.name,
			alt: file.name,
			src: URL.createObjectURL(file),
		}));
	}

	function remove(key: Key): void {
		const place = kept.findIndex(item => item.key === key);
		shown = (kept[place + 1] ?? kept[place - 1])?.key ?? null;
		removed = [...removed, key];
	}
</script>

<main>
	<section class="wide">
		<h2>Pictures and a component</h2>
		<p>
			Click one. Then: wheel or click to zoom, drag to move, ← → to go on,
			Esc or a click beside it to close.
		</p>
		<div class="settings">
			<label>
				<input type="checkbox" bind:checked={hasStrip} /> strip
			</label>
			<label>
				<input type="checkbox" bind:checked={isEnlarged} /> small pictures
				fill the window
			</label>
		</div>
		<Gallery items={kept} onopen={key => (shown = key)} />
	</section>

	<section>
		<h2>Your own</h2>
		<p>Choose some of your pictures. They stay on this page.</p>
		<input
			type="file"
			accept="image/*"
			multiple
			onchange={event => readFiles(event.currentTarget.files!)}
		/>
		<Gallery items={own} onopen={key => (shownOwn = key)} />
	</section>

	<section>
		<h2>3,000 pictures</h2>
		<p>Hold → or scroll over the strip.</p>
		<button onclick={() => (shownOfMany = 0)}>From the first</button>
		<button onclick={() => (shownOfMany = 1500)}>From the middle</button>
	</section>

	<section class="paper wide">
		<h2>Another look</h2>
		<p>A light one, for pixel art, with round thumbnails.</p>
		<Gallery items={sprites} onopen={key => (shownSprite = key)} />
	</section>
</main>

<Lightbox
	items={kept}
	{shown}
	onshow={key => (shown = key)}
	{hasStrip}
	{isEnlarged}
>
	{#snippet children()}
		<Clock />
	{/snippet}
	{#snippet bar(item)}
		<span>{item.name}</span>
		<button class="remove" onclick={() => remove(item.key)}>Remove</button>
	{/snippet}
	{#snippet thumbnail()}
		<span class="mark">◷</span>
	{/snippet}
</Lightbox>

<Lightbox items={own} shown={shownOwn} onshow={key => (shownOwn = key)} />

<Lightbox
	items={MANY}
	shown={shownOfMany}
	onshow={key => (shownOfMany = key)}
/>

<Lightbox
	items={sprites}
	shown={shownSprite}
	onshow={key => (shownSprite = key)}
	isEnlarged
	maxZoom={60}
	thumbSize={48}
	classes={{
		root: 'paper-viewer',
		arrow: 'paper-arrow',
		picture: 'paper-picture',
		thumb: 'paper-thumb',
	}}
/>

<style>
	:global(body) {
		margin: 0;
		background: #131316;
		color: #e6e6ea;
		font:
			14px/1.45 'Segoe UI',
			system-ui,
			sans-serif;
	}
	main {
		box-sizing: border-box;
		height: 100vh;
		overflow: auto;
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 420px));
		justify-content: center;
		align-items: start;
		gap: 24px;
		padding: 32px 24px;
	}
	section {
		padding: 20px;
		border-radius: 12px;
		background: #1b1a1f;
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
		color: #b4b0bd;
	}
	.settings {
		display: flex;
		gap: 20px;
		margin-bottom: 14px;
	}
	section > button,
	.remove {
		padding: 5px 12px;
		border: 0;
		border-radius: 6px;
		background: rgb(255 255 255 / 0.12);
		color: inherit;
		font: inherit;
	}
	section > button:hover,
	.remove:hover {
		background: rgb(255 255 255 / 0.2);
	}
	section > input {
		margin-bottom: 14px;
	}
	.mark {
		font-size: 26px;
	}
	.paper {
		background: #f4efe6;
		color: #2b2622;
	}
	.paper p {
		color: #6d645b;
	}
	:global {
		.paper-viewer {
			background: #f4efe6;
			color: #2b2622;
		}
		.paper-arrow {
			background: #e3dccf;
		}
		.paper-arrow:hover {
			background: #d6cdbc;
		}
		.paper-picture {
			image-rendering: pixelated;
		}
		.paper-thumb {
			border-radius: 9999px;
		}
	}
</style>

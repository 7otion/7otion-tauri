<script lang="ts">
	import type { Landing, Movement } from '@7otion-tauri/drag';

	import Box from './box.svelte';

	let { movement }: { movement: Movement } = $props();

	let landing = $state<Landing>('gap');
	let boxes = $state.raw([
		{
			name: 'To do',
			cards: [
				'Letter to the harbor master',
				'Who lit the lamp, and why nobody in the village speaks of it any more',
				'The last bus',
				'Rain on the first day',
			],
		},
		{ name: 'Writing', cards: ['Childhood', 'The empty house by the sea'] },
		{
			name: 'Done',
			cards: ['A name for the dog', 'Opening line', 'Map of the town'],
		},
	]);

	function change(name: string, cards: string[]): void {
		boxes = boxes.map(box => (box.name === name ? { name, cards } : box));
	}

	function take(name: string, taken: readonly string[], index: number): void {
		boxes = boxes.map(box => {
			if (box.name !== name) {
				const cards = box.cards.filter(card => !taken.includes(card));
				return { ...box, cards };
			}
			const cards = [...box.cards];
			cards.splice(index, 0, ...taken);
			return { name, cards };
		});
	}
</script>

<fieldset>
	<legend>Over another box</legend>
	<label>
		<input type="radio" value="gap" bind:group={landing} /> make room
	</label>
	<label>
		<input type="radio" value="line" bind:group={landing} /> line
	</label>
</fieldset>

<div class="boxes" class:side-by-side={movement === 'free'}>
	{#key landing}
		{#each boxes as { name, cards } (name)}
			<Box
				{name}
				{cards}
				{movement}
				{landing}
				onchange={changed => change(name, changed)}
				ontake={(taken, index) => take(name, taken, index)}
				isOurs={card => boxes.some(box => box.cards.includes(card))}
			/>
		{/each}
	{/key}
</div>

<style>
	fieldset {
		display: flex;
		gap: 16px;
		margin: 0 0 16px;
		padding: 0;
		border: 0;
	}
	legend {
		float: left;
		padding: 0;
		color: #9a9aa6;
	}
	.boxes {
		display: grid;
		gap: 28px;
	}
	.side-by-side {
		grid-template-columns: repeat(3, 1fr);
		align-items: start;
	}
</style>

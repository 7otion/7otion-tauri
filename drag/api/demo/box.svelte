<script lang="ts">
	import {
		DragGhost,
		DragList,
		DropLine,
		type Landing,
		type Movement,
	} from '@7otion-tauri/drag';
	import { untrack } from 'svelte';

	type Props = {
		name: string;
		cards: readonly string[];
		movement: Movement;
		landing: Landing;
		onchange: (cards: string[]) => void;
		/** Puts cards of another box in here. */
		ontake: (cards: readonly string[], index: number) => void;
		/** Whether a card is of the same board. */
		isOurs: (card: string) => boolean;
	};

	let { name, cards, movement, landing, onchange, ontake, isOurs }: Props =
		$props();

	let area = $state<HTMLElement | null>(null);

	const list = new DragList<string>({
		keys: () => cards,
		...untrack(() => ({ movement, landing })),
		reorder: keys => onchange(keys),
		accepts: drag => isOurs(drag.grabbed),
		insert: (drag, index) => {
			ontake(drag.keys, index);
			return true;
		},
		dropArea: () => area,
	});
</script>

{#snippet content(card: string)}
	<span data-drag-handle>⠿</span>
	{card}
{/snippet}

<div class="box" bind:this={area}>
	<h3>{name}</h3>
	<ul {@attach list.attach}>
		{#each cards as card (card)}
			<li data-drag-key={card} class="row">
				{@render content(card)}
			</li>
		{/each}
	</ul>
</div>
<DragGhost {list}>
	{#snippet children(card)}
		<div class="row lifted" style:height="100%">
			{@render content(card)}
		</div>
	{/snippet}
</DragGhost>
<DropLine {list} class="line" />

<style>
	.box {
		padding: 10px;
		border-radius: 10px;
		background: #19191e;
	}
	h3 {
		margin: 0 0 8px;
		color: #9a9aa6;
		font-size: 13px;
		font-weight: 600;
	}
	ul {
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-height: 40px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		padding-block: 10px;
	}
</style>

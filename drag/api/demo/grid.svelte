<script lang="ts">
	import { DragList } from '@7otion-tauri/drag';
	import { SvelteSet } from 'svelte/reactivity';

	const HUE_STEP = 47;

	type Props = {
		count: number;
		/** Fills columns from top to bottom and scrolls sideways, instead of filling rows and scrolling down. */
		isSideways?: boolean;
		makeRoom?: 'on-the-way' | 'in-order';
	};

	let { count, isSideways = false, makeRoom }: Props = $props();

	// svelte-ignore state_referenced_locally
	let numbers = $state.raw(Array.from({ length: count }, (_, at) => at + 1));
	const selected = new SvelteSet<number>();

	const grid = new DragList<number>({
		layout: 'grid',
		// svelte-ignore state_referenced_locally
		makeRoom,
		keys: () => numbers,
		reorder: order => (numbers = order),
		carried: number => (selected.has(number) ? [...selected] : [number]),
	});

	function select(event: MouseEvent, number: number): void {
		if (!event.ctrlKey) selected.clear();
		if (!selected.delete(number)) selected.add(number);
	}
</script>

<div class={isSideways ? 'sideways' : 'down'}>
	<ul {@attach grid.attach}>
		{#each numbers as number (number)}
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
			<li
				data-drag-key={number}
				class={{
					lifted: grid.isLifted(number),
					selected: selected.has(number),
				}}
				style:background="oklch(0.42 0.07 {number * HUE_STEP})"
				onclick={event => select(event, number)}
			>
				{number}
			</li>
		{/each}
	</ul>
</div>

<style>
	ul {
		display: grid;
		gap: 10px;
		margin: 0;
		padding: 4px;
		list-style: none;
	}
	li {
		display: grid;
		place-items: center;
		height: 120px;
		border-radius: 8px;
		cursor: grab;
		font-size: 24px;
		user-select: none;
	}
	.down {
		height: 400px;
		overflow-y: auto;
	}
	.down ul {
		grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
	}
	.sideways {
		overflow-x: auto;
	}
	.sideways ul {
		grid-template-rows: repeat(2, auto);
		grid-auto-columns: 96px;
		grid-auto-flow: column;
		width: max-content;
	}
	.lifted {
		box-shadow: 0 8px 24px rgb(0 0 0 / 0.6);
	}
	.selected {
		outline: 2px solid #d86aa0;
	}
</style>

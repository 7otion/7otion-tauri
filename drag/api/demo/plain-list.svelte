<script lang="ts">
	import { DragList } from '@7otion-tauri/drag';
	import { SvelteSet } from 'svelte/reactivity';

	const SAVE_MS = 40;

	let items = $state.raw(
		Array.from({ length: 14 }, (_, index) => ({
			id: `row-${index + 1}`,
			height: index % 4 === 2 ? 64 : 40,
		})),
	);
	const selected = new SvelteSet<string>();

	const list = new DragList<string>({
		keys: () => items.map(item => item.id),
		reorder: save,
		carried: id => (selected.has(id) ? [...selected] : [id]),
	});

	async function save(ids: string[]): Promise<void> {
		await new Promise(resolve => setTimeout(resolve, SAVE_MS));
		items = ids.flatMap(id => items.find(item => item.id === id) ?? []);
	}

	function select(event: MouseEvent, id: string): void {
		if (!event.ctrlKey) selected.clear();
		if (!selected.delete(id)) selected.add(id);
	}
</script>

<div class="scroller">
	<ul {@attach list.attach}>
		{#each items as item (item.id)}
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
			<li
				data-drag-key={item.id}
				class={[
					'row',
					list.isLifted(item.id) && 'lifted',
					selected.has(item.id) && 'selected',
				]}
				style:height="{item.height}px"
				onclick={event => select(event, item.id)}
			>
				<span data-drag-handle>⠿</span>
				{item.id}
			</li>
		{/each}
	</ul>
</div>

<style>
	.scroller {
		height: 420px;
		margin-bottom: 12px;
		overflow-y: auto;
	}
	ul {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 0;
		padding: 8px 0;
		list-style: none;
	}
	.selected {
		outline: 1px solid #d86aa0;
		outline-offset: -1px;
	}
</style>

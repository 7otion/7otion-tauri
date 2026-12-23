<script lang="ts">
	import { DragGhost, DragList, DropLine } from '@7otion-tauri/drag';

	let shelf = $state.raw([
		'Lantern',
		'Rope',
		'Map',
		'Compass',
		'Knife',
		'Tent',
	]);
	let bag = $state.raw(['Water', 'Bread', 'Blanket']);
	let area = $state<HTMLElement | null>(null);

	const source: DragList<string> = new DragList<string>({
		keys: () => shelf,
		accepts: drag => drag.source === target,
		insert: (drag, index) => {
			const items = drag.keys as string[];
			bag = bag.filter(item => !items.includes(item));
			shelf = [...shelf.slice(0, index), ...items, ...shelf.slice(index)];
			return true;
		},
	});
	const target: DragList<string> = new DragList<string>({
		keys: () => bag,
		reorder: keys => (bag = keys),
		accepts: drag => drag.source === source,
		insert: (drag, index) => {
			const items = drag.keys as string[];
			shelf = shelf.filter(item => !items.includes(item));
			bag = [...bag.slice(0, index), ...items, ...bag.slice(index)];
			return true;
		},
		dropArea: () => area,
	});
</script>

<ul {@attach source.attach}>
	{#each shelf as item (item)}
		<li
			data-drag-key={item}
			class="row"
			style:opacity={source.isLifted(item) ? 0.35 : undefined}
		>
			{item}
		</li>
	{/each}
</ul>

<div class="bag" bind:this={area}>
	<ul {@attach target.attach}>
		{#each bag as item (item)}
			<li
				data-drag-key={item}
				class={['row', target.isLifted(item) && 'lifted']}
			>
				<span data-drag-handle>⠿</span>
				{item}
			</li>
		{/each}
	</ul>
</div>

{#each [source, target] as list, index (index)}
	<DragGhost {list}>
		{#snippet children(item, count)}
			<div class="row lifted" style:height="100%">
				{item}{count > 1 ? ` +${count - 1}` : ''}
			</div>
		{/snippet}
	</DragGhost>
	<DropLine {list} class="line" />
{/each}

<style>
	ul {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		height: 36px;
	}
	.bag {
		min-height: 200px;
		margin-top: 16px;
		padding: 12px;
		border: 1px dashed #3a3a44;
		border-radius: 8px;
	}
	:global(.line) {
		height: 2px;
		background: #d86aa0;
	}
</style>

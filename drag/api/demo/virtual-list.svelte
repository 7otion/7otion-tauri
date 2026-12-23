<script lang="ts">
	import { DragList } from '@7otion-tauri/drag';

	const ROW_PX = 36;
	const HEADING_PX = 52;
	const HEADING_EVERY = 10;
	const VIEWPORT_PX = 420;
	const OVERSCAN_PX = 200;

	let keys = $state.raw(Array.from({ length: 3000 }, (_, index) => index));
	let scrollTop = $state(0);

	const isHeading = (key: number) => key % HEADING_EVERY === 0;
	const heightOf = (key: number) => (isHeading(key) ? HEADING_PX : ROW_PX);

	const list = new DragList<number>({
		keys: () => keys,
		reorder: order => (keys = order),
		carried: key => (isHeading(key) ? sectionOf(key) : [key]),
		virtual: { heightOf },
	});

	const placed = $derived.by(() => {
		let top = 0;
		return list.order.map(key => {
			const row = { key, top };
			top += heightOf(key);
			return row;
		});
	});
	const total = $derived(keys.reduce((sum, key) => sum + heightOf(key), 0));
	/** Kept in key order, so no element moves in the document while a row slides. */
	const visible = $derived(
		placed
			.filter(
				row =>
					row.top > scrollTop - OVERSCAN_PX &&
					row.top < scrollTop + VIEWPORT_PX + OVERSCAN_PX,
			)
			.sort((a, b) => a.key - b.key),
	);

	function sectionOf(heading: number): number[] {
		const start = keys.indexOf(heading);
		const next = keys.findIndex((key, at) => at > start && isHeading(key));
		return keys.slice(start, next === -1 ? undefined : next);
	}
</script>

<div
	class="scroller"
	style:height="{VIEWPORT_PX}px"
	onscroll={event => (scrollTop = event.currentTarget.scrollTop)}
>
	<ul {@attach list.attach} style:height="{total}px">
		{#each visible as { key, top } (key)}
			<li
				data-drag-key={key}
				class={[
					'row',
					isHeading(key) && 'heading',
					list.isLifted(key) && 'lifted',
				]}
				style:height="{heightOf(key)}px"
				style:transform="translateY({list.topOf(key) ?? top}px)"
			>
				<span data-drag-handle>⠿</span>
				{isHeading(key)
					? `Section ${key / HEADING_EVERY + 1}`
					: `Row ${key}`}
			</li>
		{/each}
	</ul>
</div>

<style>
	.scroller {
		overflow-y: auto;
	}
	ul {
		position: relative;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		position: absolute;
		inset: 0 0 auto;
		transition: transform 150ms ease-out;
	}
	.lifted {
		z-index: 1;
		transition: none;
	}
	.heading {
		font-weight: 600;
		color: #d86aa0;
	}
</style>

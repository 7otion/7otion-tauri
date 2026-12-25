<script lang="ts">
	import type { DemoItem } from './pictures';

	type Props = {
		items: readonly DemoItem[];
		onopen: (key: DemoItem['key']) => void;
	};

	let { items, onopen }: Props = $props();
</script>

<ul>
	{#each items as item (item.key)}
		<li>
			<button type="button" onclick={() => onopen(item.key)}>
				{#if item.thumb ?? item.src}
					<img src={item.thumb ?? item.src} alt="" />
				{:else}
					<span>◷</span>
				{/if}
				{item.name}
			</button>
		</li>
	{/each}
</ul>

<style>
	ul {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
		gap: 10px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	button {
		display: block;
		width: 100%;
		padding: 0 0 6px;
		border: 0;
		border-radius: 8px;
		overflow: hidden;
		background: rgb(128 128 128 / 0.14);
		color: inherit;
		font: inherit;
		font-size: 12px;
	}
	button:hover {
		background: rgb(128 128 128 / 0.28);
	}
	img,
	span {
		display: grid;
		place-items: center;
		width: 100%;
		height: 88px;
		margin-bottom: 6px;
		object-fit: cover;
		font-size: 34px;
	}
</style>

<script lang="ts">
	import BetweenLists from './between-lists.svelte';
	import Boxes from './boxes.svelte';
	import Grid from './grid.svelte';
	import PlainList from './plain-list.svelte';
	import VirtualList from './virtual-list.svelte';

	let dialog = $state<HTMLDialogElement | null>(null);
</script>

<main>
	<section class="wide">
		<h2>Boxes anywhere</h2>
		<p>
			<code>movement: 'free'</code>. A card goes wherever the pointer
			does.
		</p>
		<Boxes movement="free" />
	</section>
	<section>
		<h2>Boxes one below another</h2>
		<p>A row goes only up and down, also from one box to the next.</p>
		<Boxes movement="vertical" />
	</section>
	<section>
		<h2>Plain list</h2>
		<p>
			Rows of any height. Ctrl+click selects several, which travel
			together.
		</p>
		<PlainList />
		<button onclick={() => dialog?.showModal()}>
			The same in a dialog
		</button>
	</section>
	<section>
		<h2>Virtual list</h2>
		<p>3,000 rows. A heading takes its rows along.</p>
		<VirtualList />
	</section>
	<section>
		<h2>Between lists</h2>
		<p>Drag from the shelf into the bag and back. The bag sorts too.</p>
		<BetweenLists />
	</section>
	<section class="wide">
		<h2>Grid that fills columns</h2>
		<p>Hold at a side to scroll. Ctrl+click selects several.</p>
		<Grid count={31} isSideways />
	</section>
	<section>
		<h2>Grid that fills rows</h2>
		<p>The others keep their order. Hold at an edge to scroll.</p>
		<Grid count={40} makeRoom="in-order" />
	</section>
</main>

<dialog bind:this={dialog}>
	<PlainList />
	<form method="dialog"><button>Close</button></form>
</dialog>

<style>
	:global(body) {
		margin: 0;
		background: #131316;
		color: #e6e6ea;
		font: 14px/1.4 system-ui;
	}
	:global(.row) {
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 0 12px;
		border-radius: 6px;
		background: #1d1d22;
		user-select: none;
	}
	:global(.row.lifted) {
		background: #2c2c34;
		box-shadow: 0 8px 24px rgb(0 0 0 / 0.5);
	}
	:global([data-drag-handle]) {
		cursor: grab;
		color: #7a7a86;
	}
	main {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 32px;
		padding: 24px;
	}
	.wide {
		grid-column: span 2;
	}
	p {
		min-height: 40px;
		color: #9a9aa6;
	}
	dialog {
		position: fixed;
		top: 50%;
		left: 50%;
		width: 420px;
		margin: 0;
		transform: translate(-50%, -50%);
		border: 1px solid #333;
		border-radius: 10px;
		background: #17171b;
		color: inherit;
	}
</style>

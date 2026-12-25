<script lang="ts">
	let seconds = $state(0);
	let volume = $state(40);

	$effect(() => {
		const timer = setInterval(() => seconds++, 1000);
		return () => clearInterval(timer);
	});
</script>

<div class="clock">
	<strong>{seconds}s</strong>
	<p>A component of the app's own. It began when it was shown.</p>
	<label>
		The arrow keys move this slider while it has the focus
		<input type="range" bind:value={volume} />
	</label>
</div>

<style>
	.clock {
		width: 420px;
		padding: 32px;
		border-radius: 14px;
		background: #26242c;
		text-align: center;
	}
	strong {
		font-size: 56px;
		font-variant-numeric: tabular-nums;
	}
	p {
		margin: 4px 0 20px;
		color: #b4b0bd;
	}
	label,
	input {
		display: block;
		width: 100%;
	}
	input {
		margin-top: 8px;
		accent-color: #8fb8ff;
	}
</style>

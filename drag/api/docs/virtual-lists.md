# Virtual lists

A virtual list places its own rows, so the library does not move them. It says in
which order to show them and where the lifted ones are.

```ts
const list = new DragList<number>({
	keys: () => rows.map(row => row.id),
	reorder: ids => store.reorder(ids),
	virtual: { heightOf: id => (isHeading(id) ? 52 : 36) },
});
```

`virtual.heightOf` gives the height a row takes, a gap below it included.
`virtual.paddingTop` is the space above the first row, when there is any.

```svelte
<div class="scroller">
	<ul {@attach list.attach} style:height="{totalHeight}px">
		{#each visible as { id, top } (id)}
			<li
				data-drag-key={id}
				class={{ lifted: list.isLifted(id) }}
				style:transform="translateY({list.topOf(id) ?? top}px)"
			>
				…
			</li>
		{/each}
	</ul>
</div>

<style>
	ul {
		position: relative;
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
</style>
```

- **Feed the virtualizer `list.order`**, not the keys themselves. It changes as
  rows are dragged, and keeps the lifted rows among the visible ones however far
  the list scrolls.
- **`list.topOf(key)`** is where a lifted row is, from the top of the list, and
  null for every other row.
- **The slide is the app's own transition** on `transform`, off for lifted rows.
- **Render the visible rows in an order that does not change during a drag**,
  such as by key. A row that `{#each}` moves in the document loses its running
  transition and snaps.

The demo's `virtual-list.svelte` is a complete one.

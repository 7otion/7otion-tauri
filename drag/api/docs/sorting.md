# Sorting a list

```svelte
<script lang="ts">
	import { DragList } from '@7otion-tauri/drag';

	const list = new DragList<number>({
		keys: () => tags.map(tag => tag.id),
		reorder: ids => store.reorder(ids),
	});
</script>

<ul {@attach list.attach}>
	{#each tags as tag (tag.id)}
		<li data-drag-key={tag.id}>
			<span data-drag-handle>⠿</span>
			{tag.name}
		</li>
	{/each}
</ul>
```

Make the `DragList` in the script of the component that shows the list. Its
effects have to run just before and just after that component's rows change.

## The markup

- `{@attach list.attach}` goes on the element whose **children** are the rows.
- `data-drag-key` goes on each row, with the same key `keys` gives. Two keys that
  read the same as text, `1` and `'1'`, can't be in one list.
- `data-drag-handle` is optional. A row that holds one is dragged only by it; a
  row without one is dragged from anywhere but a text field.

Give a handle `touch-action: none` when the app is used by touch, or the browser
scrolls instead.

## Options

| option     | meaning                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------- |
| `keys`     | The keys of the rows, in order. Read as state, so the list follows it.                    |
| `reorder`  | Saves the new order, all keys of it. May be async.                                        |
| `carried`  | The keys that travel when one is grabbed, that one included. An empty list: it stays put. |
| `isLocked` | No drag starts while it says true, as while a filter hides rows.                          |
| `onEnd`    | Runs after every drag of these rows, told whether it changed anything.                    |

A selection travels together like this, and a heading with its rows the same way:

```ts
carried: id => (selection.has(id) ? selection.keys : [id]),
```

The rows keep their order in the list, whichever of them was grabbed.

## The drop

The new order stays on screen while `reorder` saves it. Once `keys` gives it, the
rows are handed back to the page without a jump, even halfway through their
slide. When `reorder` throws, they slide back and the error is left unhandled for
the app to report; the same goes for an order `keys` has not given 400 ms after
the save, without the error. No other drag starts in that list meanwhile.

Rows may come and go during a drag. It goes on over the rows as they then are,
and ends when the grabbed row itself is gone.

## Looks

`list.isLifted(key)` says which rows are being dragged, for a shadow or another
background. Lifted rows are put above the others by the library.

The library sets `translate`, and for a lifted row `z-index`, `position` and
`transition-property`, as inline styles. `transform` is free for the app. A row
may not get its `style` attribute from one changing string, which would wipe
them; use `style:` directives.

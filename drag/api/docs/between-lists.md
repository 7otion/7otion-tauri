# Between lists

Rows can be dragged out of any list, into one that takes them in. In a list
without `reorder` they stay where they are and a ghost follows the pointer. In
[a sorted list](sorting.md) they are sorted until the pointer is over a list that
takes them in: then they go back to their places and the ghost goes on. Back over
their own list they are sorted again.

```svelte
<script lang="ts">
	import { DragGhost, DragList, DropLine } from '@7otion-tauri/drag';

	let bagArea = $state<HTMLElement | null>(null);

	const shelf = new DragList<number>({ keys: () => shelfIds });
	const bag = new DragList<number>({
		keys: () => bagIds,
		reorder: ids => store.reorderBag(ids),
		accepts: drag => drag.source === shelf,
		insert: (drag, index) => store.pack(drag.keys, index),
		dropArea: () => bagArea,
	});
</script>

<DragGhost list={shelf}>
	{#snippet children(id, count)}
		<ItemRow {id} />
		{#if count > 1}<span>+{count - 1}</span>{/if}
	{/snippet}
</DragGhost>

<DropLine list={bag} class="line" />
```

## The list that takes them in

| option     | meaning                                                                    |
| ---------- | -------------------------------------------------------------------------- |
| `accepts`  | Whether a drag may be dropped here. Without it nothing may.                |
| `insert`   | Puts `drag.keys` before the row at `index`. Returns whether any landed.    |
| `dropArea` | The element rows may be let go over, when it is more than the list itself. |

`drag.keys` are keys of the list they come from, so tell the lists apart by
`drag.source`.

[`canDropBetween`](sorting.md#where-rows-may-be-dropped) keeps them out of places
here as it does in a sorted list. When none is open, nothing can be dropped.

Give `dropArea` when the list can be empty or shorter than the box around it.
Something lying over it, a drawer or a menu, is not dropped through.

## The list they come from

`carried`, `isLocked` and `onEnd` work as they do within a sorted list. `onEnd` is
told whether a list took the rows in, which is the moment to clear a selection.
`isLifted` says which rows are on their way. A sorted list needs a `DragGhost`
too, or nothing is seen of its rows on the way; `reorder` does not run for a drop
into another list, whose `insert` takes the rows out of this one.

A drag can also start outside the list, as from a badge that counts the
selection:

```svelte
<span onpointerdown={event => shelf.grab(event, selection.keys)}>
	{selection.count} selected
</span>
```

The first of the keys that is in the list is the grabbed one. When none is, as
with a selection on another page, the rows go as a ghost.

## The ghost and the line

Both are shown in the browser's top layer, above dialogs, wherever the component
is placed. The library sizes and places them. What the ghost shows, as large as
the grabbed row, is the snippet's to draw. The line is a plain one until it is
given a `class`, which then makes its whole look, height included; its snippet is
for a label, given the index and the number of rows:

```svelte
<DropLine list={bag} class="line">
	{#snippet children(index, count)}
		<span>{count} at {index + 1}</span>
	{/snippet}
</DropLine>
```

`list.ghost` and `list.dropPlace` hold what the two components show, for an app
that draws its own.

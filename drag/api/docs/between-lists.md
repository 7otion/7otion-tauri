# Between lists

Rows can be dragged out of any list, into one that takes them in. In a list
without `reorder` they stay where they are and a ghost follows the pointer. In
[a sorted list](sorting.md) the ghost stands in for them from the start: their
place is left empty and the others make room as the ghost passes. Over a list
that takes them in, [a line or an open place](#a-line-or-an-open-place) shows where
they would land. Let go outside every list, they slide back to where they were
picked up.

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

## Which way they go

`movement` says it for the rows of a sorted list:

| `movement`   | the rows go                            | for                                            |
| ------------ | -------------------------------------- | ---------------------------------------------- |
| `'vertical'` | up and down alone. Used when left out. | Lists one below another.                       |
| `'free'`     | wherever the pointer goes.             | Lists beside each other, as on a kanban board. |

```ts
const column = new DragList<number>({
	movement: 'free',
	keys: () => cardIds,
	reorder: ids => store.reorder(ids),
	accepts: drag => store.isCard(drag.grabbed),
	insert: (drag, index) => store.move(drag.keys, index),
});
```

A row that goes only up and down is dropped into the list that is above or below
it, wherever the pointer is sideways. Lists beside each other need `'free'`.
Holding a free row at a side also scrolls what the lists are in.

A list whose rows no other one takes in has no ghost and holds them within itself.
With `'free'` they follow the pointer there too, and need a `DragGhost`.

## A line or an open place

`landing` says how a list shows where rows of another one would land:

| `landing` | over the list                                                            |
| --------- | ------------------------------------------------------------------------ |
| `'line'`  | It stays as it is, and `DropLine` shows the place. Used when left out.   |
| `'gap'`   | Its rows make room, as those of the rows' own list do. There is no line. |

With `'gap'` the place the rows come from closes once they are outside their own list,
and one opens again when they are back over it. The lists grow and shrink with it, and
what is around them moves along. Rows let go slide into the open place. With `'line'`
the place they come from stays, empty.

The library sets the `height` of a list for that while a drag goes on, `align-content`
for a grid and `flex-shrink` for the rows of a flex list; what the app has set itself
comes back after it. A list that scrolls itself, or is higher than its rows, keeps its
own height. A [virtual list](virtual-lists.md) has only the line.

## The list that takes them in

| option     | meaning                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------- |
| `accepts`  | Whether a drag may be dropped here. Without it nothing may.                                 |
| `insert`   | Puts `drag.keys` before the row at `index`. Returns whether any landed. Without it none do. |
| `dropArea` | The element rows may be let go over, when it is more than the list itself.                  |

`drag.keys` are keys of the list they come from, in its order, so tell the lists
apart by `drag.source`.

[`canDropBetween`](sorting.md#where-rows-may-be-dropped) keeps them out of places
here as it does in a sorted list. When none is open, nothing can be dropped.

Give `dropArea` when the list can be empty or shorter than the box around it. It is
also what the list's own rows are outside of once the pointer has left it.
Something lying over it, a drawer or a menu, is not dropped through. Of areas inside
each other, as of folders in a list, the innermost takes the rows. A list that
appears during a drag takes them in too, when a ghost carries them.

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

In a [virtual list](virtual-lists.md) the app leaves the place empty itself:
`style:visibility={list.ghost && list.isLifted(id) ? 'hidden' : undefined}`. Once let
go, the row is seen there again until `insert` has taken it out.

## The ghost and the line

Both are shown in the browser's top layer, above dialogs, wherever the component
is placed. The library sizes and places them. What the ghost shows, as large as
the grabbed row, is the snippet's to draw. In a sorted list it takes the row's
place under the pointer, so draw it the same. Let go over another list, it stays
until that one shows the row, or for 400 ms after `insert` where it does not. The line is a plain one until it is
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

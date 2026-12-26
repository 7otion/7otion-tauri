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

- `{@attach list.attach}` goes on the element whose **children** are the rows, and
  on one element at a time.
- `data-drag-key` goes on each row, with the same key `keys` gives. Two keys that
  read the same as text, `1` and `'1'`, can't be in one list.
- `data-drag-handle` is optional. A row that holds one is dragged only by it; a
  row without one is dragged from anywhere but a text field. A handle in a list
  inside a row belongs to that list's row.

Give a handle `touch-action: none` when the app is used by touch, or the browser
scrolls instead.

## Options

| option           | meaning                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `keys`           | The keys of the rows, in order. Read as state, so the list follows it.                                                 |
| `reorder`        | Saves the new order, all keys of it, also of rows that are not shown, and is told the drag that made it. May be async. |
| `carried`        | The keys that travel when one is grabbed, that one included. An empty list: it stays put.                              |
| `isLocked`       | No drag starts while it says true, as while a filter hides rows.                                                       |
| `canDropBetween` | Whether rows may be dropped between two others. Without it they may anywhere.                                          |
| `layout`         | `'grid'` for items in rows and columns, see [Grids](grids.md).                                                         |
| `movement`       | Which way rows go that can leave for another list, see [Between lists](between-lists.md).                              |
| `landing`        | How the list shows where rows of another one would land, see [Between lists](between-lists.md).                        |
| `onEnd`          | Runs after every drag of these rows, told whether it changed anything.                                                 |

A selection travels together like this, and a heading with its rows the same way:

```ts
carried: id => (selection.has(id) ? selection.keys : [id]),
```

The rows keep their order in the list, whichever of them was grabbed.

## Where rows may be dropped

A list can hold headings with their rows below them. `canDropBetween` keeps a row
from being dropped above the first heading, where it would belong to none:

```ts
canDropBetween: above => above !== null,
```

It is asked for every place in the list with the key above it, the key below it
and the drag, when the drag starts and when the rows change during it. Null
stands for the end of the list. The rows go to the nearest place that is open and
no further than the first and the last of them. Where they were picked up is
always open.

## A list in several columns

A list that CSS breaks over several columns is sorted across them: the rows make
room in the column the dragged one is held in, and those behind it move on into
the next, as the page will have them after the drop. It goes no further down than
to the end of its column. Rows of [another list](between-lists.md) land in the
column under the pointer.

`columns` goes on an element around the list, not on the list itself, and rows
have to stay whole, with `break-inside: avoid`. The columns are taken to be filled
with rows of the list alone: where something above it takes up nearly the whole
first column, some rows may slide once more after the drop.

## The drop

`reorder` gets the new order and the drag that made it. The order alone doesn't
say which row was moved: two neighbours that change places read the same
whichever of them was dragged. `drag.grabbed` is the key of the row under the
pointer, `drag.keys` are the keys of all rows that travelled:

```ts
reorder: (ids, drag) => store.reorder(ids, `Moved ${titleOf(drag.grabbed)}`),
```

The new order stays on screen while `reorder` saves it, also when rows come or go
meanwhile. Once `keys` gives it, the rows are handed back to the page without a
jump, even halfway through their slide. When `reorder` throws, they slide back and
the error is left unhandled for the app to report; the same goes for an order
`keys` has not given 400 ms after the save, without the error. No other drag
starts in that list meanwhile. In another one it does.

Rows may come and go during a drag. It goes on over the rows as they then are,
without those that are gone, and ends when the grabbed row itself is.

## Looks

`list.isLifted(key)` says which rows are being dragged, for a shadow or another
background. Lifted rows are put above the others by the library.

The library sets `translate`, `transition-property`, and for a lifted row `z-index`
and `position`, as inline styles. A row a [ghost](between-lists.md) stands in for
also has `opacity` and `pointer-events`, so a text field in it keeps the cursor.
Transitions of the app's own stand still while a row is moved. `transform` is free
for the app. A row may not get its `style` attribute from one changing string,
which would wipe them; use `style:` directives.

## What it can't do

- Rows are measured when a drag starts and when `keys` changes. One that grows
  meanwhile, as when its picture loads, or a window that is resized leaves the rows
  in the wrong places, and the dragged one is dropped there.
- A row with `position: sticky`, as a heading that stays on top, is measured where
  it sticks. In a list that is scrolled the order comes out wrong.
- In a parent with `scale` or `zoom` the row does not stay under the pointer.
- Rows have to have the same gap everywhere. Where one has a margin of its own, as a
  heading may, or the list ends with something that is no row, the others are off by
  as much until the drop. Use `padding` in the row, and put the rest after the list.

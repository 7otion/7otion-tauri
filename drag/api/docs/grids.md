# Grids

Items in rows and columns are dragged as [rows of a list](sorting.md) are, with
`layout: 'grid'`. The dragged one follows the pointer both ways, and the others
make room at once.

```svelte
<script lang="ts">
	import { DragList } from '@7otion-tauri/drag';

	const pictures = new DragList<number>({
		layout: 'grid',
		keys: () => store.pictures.map(picture => picture.id),
		reorder: ids => store.reorder(ids),
	});
</script>

<ul {@attach pictures.attach}>
	{#each store.pictures as picture (picture.id)}
		<li
			data-drag-key={picture.id}
			class={{ lifted: pictures.isLifted(picture.id) }}
		>
			<img src={picture.address} alt="" />
		</li>
	{/each}
</ul>

<style>
	ul {
		display: grid;
		grid-template-columns: repeat(auto-fill, 160px);
		gap: 12px;
	}
	img {
		width: 160px;
		height: 200px;
	}
</style>
```

The markup, the options and the drop are those of [a list](sorting.md).

## The layout is the page's

The library reads where the items stand when a drag starts. A CSS grid, a flex
box that wraps, rows filled first or columns filled first: all are fine, in either
writing direction.

**All items have to be of one size.** They change between places that stay where
they are, in rows and columns that line up.

## Where an item goes

Into the place nearest to it, no further out than the outermost ones. Held where
the last row or column is empty, it goes to the end.

The others make room as they do in a sliding puzzle: those on the way from its
old place to the new one take one step towards where it came from, straight to
the side or up and down. The way goes along the row and then the column, or the
other way round, as the item was carried. All others stay, and once it is back at
its own place, so is everything else.

## Items that belong together

Several items [carried together](sorting.md#options) stand next to each other in
the order they have, with the grabbed one under the pointer. Items
[nothing may be dropped between](sorting.md#where-rows-may-be-dropped) stay next
to each other too. Where that rules out the straight way, the order is taken in
which the others move least.

## Scrolling

Holding at an edge scrolls the grid up, down and to the sides, as far as it goes
on there.

## What a grid can't do

- Take in rows of another list. Its items can be dragged
  [into one](between-lists.md).
- Be [virtual](virtual-lists.md).

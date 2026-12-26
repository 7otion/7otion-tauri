# @7otion-tauri/drag

Drag and drop for lists and grids in Svelte. The grabbed row lifts and follows
the pointer inside its list, and the others slide out of its way.

- **One class.** A `DragList` per list, no provider around it. The list takes
  one attachment and each row a `data-drag-key`.
- **Plain lists.** Rows of any height and any gap, in a dialog or out of it. The
  library moves them; the markup stays an ordinary `{#each}`.
- **Grids.** Items of one size in rows and columns, whichever the page fills
  first. The others keep their places as far as they can, or their order.
- **Virtual lists.** Thousands of rows, placed by the app's own virtualizer from
  the order the library previews.
- **Several rows at once.** A selection, or a heading with its rows, travels as
  one block.
- **From one list into another.** The row goes along up and down, or wherever the
  pointer does on a board of lists, with a line where it would land or an open place for it.
- **Holding at an edge scrolls**, Esc puts everything back, a click stays a
  click, and reduced motion is respected.
- **No dependencies** besides Svelte.

## Install

Not on npm yet. Use it from source with a Vite alias to
`drag/api/src/index.ts`.

## Example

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
		<li data-drag-key={tag.id} class={{ lifted: list.isLifted(tag.id) }}>
			<span data-drag-handle>⠿</span>
			{tag.name}
		</li>
	{/each}
</ul>
```

## Documentation

- [Sorting a list](docs/sorting.md)
- [Grids](docs/grids.md)
- [Virtual lists](docs/virtual-lists.md)
- [Between lists](docs/between-lists.md)

## Limitations

- Items beside each other have to be of one size.
- A grid takes in no rows of another list and can't be virtual.
- Rows are not measured again when they change their size
  [during a drag](docs/sorting.md#what-it-cant-do).
- There is no dragging by keyboard.
- Holding at an edge scrolls the nearest scrolling parent, not the page itself.

## Development

```bash
bun install
bun run check
bun run trial
bun run demo
```

`check` lints with oxlint, type-checks the TypeScript and the Svelte components,
and runs the tests. They run without a browser, over a stand-in for the page
(`test/harness/page.ts`), which has only the layouts it was given.

`trial` drags at random in a real one, Edge or Chrome, hidden, for half a minute:
whether the page shows after a drop what was seen before it, in every layout of
`trial/layouts.ts`, and whether anything is left behind when rows, lists and saves
come and go meanwhile. It says how often each failed. `BROWSER` is the path of
another browser.

How a drag looks and feels is judged in the demo: `demo` serves a page with every
kind of list at `http://localhost:2230`.

## License

MIT

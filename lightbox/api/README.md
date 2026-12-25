# @7otion-tauri/lightbox

A full-window viewer for Svelte: pictures to zoom into and move, any component of the
app beside them, and a strip of thumbnails.

- **Controlled by the app.** It shows the item whose key you give it, and asks for
  another one when the user goes on.
- **Your own components.** A video player or a page of text is an ordinary snippet, with
  the app's context.
- **Quick with thousands.** Only the thumbnails in sight are made.
- **In front of everything.** It is a modal `<dialog>`, so nothing on the page covers it,
  and the focus goes back where it was when it closes.
- **A look of its own, and none it insists on.** Every part takes classes, and they win
  over the viewer's.
- **No dependencies** besides Svelte.

Open [`demo.html`](demo.html) in a browser to see it.

## Install

Not on npm yet. Use it from source with a Vite alias to `lightbox/api/src/index.ts`.

## Example

```svelte
<script lang="ts">
	import { Lightbox } from '@7otion-tauri/lightbox';

	let shown = $state<number | null>(null);

	const items = $derived(
		files.map(file => ({
			key: file.id,
			src: file.isPicture ? file.url : undefined,
			thumb: file.thumbnail,
			alt: file.name,
			width: file.width,
			height: file.height,
			file,
		})),
	);
</script>

<button onclick={() => (shown = file.id)}>Open</button>

<Lightbox {items} {shown} onshow={key => (shown = key)}>
	{#snippet children({ file })}
		<MediaPlayer {file} />
	{/snippet}
</Lightbox>
```

`onshow` gets the key of the item the user goes to, and `null` when they close the
viewer. It also closes when no item has the key any more, as when the shown file is
deleted.

## Items

| field             |                                                                      |
| ----------------- | -------------------------------------------------------------------- |
| `key`             | a string or a number, different for each item                        |
| `src`             | the address of a picture; without it, `children` draws the item      |
| `thumb`           | the address of a small version, for the strip and while `src` loads  |
| `alt`             | what the picture shows; also the name of its thumbnail               |
| `width`, `height` | the picture's size in pixels, to show `thumb` at its place meanwhile |

An item can have more fields. The snippets get it whole.

Without `thumb` the strip loads `src` itself, which is slow for large pictures.

## Options

| prop         |                                                                  | default |
| ------------ | ---------------------------------------------------------------- | ------- |
| `items`      | what there is to see                                             |         |
| `shown`      | the key of the item to show, or `null`                           |         |
| `onshow`     | gets the key asked for, or `null` to close                       |         |
| `children`   | a snippet that draws an item without `src`                       |         |
| `bar`        | a snippet for the bar at the top, as for a name or buttons       |         |
| `thumbnail`  | a snippet that draws an item without a picture in the strip      |         |
| `hasStrip`   | whether there is a strip                                         | `true`  |
| `thumbSize`  | the width and height of a thumbnail, in pixels                   | `64`    |
| `isEnlarged` | whether a picture smaller than the window is enlarged to fill it | `false` |
| `maxZoom`    | the largest a picture's pixel may get, in pixels of the page     | `8`     |
| `labels`     | the texts, some or all: `viewer close previous next failed`      | English |
| `classes`    | classes for each part                                            |         |

## Keys and pointer

|                            |                                                            |
| -------------------------- | ---------------------------------------------------------- |
| ← → Home End               | another item; past the last one comes the first            |
| wheel, + −                 | zoom                                                       |
| click on the picture       | its own size, and back to the whole picture                |
| 0                          | the whole picture                                          |
| drag                       | moves a zoomed picture; otherwise the next or previous one |
| Esc, click beside the item | closes                                                     |

A field, a slider or a media element in your own component keeps these keys while it has
the focus, except Esc.

The page's own shortcuts get no key pressed in the viewer, unless Ctrl, Alt or Cmd is
held.

## Styles

```svelte
<Lightbox
	{items}
	{shown}
	{onshow}
	classes={{ root: 'bg-background', arrow: 'hidden', thumb: 'rounded-full' }}
/>
```

| part      |                                                      |
| --------- | ---------------------------------------------------- |
| `root`    | everything                                           |
| `bar`     | the bar at the top                                   |
| `count`   | "3 / 40" in it                                       |
| `close`   | the close button                                     |
| `stage`   | where the item is                                    |
| `picture` | the picture                                          |
| `content` | around your own component, as wide as it by default  |
| `loading` | the sign that a picture is on its way                |
| `failed`  | the line in place of a picture that cannot be read   |
| `arrow`   | both arrow buttons; `data-side` is `left` or `right` |
| `strip`   | the thumbnails                                       |
| `thumb`   | one of them; the shown one has `aria-current="true"` |

In plain CSS a part is also `[data-lightbox='thumb']`. For pixel art, give `picture`
the style `image-rendering: pixelated`.

The viewer's own styles are in the CSS layer `components`. Tailwind's utilities and any
style outside a layer win over them.

## Limitations

- What the app opens from the viewer, such as a menu or a question before deleting, has to
  be put into it to be seen: with bits-ui, a portal `to="[data-lightbox=root]"`. It then
  gets its own keys and wheel. The rest of the page is behind the viewer.
- Opened from a bits-ui dialog, `<Lightbox>` has to stand inside that `Dialog.Content`.
  Anywhere else bits-ui takes its clicks for clicks outside the dialog.
- It covers a title bar the app draws itself. Window buttons and a place to drag the
  window by can go in `bar`.
- There is no zooming with two fingers on a touchscreen. On a touchpad there is.
- A page that scrolls as a whole keeps its scrollbar beside the viewer.

## Development

```bash
bun install
bun run check
bun run demo
```

`check` lints with oxlint, type-checks the TypeScript and the Svelte components,
and runs the tests.
`demo` writes `demo.html` again from `demo/`; run it after a change to either.

## License

MIT

# @7otion-tauri/color-picker

A color picker for Svelte: a grid of ready-made colors, and a last button for any
other, by hex, hue and lightness.

- **Its own names for colors.** A ready-made color can be `'pink'` in the app's data
  and `var(--pink)` on the screen.
- **Any grid.** Dots of any size, as many in a row as you say.
- **A look of its own, and none it insists on.** It takes its greys from the text
  color around it. Every part takes classes, and they win over the picker's.
- **Colors that stay readable.** Custom ones have a least lightness, which the app
  sets.
- **No dependencies** besides Svelte.

Open [`demo.html`](demo.html) in a browser to see it.

## Install

Not on npm yet. Use it from source with a Vite alias to
`color-picker/api/src/index.ts`.

## Example

```svelte
<script lang="ts">
	import { ColorPicker } from '@7otion-tauri/color-picker';

	let color = $state('#ff4d94');
</script>

<ColorPicker {color} onpick={picked => (color = picked)} />
```

`onpick` is called once per choice: when a dot is clicked, when a slider is let go, and
when a typed hex is left or confirmed with Enter. Opening the custom color picks nothing:
the color stays until a slider moves or a hex is typed. Enter in the hex field picks the
one it shows.

## Options

| prop           |                                                              | default      |
| -------------- | ------------------------------------------------------------ | ------------ |
| `color`        | the picked color: the `value` of a preset, or any `#rrggbb`  |              |
| `onpick`       | gets the new color                                           |              |
| `presets`      | the ready-made colors                                        | nine of them |
| `size`         | the width of a dot, in pixels                                | `14`         |
| `columns`      | the most dots in one row                                     | `10`         |
| `minLightness` | the darkest a custom color may be, from `0` to `1`           | `0.55`       |
| `labels`       | the texts, some or all: `custom hex hue lightness lightened` | English      |
| `classes`      | classes for each part                                        |              |

### Ready-made colors

```svelte
<ColorPicker
	{color}
	{onpick}
	presets={[
		{ value: '#c0392b', label: 'Brick' },
		{ value: 'accent', label: 'Accent', color: 'var(--accent)' },
	]}
/>
```

`value` is what `onpick` gets, `label` is read out by screen readers, and `color` is the
CSS color to show when `value` is not one itself.

### 3 × 3

The button for a custom color takes the last place in the grid, so eight ready-made
colors and `columns={3}` make a full square. With nine, it starts a fourth row.

A dot's button is as wide as its column, up to 21px more than the dot, and narrower
where there is no room.

## Styles

```svelte
<ColorPicker
	{color}
	{onpick}
	classes={{ preset: 'rounded-md', dot: 'rounded-sm', input: 'bg-black' }}
/>
```

| part       |                                            |
| ---------- | ------------------------------------------ |
| `root`     | everything                                 |
| `presets`  | the grid                                   |
| `preset`   | the button of a ready-made color           |
| `custom`   | the button of the custom one               |
| `dot`      | the color in a button                      |
| `plus`     | the icon of `custom` until it has a color  |
| `controls` | the hex field and the sliders              |
| `label`    | the text before each                       |
| `input`    | the hex field                              |
| `slider`   | both sliders, `<input type="range">`       |
| `note`     | the line saying that a color was lightened |

The picked button has `aria-pressed="true"`. In plain CSS a part is also
`[data-color-picker='dot']`.

A slider's bar and thumb are the browser's `::-webkit-slider-runnable-track` and
`::-webkit-slider-thumb`. Their colors are in `--color-picker-track` and
`--color-picker-custom`, for a style that replaces them.

The picker's own styles are in the CSS layer `components`. Tailwind's utilities and any
style outside a layer win over them. That goes for a rule such as `button { … }`
too: outside a layer, it styles the picker's buttons as well.

## Development

```bash
bun install
bun run check
bun run demo
```

`check` lints with oxlint, type-checks the TypeScript and the Svelte component,
and runs the tests.
`demo` writes `demo.html` again from `demo/`; run it after a change to either.

## License

MIT

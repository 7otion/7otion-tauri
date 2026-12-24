# @7otion-tauri/order

Lists the user puts in order. Each row keeps a short text key, and sorting by it
gives the order: moving a row changes that row alone, where numbers 1, 2, 3 would
change every row after it.

```ts
import { keyAfter, rekeyed } from '@7otion-tauri/order';

// at the end of the list
await Scene.create({
	title,
	position: keyAfter(scenes.at(-1)?.position ?? null),
});

// `scenes` as the user has just dragged them
await Scene.updateMany(rekeyed(scenes));
```

It only makes the keys. Reading and saving the rows stays with the app, and there
are no dependencies.

## Install

Not on npm yet. Use it from source with a Vite alias to
`order/api/src/index.ts`.

## The column

A plain text column, with whatever the list belongs to in front of it in the index:

```rust
table.text("position");
table.index(&["chapter_id", "position"]);
```

Sort by it, then by the id if two rows can come to share a key, as they can when an
older step is taken back:

```ts
Scene.query().orderBy('position').orderBy('id');
```

Keys are made of `0-9`, `A-Z` and `a-z`, and sort as SQLite does by itself. In
JavaScript compare them with `<`; `localeCompare` puts them in another order.

## Adding rows

```ts
keyAfter(last); // one key after the last row's, or null in an empty list
keysBetween(above, below, count); // `count` keys between two rows'
```

`null` stands for the end of the list on that side, so `keysBetween(null, null, 200)`
gives the keys of a whole new list. For several rows ask for all their keys at once.

Two rows that share a key have nothing between them, and `keysBetween` throws. Give
them their own with `rekeyed` first.

## Moving rows

```ts
const changed = rekeyed(rows);
```

`rows` are in the order they should have, moved ones included. `rekeyed` writes a new
`position` to the drafts of as few of them as it can, and returns those to be saved. It
does not matter how many moved, or from where. A row that came from another list may
already have a key that fits; save it for its new list all the same:

```ts
scene.draft().chapter_id = chapter.id;
await Scene.updateMany([...new Set([scene, ...rekeyed(scenes)])]);
```

A row is anything with a `position` and a `draft()`, as a model of the
[ORM](../../orm/api) is. For others, `rekey` takes the keys alone and returns the ones to
change by their index:

```ts
rekey(['C', 'B', 'D']); // Map { 0 => 'A' }
```

No new key is one that was in the list before, so a unique column takes the changes
in any order.

## How long keys get

Between two rows there is always room for one more, at the price of a longer key where
it gets tight. The longest key, for rows that were added one at a time:

| rows                                              | characters |
| ------------------------------------------------- | ---------- |
| 10,000 at the end                                 | 6          |
| 1,000 one after another in the middle, down or up | 8          |
| 2,000 anywhere                                    | 8          |
| 4,000 anywhere, 20 at a time one after another    | 22         |
| 100 in one spot, now above and now below the last | 31         |

When a key has grown past 50 characters, the next `rekeyed` gives every row a short
one.

## How fast it is

One key takes about a microsecond. `rekeyed` for a list of 10,000 rows takes 1 to 2
milliseconds when one row moved, and up to 40 when thousands did.

## Development

```bash
bun install
bun run check
```

`check` lints with oxlint, type-checks the TypeScript and runs the tests.

## License

MIT

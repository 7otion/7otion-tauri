# History

Undo, redo and going back to an earlier state, kept in the database file, so
they last when the app closes and never mix between files.

```rust
schema.create("scenes", |table| {
    table.id();
    table.text("title");
    table.recorded();
});
```

```ts
const { history } = Model.database;

await scene.delete(); // with everything that cascades from it
await history.undo(); // all of it is back
```

Mark the tables undo covers with `recorded()` in their migration
([the crate's README](../../backend/README.md#recorded-tables)). Nothing else in
the app changes.

## Steps

**One transaction is one step.** A write on its own is one, with everything its
`onDelete` rules delete or empty and what its `:before` and `:after` handlers
write. Several writes that belong together go in a transaction, as always:

```ts
await Model.database.transaction(async tx => {
	const scene = await Scene.create({ title }, tx);
	await Line.createMany(
		lines.map(text => ({ scene_id: scene.id, text })),
		tx,
	);
});
```

- A transaction that changes no recorded row makes no step.
- Raw SQL and writes from Rust are recorded too.
- Typing is a step each time it is saved: hold it in the draft, and `save()` when
  the user pauses or leaves the field.

## Undo and redo

```svelte
<script lang="ts">
	const { history } = Model.database;
</script>

<button disabled={!history.undoable} onclick={() => history.undo()}>Undo</button>
<button disabled={!history.redoable} onclick={() => history.redo()}>Redo</button>
```

`undoable`, `redoable` and `current` are live, and false or 0 until the database
is open. `undo()` and `redo()` answer the rows they changed, to show the user
where:

```ts
const rows = await history.undo(); // { kind: 'created' | 'updated' | 'deleted', model }[]
```

A [translation](translations.md#undo) is `updated`, and its `model` is the row's version in
that language: `model.language` says which.

- Rows come back exactly as they were, ids and timestamps included.
- No model event and no mutator runs.
- Collections, counts and relations follow, and a model whose row comes back is
  the same object it was before the delete.
- Unsaved edits on a draft stay.
- Do not call them inside a transaction: they wait for it, and it for them.

## Naming a step

The library keeps which rows changed, not what the step is called or who made
it. An app that wants a history page keeps a table of its own, not recorded, and
takes the step's id from the transaction:

```ts
await Model.database.transaction(async tx => {
	await scene.delete(tx);
	await Action.create({ step_id: tx.step, text: 'Scene deleted' }, tx);
});
```

`history.current` is the step undo would take back, so its action is the name for
an "Undo: Scene deleted" menu entry. `tx.step` throws on a database that records
no table.

## Going further back

```ts
const step = history.current; // keep it, as a checkpoint does
await history.goTo(step);
```

`goTo` makes the recorded tables what they were at that step. No step is ever
lost: writing something new after an undo starts another branch, and what was
undone stays beside it.

```ts
const steps = await history.steps(); // the last first
// { id, state: 'done' | 'undone' | 'setAside', isClosed }
```

`undone` is what redo comes to; `setAside` is what was undone before something
else was written. Go to one with `goTo(id)`, or bring its changes alone back with
`bringBack(id)`.

```ts
await history.changes(step); // the rows one step changed
await history.compare(from, to); // the rows that differ between two
// { table, model, language, kind, key, before, after }
```

`before` and `after` hold the columns that differ, or the whole row where it is
only on one side, and null on the other. `language` is the main language for a row itself,
and the translation's for a [translation](translations.md#undo).

## Taking back one step

`takeBack` undoes one earlier step and leaves everything after it. It is a step of
its own, so it can be undone.

```ts
const { rows, clashes } = await history.takeBack(step);
```

Where something the step changed was changed again since, it is a clash, and
**nothing is written until every clash is decided**:

```ts
let { clashes } = await history.takeBack(step);
while (clashes.length > 0) {
	const choices = await ask(clashes); // clashes.map(clash => ({ ...clash, keep: 'now' }))
	({ clashes } = await history.takeBack(step, { choices }));
}
```

| field                   | is                                                                     |
| ----------------------- | ---------------------------------------------------------------------- |
| `reason`                | below                                                                  |
| `table`, `model`, `key` | the row                                                                |
| `language`              | the main one, or that of the translation it is about                   |
| `column`                | the one column it is about, or null when it is about the row           |
| `now`                   | what is there: the column's value, or the row's columns, null for none |
| `step`                  | what the step would put there                                          |
| `others`                | the rows in the way, the ones pointing at it, or the missing one       |

| `reason`  | means                                                                        | `keep: 'now'`             | `keep: 'step'`                                        |
| --------- | ---------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------- |
| `changed` | It was changed since.                                                        | It stays.                 | The step's value wins.                                |
| `used`    | The step would delete a row, or change a key, that rows made since point at. | The row or its key stays. | The step goes on, and `onDelete` applies to the rest. |
| `taken`   | Another row holds the key or unique value.                                   | The other row stays.      | The other row gives way.                              |
| `missing` | The row it points at is gone.                                                | This one is left out.     | Refused: bring the other row back first.              |

Deciding some clashes can bring others, so ask until none are left. A clash that
changed while the user was deciding is asked again. A row whose relation says
`onDelete: 'nullify'` comes back pointing at nothing, without a clash.

`bringBack` takes the same options.

## Clearing it

```ts
await history.clear();
```

`clear` forgets every step for good: there is nothing to undo or redo, and the
tables stay as they are. What is written next can be undone again, back to here
and no further.

A new file wants it, or the first undo would take back what the app itself put
there. With the transaction, what it wrote before is forgotten together with the
rest, and a rollback forgets nothing:

```ts
await Model.database.transaction(async tx => {
	await Project.create({ title }, tx);
	await Model.database.history.clear(tx);
});
```

`changes`, `goTo` and the others refuse a step that was forgotten. Its id is never
given to another, so a table of the app's own that names steps can drop those rows
or keep them.

## What cannot be undone

- **Tables that are not recorded.** `Model.connect` refuses a relation that
  cascades from a recorded table into one that is not, since undo could not bring
  those rows back. A pointer that `nullify` empties in such a table stays empty.
- **What a handler does outside the database**, such as a deleted file. Delete a
  file only when no step needs it.
- **Past some app updates.** Undo goes on through a migration that renames, adds
  or drops columns and tables. It stops at one that changes the rows of a recorded
  table with SQL of its own, unless it converts the history too
  ([the crate's README](../../backend/README.md#migrating-recorded-tables)). Older
  steps have `isClosed`: `changes` still reads them, `goTo` refuses them.

Undo, redo and `goTo` can only meet a clash where a row outside the history is in
the way or gone, or where one was left out before. They then change nothing and
throw a `ClashError` with its `clashes`; `{ leaveOut: true }` goes on without what
no longer fits.

The history is never trimmed by itself. The file grows by the values each step
changed, and writes after a `clear` use the room again.

# Svelte

Models, drafts and collections are reactive. Read them in markup, `$derived` or
`$effect` and they update; there is nothing to subscribe to.

```svelte
<script lang="ts">
	import type { Character } from '../models';

	let { character }: { character: Character } = $props();
</script>

<h2>{character.name}</h2>
```

Updates are fine-grained: `{character.name}` re-renders only when that column of
that row changes, and a list re-renders only when rows join, leave or move. A
row keeps no per-column state until a column of it is first written, so a large
list costs little; that first write to a column also re-runs, once, the row's
reads of columns never written, which show the same value.

| read              | updates when                                 |
| ----------------- | -------------------------------------------- |
| `model.name`      | that column is committed                     |
| `model.exists`    | the row is created or deleted                |
| `model.author`    | the relation points at another row           |
| `model.comments`  | a row joins, leaves or moves                 |
| `draft.name`      | the column is edited, discarded or committed |
| `model.isDirty`   | the draft or the row changes                 |
| `collection.rows` | a row joins, leaves or moves                 |

Models and their values are handed out as they are, not wrapped in proxies, so
`===` and `invoke` work on them. JSON read from a draft is the exception: it is a
proxy, so an edit inside it is seen. An element read twice is the same one, so
`draft.items.indexOf(item)` finds it. `draft.toObject()` gives plain copies. Keep
a model in `$state.raw`:

```ts
selected = $state.raw<Character | null>(null);
```

## Editing with bind:

```svelte
<script lang="ts">
	let { character }: { character: Character } = $props();

	const draft = $derived(character.draft());
</script>

<form onsubmit={() => character.save()}>
	<input bind:value={draft.name} />
	<button disabled={!character.isDirty}>Save</button>
	<button type="button" onclick={() => character.discard()}>Discard</button>
</form>
```

Inside `{#each}`, use `{@const draft = row.draft()}`.

An edit lives as long as something shows it. A draft column read in markup,
`$derived` or `$effect` is held while any of them reads it; once the last one
stops (the editor closes, or `character` becomes another row), its unsaved edit
is discarded. So an editor needs no cleanup of its own. The discard waits until
no save, write or transaction is running, so a save started before the editor
closed writes what was typed. An edit never read in an effect, such as one a
store makes, stays until it is saved or discarded.

An editor that hides part of what it edits (a tab not shown, a row collapsed,
one record of several shown at a time) and saves it all at once keeps the hidden
edits by holding the models:

```ts
const release = character.hold();

await character.save();
release();
```

While a model is held, nothing it shows is discarded when it stops being shown.
`release()` lets go of that hold: once no hold is left, the edits nobody shows
any more are discarded as above, and those still on screen stay. A model can be
held several times and stays held until each is released; a release called
twice counts once. `save()` and `discard()` work on a held model as on any
other.

## Compiling the library

The package ships its TypeScript source, including `.svelte.ts` files, which
the app's Svelte plugin compiles. See [Starting an app](new-app.md#install) for
the Vite settings.

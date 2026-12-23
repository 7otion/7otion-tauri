# Model events

Events are named `verb:moment`. The verbs are `create`, `update`, `delete`, and
`save` (create or update).

| moment       | runs                                   | arguments               | if it throws           |
| ------------ | -------------------------------------- | ----------------------- | ---------------------- |
| `:before`    | inside the write, before the statement | `(written, tx, shared)` | the write rolls back   |
| `:after`     | inside the write, after the statement  | `(written, tx, shared)` | the write rolls back   |
| `:committed` | after the commit                       | `(written, shared)`     | the write still stands |

## Declaring

```ts
class Post extends Model<typeof Post.schema> {
	static readonly schema = this.define({ … });

	static readonly events: ModelEvents<Post> = {
		'save:before': written => {
			for (const [post, changes] of written) {
				if (changes.title) post.draft().slug = slugify(changes.title.to);
			}
		},
	};
}
```

Take what is written from `changes`: `update({ title })` goes past the draft, which
still shows the old title.

What happens to the rows pointing at a deleted model is declared with
`onDelete` on their relation, not written in a handler: see
[Relationships](relationships.md).

Handlers can also be set at runtime, in place of the declared one. Passing
`null` removes it, and the declared one runs again:

```ts
File.registerEvent('delete:committed', written => removeFiles(written));
File.registerEvent('delete:committed', null);
```

Each event has one handler per class. A handler registered on `Model` runs for
every model.

## What a handler receives

`written` is a list of `[model, changes]` pairs, one per row, where `changes`
maps each written column to `{ from, to }`:

```ts
Post.registerEvent('update:committed', written => {
	for (const [post, changes] of written) {
		if (changes.title) reindex(post, changes.title.to);
	}
});
```

Bulk writes call the handler once with all their rows.

## Handing values along

`shared` is one object for every handler of one write, from `:before` to
`:committed`: what a handler puts in it, the next one reads. A handler that only
needs `written` leaves it out. Name what is shared as the second type of
`ModelEvents`:

```ts
class Asset extends Model<typeof Asset.schema> {
	static readonly events: ModelEvents<Asset, { stills: string[] }> = {
		'delete:before': async (written, tx, shared) => {
			const ids = written.map(([asset]) => asset.id);
			shared.stills = await Still.query()
				.whereIn('asset_id', ids)
				.pluck('path', tx);
		},
		'delete:committed': async (written, shared) => {
			await removeFiles(shared.stills ?? []);
		},
	};
}
```

Each value is optional (`Shared<S>` is `Partial<S>`), since a handler
registered while a write runs applies from the next write. With
`registerEvent`, type the argument:
`(written, tx, shared: Shared<{ stills: string[] }>) => …`.

Each write has its own: two writes running at once never see each other's, and
a write a handler makes (deleting the rows it points at, say) starts with an
empty one of its own. A save shares one between its `save:` and `create:` or
`update:` handlers, and a handler registered on `Model` gets the same one as the
model's own. It goes with the write; a write that rolls back runs no
`:committed` handler and leaves nothing behind.

## Inside the write

`:before` and `:after` handlers run inside a transaction. **Pass `tx` to every
read and write they make**, or the read won't see the write in progress and the
write will wait on the transaction until it times out.

A `:before` handler can edit the model through its draft, and the edit is saved
with the write.

## After the commit

`:committed` handlers run after the outermost transaction commits, and never
after a rollback. If one throws, the write is kept and the call rejects with an
`AfterCommitError`, whose `result` holds what the write returned:

```ts
try {
	await Post.create(data);
} catch (error) {
	if (error instanceof AfterCommitError) {
		const post = error.result as Post;
		console.error(error.failures);
	}
}
```

You don't need events to update the UI; collections and models on screen update
by themselves.

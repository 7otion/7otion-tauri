# State

A store is a class in a `.svelte.ts` file, using Svelte's own `$state` and
`$derived`. The library adds live queries, values persisted across runs, and a
lifetime.

```ts
// library.svelte.ts
import { ConnectionStore } from '@7otion-tauri/orm';

export class Library extends ConnectionStore {
	search = $state('');
	readonly view = this.stored<'grid' | 'list'>('view', 'grid', {
		validate: value => value === 'grid' || value === 'list',
	});
	readonly files = this.query(() => {
		const all = File.query().orderBy('created_at');
		return this.search
			? all.where('name', 'LIKE', `%${this.search}%`)
			: all;
	});
	readonly filesByOwner = $derived(this.files.collection.groupBy('owner_id'));
}
```

```svelte
<script lang="ts">
	import { Library } from '../stores/library.svelte';

	const library = Library.get();
</script>

<input bind:value={library.search} />
{#each library.files as file (file.id)}
	<FileCard {file} />
{/each}
```

Stores are never created with `new`. `Library.get()` creates one on first call
and returns the same one afterwards. Actions are plain methods. A store can use
another one with `Other.get()`.

| field                                 | what it is                     |
| ------------------------------------- | ------------------------------ |
| `$state(initial)`                     | a value you write              |
| `$derived(expression)`                | a value computed from others   |
| `this.stored(key, initial)`           | a value kept across runs       |
| `this.query(() => Model.query()…)`    | a live query                   |
| `this.counted(() => Model.query()…)`  | a live row count               |
| `this.summed(() => …, 'column')`      | a live sum                     |
| `this.averaged(() => …, 'column')`    | a live average, null when none |
| `this.minimum(() => …, 'column')`     | a live smallest value or null  |
| `this.maximum(() => …, 'column')`     | a live largest value or null   |
| `this.loaded(async () => …, initial)` | what an async function answers |

### Two stores that use each other

`Other.get()` in a field runs while the store is being constructed, so two stores
can't keep each other that way: each would construct the other before either
exists, and the call stack overflows. Keep one side, or both, with `lazy()`. It
returns a function that asks for the store when it's called:

```ts
class Library extends ConnectionStore {
	readonly #groups = Groups.lazy();
	readonly grouped = $derived(this.files.rows.filter(file => this.#groups().has(file)));
}

class Groups extends ConnectionStore {
	readonly #library = Library.lazy();
	has(file: File): boolean { … }
}
```

Call it in methods, `$derived`, queries and effects, which run after both
constructors returned; calling it in a field initializer would construct the
other store right away again. Each call asks again, so a store for the whole
app that keeps a connection store gets the current database's one. A tab store
keeps the tab it was asked in; outside a component, pass the scope:
`Search.lazy(scope)`.

## Queries

A query loads itself and re-runs when state it reads changes, such as `search`
above. While a load is running, only the latest change is applied, so typing
doesn't fire a query per keystroke.

```ts
library.files.rows; // empty until the first load
library.files.first; // first row or null
library.files.collection; // the Collection
library.files.loaded;
library.files.error;
await library.files.settled();
```

A query is iterable, so `{#each library.files as file}` works directly.

A query built again into the same statement, with the same relations to load,
keeps its collection and asks for nothing. An id list held as an array can be
read as it is, even when each change makes a new array of the same ids:

```ts
readonly covers = this.query(() =>
	Image.query().whereIn('id', this.selected.map(entry => entry.cover_id)),
);
```

A constraint on a relation to load is compared by the statement it built when
the query was asked for, so one that reads state is asked again once that
changes and the query is built again.

A component can also own a query with `new Query(() => …)`, a count with
`new Count(() => …)`, and another aggregate with
`new Aggregate(() => …, query => query.liveSum('size'), 0)`, where the last
argument shows until the first load. Each ends with the component.

### Counts and other aggregates

`this.counted()`, `this.summed()`, `this.averaged()`, `this.minimum()` and
`this.maximum()` ignore limit and offset, so a page and its totals can share a
query. Each is read again when state its query reads changes, and `current`,
`loaded`, `error` and `settled()` work as on a query:

```ts
class Library extends ConnectionStore {
	page = $state(1);
	readonly #perPage = 50;

	private matching() {
		return Entry.query().orderBy('title');
	}

	readonly entries = this.query(() =>
		this.matching()
			.limit(this.#perPage)
			.offset((this.page - 1) * this.#perPage),
	);
	readonly total = this.counted(() => this.matching());
	readonly words = this.summed(() => this.matching(), 'word_count');
	readonly pages = $derived(Math.ceil(this.total.current / this.#perPage));
}
```

## Loaded values

`this.loaded(load, initial)` holds what an async function answers, for what a
query cannot give: rows read with `rows()`, a file the app measures, several
reads put together. It runs when the store is made, and again when state it read
**before its first `await`** changes; what it reads after that is not followed.
A run that a later one overtook never lands, whichever answers first.

```ts
class Report extends ConnectionStore {
	folder = $state<number | null>(null);

	readonly sizes = this.loaded(async () => {
		const folder = this.folder; // followed
		if (folder === null) return [];
		return File.query()
			.where('folder_id', folder)
			.select('kind')
			.selectRaw('SUM(size) AS bytes')
			.groupBy('kind')
			.rows<{ kind: string; bytes: number }>();
	}, []);
}
```

```ts
report.sizes.current; // [] until the first run answers
report.sizes.loading; // true while the latest run is out
report.sizes.error; // what the latest run rejected with, or null
await report.sizes.settled();
```

To follow more state, read it before the first `await`. To run again after
writes, name the models in `reads`: every commit that inserted, updated or
deleted rows of one of them runs it once more, however many rows it wrote and
whichever way it wrote them. A rolled-back transaction runs nothing. A model
over a view stands for the tables its own `reads` names.

```ts
readonly counts = this.loaded(
	async () =>
		Entry.query()
			.select('type_id')
			.selectRaw('COUNT(*) AS entries')
			.groupBy('type_id')
			.rows<{ type_id: number; entries: number }>(),
	[],
	{ reads: () => [Entry] },
);
```

A model may also be named with the columns that decide the value:
`Asset.reading('kind', 'size', 'entry_id')`. A commit then runs it again when
it created or deleted rows of that model, or updated one of those columns; a
commit that only updated other columns of its rows is passed over, and the
database is not asked. `Asset.reading()` with no column follows only rows that
come and go, and `Asset.updating('size')` only updates of `size`. The columns
are checked against the model's own, and a model over a view is named alone,
standing for what its `reads` names with its columns.

```ts
readonly sizes = this.loaded(
	async () =>
		Asset.query()
			.select('kind')
			.selectRaw('SUM(size) AS bytes')
			.groupBy('kind')
			.rows<{ kind: string; bytes: number }>(),
	[],
	{ reads: () => [Asset.reading('kind', 'size')] },
);
```

Every write says which columns it changed, a query's `update()` included, so
the rule holds whichever way the rows were written.

Both work together: the value runs again for the state it read and for the
writes. A component can own one with `new Loaded(load, initial, options)`; it
ends with the component, and a store's ends with the store.

## When a load fails

A query, a count or aggregate, and a loaded value load by themselves, so no
caller awaits them. A load that fails keeps what was shown before, holds the
error in `error` for markup that shows it, and hands it once to
`Unawaited.report`. A query that throws as it is built is a load that failed.
`settled()` resolves all the same. By default the error
becomes a rejection nobody handles, as a failed call nobody awaited would, so
an app that sets nothing still sees it in the console and in its own
`unhandledrejection` listener. To show or log it another way, set the hook once
at startup:

```ts
import { Unawaited } from '@7otion-tauri/orm';

Unawaited.report = error => toast.error(String(error));
// Unawaited.uncaught is the default, to go back to.
```

A hook that throws leaves its error and the one it was given uncaught.

A run that a later one overtook, or one still out when its owner ended,
reports nothing: its answer would never be shown. A live value asking again
by itself, for a commit it was read too early to see, reports the same way.
One put right after a commit does not: its failure rejects the write that
committed, as an `AfterCommitError` whose failures name `collections`, so it
reaches the caller of the write; the next commit to its models reads it anew.
If its owner ended before it failed, the
write is not failed for it.

Closing a database ends its connection and tab stores before anything else,
so what they still had out reports nothing, whether it was queued, sent, or
waiting for the check that runs before first use. Nor does a loaded relation
that was being read again, or fail the write it was read for. A value that outlives its
database, one a component made or a store for the whole app holds, reports
the failure once: it can no longer be kept right. A statement already sent
when the database closed is still answered, by its rows or by the crate's
refusal of the closed handle; none is left waiting.

In tests, `reported()` from the test kit collects what was handed over in
place of the default ([Testing](testing.md#4-writing-tests)).

## Persistence

```ts
library.view.current; // 'grid'
library.view.current = 'list'; // saved, to localStorage unless told otherwise
```

Values are replaced as a whole; mutating a stored array in place isn't saved.
`validate` falls back to the initial value when what's stored is no longer
valid.

Keys of a connection store are prefixed with the database's `namespace`, so
each project keeps its own values. A tab store's have the name given to its
`TabScope` after that, so tabs given one name share what they keep. A `Store`'s
have no prefix. `Stored.erase('alpha.')` removes everything
under a prefix.

### Where values are kept

`localStorage` is the default. Another place is a `StoredBackend`: three
synchronous calls over JSON text by key. Reads are synchronous so a store has
its values the moment it is made; a backend over something slower loads what
it needs first and writes behind.

```ts
import { Stored, type StoredBackend } from '@7otion-tauri/orm';

class SettingRows implements StoredBackend {
	constructor(private readonly kept: Map<string, string>) {}

	read(key: string): string | null {
		return this.kept.get(key) ?? null;
	}

	/** Null removes the key. */
	write(key: string, raw: string | null): void {
		if (raw === null) this.kept.delete(key);
		else this.kept.set(key, raw);
		void Setting.keep(key, raw);
	}

	erase(prefix: string): void {
		for (const key of [...this.kept.keys()]) {
			if (key.startsWith(prefix)) this.write(key, null);
		}
	}
}

Model.connect(database);
const rows = await Setting.query().toArray();
Stored.backend = new SettingRows(
	new Map(rows.map(row => [row.key, row.value])),
);
// The stores built from here on keep their values in the rows.
```

Set `Stored.backend` before the stores that keep values are built. Each value
keeps the backend it was made with, and `Stored.erase` erases through the one
set now. `Stored.local` is the default, to go back to. `localStorage` failing
(full, blocked) keeps nothing and breaks nothing; another backend that throws
makes the assignment throw, and the value stays what it was. In tests, set a backend in `beforeEach` and put
`Stored.local` back after.

## Effects

Create effects and queries in the constructor or as fields, not in methods:

```ts
constructor() {
	super();
	$effect(() => {
		if (this.files.loaded && !this.files.rows.includes(this.selected!)) this.selected = null;
	});
}
```

## How long a store lives

| extends           | lives                                      |
| ----------------- | ------------------------------------------ |
| `Store`           | for the whole app                          |
| `ConnectionStore` | while the current database stays connected |
| `TabStore`        | while its `TabScope` (one tab) is open     |

Connecting another database, calling `Model.disconnect()` or closing the database
ends every connection store and every `TabScope`. The next `get()` creates a
fresh connection store for the new database; a tab needs a new `TabScope`.

When switching projects, key the project's pages on the open project, so they
are recreated and pick up the new stores:

```svelte
{#if projects.open}
	{#key projects.open}
		<ProjectPages />
	{/key}
{/if}
```

### A store per tab

For apps where pages open as tabs, a `TabStore` gives each tab its own
instance. Create a `TabScope` per tab:

```svelte
<!-- tab.svelte -->
<script lang="ts">
	import { TabScope } from '@7otion-tauri/orm';
	import { onDestroy } from 'svelte';

	const scope = new TabScope('library').provide();
	onDestroy(() => scope.end());
</script>

<LibraryPage />
```

```ts
// search.svelte.ts
import { TabStore } from '@7otion-tauri/orm';

export class Search extends TabStore {
	term = $state('');
	readonly files = this.query(() =>
		File.query().where('name', 'LIKE', `%${this.term}%`).orderBy('name'),
	);
}
```

`Search.get()` inside the tab returns that tab's instance. Outside a component,
pass the scope: `Search.get(scope)`.

Tabs that stay mounted while hidden keep their queries correct, and pay for it
after every commit. A store whose queries cost, and which nothing reads while
its tab is hidden, can wait instead: tell the scope when the tab is in front,
and set `pausesHidden`:

```ts
const scope = new TabScope('library', () => activeTab.id === tab.id).provide();
```

```ts
export class Search extends TabStore {
	protected static override readonly pausesHidden = true;
}
```

While the tab is hidden, its queries, counts and loaded values made in fields
or the constructor ask nothing after a commit. When the tab shows, those a
commit concerned ask once.

Relations loaded on the rows with `with()` do not pause. A row is one instance
wherever it is shown, so another tab may be showing the same `album.songs`, and
a commit that concerns it still asks for it.

# Querying

```ts
const users = await User.query()
	.where('active', true)
	.where('age', '>=', 18)
	.orderBy('name')
	.limit(20)
	.get();
```

Queries are immutable: every method returns a new query, so a base query can be
reused safely.

```ts
const active = User.query().where('active', true);
const adults = await active.where('age', '>=', 18).get();
const total = await active.count(); // still just `active`
```

Column names and value types are checked by TypeScript.

A query names the model it reads as `query.model`, so a helper handed a query
finds the table there (`query.model.table.name`) instead of being told it. Its
type is `ModelQuery<Post>`.

## Finding

```ts
await User.find(1); // User | null
await User.findOrFail(1); // throws ModelNotFoundError
await User.all();

await User.query().where('email', email).first();
await User.query().where('email', email).firstOrFail();
await User.query().where('email', email).exists();
```

## Collections

`get()` and `all()` return a live `Collection`: rows that start matching the
query join it, rows that stop matching leave, and the order is kept.

```ts
const open = await Task.query().where('done', false).orderBy('due').get();

await Task.create({ title: 'Call Ann', done: false }); // now in `open`
await open.first!.update({ done: true }); // gone from `open`
```

A written row is judged against the query in memory and put in its place, with
the relations the query loads, without reading the list again. The query is
read again when the row's fate depends on something the judge does not decide:
`LIKE`, raw SQL, `whereHas`, `whereTranslation`, a `whereIn` given a query, a join, `distinct`, raw
ordering, a JSON or custom column, or values of different types. A query with a
limit or offset is read again when a written row matches it, one with an offset
also when a column it filters or sorts by changed on any row, and one with a
`selectRaw` when a row is created or such a column changed. Declare `nocase()`
on every `COLLATE NOCASE` column, since the judge compares as the declaration
says.

Rows selected without their primary key are copies no write reaches, so such a
query is read again after every write to its table.

```ts
open.length;
open.first; open.last; open.at(0);
for (const task of open) { … }
open.find(task => task.id === 7);
open.pluck('title'); // string[]
open.keyBy('id'); // Map<number, Task>
open.groupBy('owner_id'); // Map<number | null, Task[]>
open.map(…); open.filter(…); open.sortBy('title', 'desc'); // plain arrays
open.toArray(); // a plain copy
```

`release()` stops a collection from following changes. If you only need the
rows once, use `toArray()` on the query instead of `get()`:

```ts
const tags = await Tag.query().whereIn('id', ids).toArray(); // Tag[]
```

## Conditions

```ts
query.where('name', 'Ann');
query.where('age', '>', 30); // = != <> > >= < <= LIKE NOT LIKE
query.where('email', null); // IS NULL
query.orWhere('role', 'admin');
query.whereNot('role', 'guest');

query.whereIn('id', [1, 2, 3]);
query.whereNotIn('id', [4]);
query.whereNull('deleted_at');
query.whereNotNull('deleted_at');

query.whereKey(7);
query.whereAttributes({ role: 'admin', active: true });
```

Each but `whereKey` and `whereAttributes` has an `or` variant. Values are
converted the way the column stores them, so a `Date` or a boolean works as
expected. Passing `undefined` throws.

### Long lists

A `whereIn` or `whereNotIn` list may be any length:

```ts
await Post.query().whereIn('id', selection).delete(); // 40,000 ids is fine
```

Up to 1,000 values bind one by one, as `IN (?, ?, …)`. A longer list binds as
one JSON array, read back with `IN (SELECT +value FROM json_each(?))`. It stays
one statement, so ordering, limits, counts, `update()`, `delete()`, `whereHas`
and live queries need no splitting, and a key or indexed column is still looked
up by its index. In both forms a null in a `whereIn` list matches the rows
holding NULL, and one in a `whereNotIn` list leaves them out.

A list holding bytes always binds one by one, since JSON has none, and SQLite
takes at most 32,766 values in one statement; past that the statement is
refused before it is sent.

### By the values another query selects

```ts
User.query().whereIn(
	'id',
	Post.query().select('user_id').where('published', true),
);
// WHERE id IN (SELECT posts.user_id FROM posts WHERE published = ?)
```

`whereIn`, `orWhereIn`, `whereNotIn` and `orWhereNotIn` take a query that
selects one column, and such queries nest; as in SQL, a null the query selects
leaves `NOT IN` matching no row. Where `whereHas` asks a correlated `EXISTS` for every row of the
outer table, `IN` reads the inner query once and looks the outer rows up by
the column, so it is the faster form when the inner query is small and the
outer table large and keyed on that column. A live value follows the inner
table through the columns its conditions, order and selection read.

### Groups

```ts
query
	.where('active', true)
	.where(group => group.where('role', 'admin').orWhere('age', '>', 60));
// WHERE active = ? AND (role = ? OR age > ?)
```

A group takes every condition the query takes, `whereHas`, `orWhereHas`,
`whereDoesntHave` and `orWhereDoesntHave` among them, and groups nest:

```ts
User.query()
	.where('active', true)
	.where(group =>
		group
			.whereHas('posts', posts => posts.where('published', true))
			.orWhere('role', 'admin'),
	);
// WHERE active = ? AND (EXISTS (SELECT 1 FROM posts WHERE …) OR role = ?)
```

The `EXISTS` is the one the query itself writes, and a live query, count or
sum follows the related table just as it does there.

### By a related table

```ts
User.query().whereHas('posts');
User.query().whereHas('posts', posts => posts.where('published', true));
User.query().whereDoesntHave('posts');
User.query().whereHas('posts.comments');
```

`orWhereHas` and `orWhereDoesntHave` exist too, and all four work inside a group
([Groups](#groups)). Not supported for `morphTo`, nor for a relation of a model
to itself, except a `belongsToMany`.

### By a translation

```ts
Recipe.query().whereTranslation('fr', 'outdated');
Recipe.query().whereTranslation('fr', 'missing', 'title');
```

The rows whose text in a language is missing, outdated or current
([Translations](translations.md#what-is-left-to-do)).

`Recipe.query().in('fr')` reads the whole query in French: its conditions, its order and its rows
([Showing or exporting in one language](translations.md#showing-or-exporting-in-one-language)).

## Selecting, ordering, joins

```ts
query.select('id', 'name');
query.distinct();
query.orderBy('created_at', 'desc');
query.limit(10).offset(20);

query.join('posts', 'posts.user_id', '=', 'users.id');
query.leftJoin('profiles', 'profiles.user_id', '=', 'users.id');
query.rightJoin('teams', 'teams.id', '=', 'users.team_id');
```

With a join, qualify column names both tables share (`'posts.id'`). To read one of
them into a model, give it another name: `selectRaw('posts.id AS post_id')`. Under
the name of one of the model's own columns it would change the row the whole page
shows, so `get()` and `first()` refuse it; `rows()` reads it.

A live list with a join does not follow writes to the joined table. To filter by
related rows use `whereHas`, which does.

A row read with `select()` holds only those columns, and reading another one
throws. A later read of the row with more columns fills them in on the same
instance, so a list can leave a wide column out and a detail view can read the
row whole.

## Aggregates

```ts
await query.count();
await query.sum('age');
await query.avg('age');
await query.min('created_at');
await query.max('created_at');
await query.pluck('email');
await query.value('email');
await query.paginate(2, 20); // { data, total }, pages start at 1
```

The first five ignore a limit and offset, and throw on a `distinct()` query. The
`data` of a page is a live collection; its `total` is not.

`count`, `sum`, `avg`, `min` and `max` have a live form that stays up to date:

```ts
const open = await Task.query().where('done', false).liveCount();
open.current;
open.release();

await query.liveSum('age');
await query.liveAvg('age');
await query.liveMin('created_at');
await query.liveMax('created_at');
```

A created or deleted row the query does not match asks for nothing, and a count
takes a matching one without asking.

## Grouped queries

```ts
const perUser = await Post.query()
	.select('user_id')
	.selectRaw('COUNT(*) AS posts')
	.groupBy('user_id')
	.having(group => group.whereRaw('COUNT(*) > ?', [1]))
	.rows<{ user_id: number; posts: number }>();
```

Grouped rows aren't models, so read them with `rows()`, `pluck()` or `value()`.
Where a raw selection is named as a column is, as in `SUM(amount) AS amount`,
`pluck('amount')` and `value('amount')` read the raw selection.

## Raw fragments

```ts
query.whereRaw('lower(name) = ?', ['ann']);
query.selectRaw('price * ? AS gross', [1.2]);
query.havingRaw('SUM(total) > ?', [100]);
query.orderByRaw('CASE WHEN pinned THEN 0 ELSE 1 END');
```

Always bind values with `?`; never build raw SQL from user input.

The library cannot read a fragment, so a live query, count or sum holding a
`whereRaw` or an `orderByRaw` asks again after every write to its table, and
does not follow another table the fragment reads at all. Name what the fragment
reads, and it follows exactly that: the query's own columns by name, other
models as `reads` takes them, alone or with their columns
([State](state.md#loaded-values)):

```ts
query.whereRaw('lower(name) = ?', ['ann'], { reads: ['name'] });
query.orderByRaw('length(title) DESC', [], { reads: ['title'] });
User.query().whereRaw(
	'EXISTS (SELECT 1 FROM posts WHERE posts.user_id = users.id AND posts.published)',
	[],
	{ reads: ['id', Post.reading('user_id', 'published')] },
);
```

An update that changes none of the columns named is passed over; created and
deleted rows are followed as before, since the fragment cannot be judged in
memory. The column names are checked against the model. `selectRaw` decides no
row of a live query, and `havingRaw` belongs to a grouped query, read with
`rows()`, so neither takes `reads`.

## Inside a transaction

Pass the handle to the final call:

```ts
await db.transaction(async tx => {
	const user = await User.find(1, tx);
	const posts = await Post.query().where('user_id', 1).get(tx);
});
```

A collection read with `tx` is a snapshot: it follows no write.

See [Transactions](transactions.md).

# Translations

Text columns a file holds in several languages. The migration says which:

```rust
schema.create("projects", |table| {
    table.uuid_id();
    table.text("title").unique().translated();
    table.text("about").translated();
    table.recorded();
});
```

The model is written as if there were no translation, and reads and writes the text
in the main language. The translations are kept in the same file, in tables of the
crate's own ([the crate's README](../../backend/README.md#translated-columns)).

## The main language

```ts
Model.connect(new Database({ path, migrations: 'app', mainLanguage: 'en' }));
```

`mainLanguage` is the language the rows themselves are written in. It is for a file
that has none yet: the file keeps it from then on, whatever it is opened with later,
until [`changeMain`](#changing-the-main-language) gives it another. A
code is any text that is not empty; which ones there are is the app's to say.

A file that translates nothing ignores it.

## The languages of a file

```ts
const { languages } = Model.database;

await languages.add('fr');
await languages.add('ar');

languages.main; // 'en'
languages.all; // ['en', 'fr', 'ar']

await languages.remove('ar');
```

| member                | does                                                               |
| --------------------- | ------------------------------------------------------------------ |
| `main`                | the main language, or null for a file that has none                |
| `all`                 | the main language, then the others in the order you added them     |
| `add(code, tx?)`      | gives the file a language                                          |
| `remove(code, tx?)`   | deletes the language with all its texts                            |
| `changeMain(code)`    | makes another language [the main one](#changing-the-main-language) |
| `progress(code, tx?)` | counts [what is left to translate](#what-is-left-to-do)            |

- `main` and `all` are live, and null and empty until the database is open. They show
  what is committed: a language added in a transaction is in `all` once it commits.
- Where a translated table is recorded, adding and removing are steps of the
  [history](history.md). Undoing a removal brings the language back in its place, with
  the texts of the recorded tables.
- A language Rust adds or removes shows by itself.

These throw an `OrmError`:

- adding a language the file has, or an empty code
- removing one it has not, or the main language
- adding or removing in a file without a main language
- adding or removing in a file that translates nothing

## A row in another language

```ts
const recipes = await Recipe.query().withLanguages('fr').toArray();
const french = recipes[0].in('fr');

french.title; // the French title, or the base text while there is none
french.minutes; // as the recipe has it
french.language; // 'fr'
recipes[0].language; // 'en', the main language
```

`french` is the recipe's French version. It shows every column of the row, with the
translated ones in French.

| call                              | does                                                            |
| --------------------------------- | --------------------------------------------------------------- |
| `query.withLanguages('fr', 'ar')` | loads those versions of every row the query reads               |
| `row.loadLanguages('fr', 'ar')`   | the same for a row you have, and reads again what it had        |
| `row.in('fr')`                    | the version that was loaded; the row itself in its own language |
| `row.language`                    | the language the row or the version shows                       |

- `in()` fetches nothing, so markup can call it. A language that was not loaded is an
  error that says how to load it, and what caught that error runs again once it is.
- `withLanguages` takes one statement per language, however many rows there are. It works
  with `get`, `first` and `paginate` too, and in the constraint of a relation:

    ```ts
    Chapter.query().with({ recipes: query => query.withLanguages('fr') });
    ```

- A row that joins a live collection later has its languages loaded as well.
- The relations of a version are versions too: `await french.load('steps')` gives the French
  steps. `with` on the query loads those of the row itself; to have both, read the French
  ones [in a query of their own](#showing-or-exporting-in-one-language).
- A row has one version per language: whoever loads it again gets the same object.
- A model without translated columns has versions too, which show what the row does. A
  [model over a view](models.md#models-over-views) has none.
- `refresh()` reads the loaded versions again with the row.

### A version follows its row

A version shows what is committed, as the row does. It changes with

- a write to the row: a new base text shows wherever that language has no translation
- a translation saved through it, or written by Rust
- [undo and redo](history.md) of either
- the row or the language being deleted: `exists` is then false, and undo brings the same
  object back

Translations written by the page's own raw SQL are not followed, as no raw SQL is.

### Inside a transaction

```ts
await db.transaction(async tx => {
	const recipe = await Recipe.query().withLanguages('fr').firstOrFail(tx);
	await recipe.update({ title: 'Leek soup' }, tx);
	await recipe.loadLanguages(tx, 'fr'); // now shows it
});
```

`loadLanguages` takes the handle first, as `save` does. A version read with it belongs to
the transaction, and shows what the transaction wrote before it was loaded.

## Translating

```ts
const french = recipe.in('fr');

french.title; // what it shows: 'Tarte', or the base text while there is no French
french.draft().title; // the translation itself: 'Tarte', or null while there is none

french.draft().title = 'Tarte aux pommes';
french.isDirty; // true
await french.save();

await french.update({ about: 'Une tarte.' });
```

A version has unsaved edits of its own: `draft`, `isDirty`, `getPending`, `discard` and
`save` on it are about its translations, and on the row about the base texts.

- The draft of a missing text is empty, so a field bound to it is too. Show the base
  text beside it:

    ```svelte
    <input bind:value={french.draft().title} placeholder={recipe.title} />
    ```

- The very words of the base text are a translation, once saved.
- Saving `''` takes the translation away, and the version shows the base text again. On a
  text that is missing it is no edit.
- Saving leaves the row as it is, its `updated_at` included.
- Each translation is kept with the base text it was made from, as the database has it
  when it is saved.

### The rules

A translation goes through the rules of its column.

- Its [mutator](models.md#mutators) and `oneOf` apply, so list the words of every
  language in `oneOf`. A mutator is not called with null, which is no text.
- Saving is an update of the model: `save` and `update` [events](events.md) run with the
  version, and `changes` holds the texts written. `from` is null where there was none,
  and `to` is `''` or null where one is taken away. `create` and `delete` events never
  run.
- `unique()` holds within a language, over several columns too, as one title per chapter.
  A text another row has in it is a `DatabaseError` with `code: 'unique'` and the column
  in `columns`. The base text of another row is in nobody's way.

A handler tells the language it is given by `language`:

```ts
static readonly events: ModelEvents<Recipe> = {
	'save:before': (written, tx) => {
		for (const [recipe, changes] of written) {
			if (recipe.language === Model.database.languages.main) countWords(recipe, tx);
		}
	},
};
```

### What a version refuses

A version is not a row of its own. These throw an `OrmError`:

- changing a column that is not translated: change it on the row. A mutator or a
  `:before` handler that sets such a column asks for `language` first
- creating or deleting one: create or delete the row, or take a translation away with
  `clear`
- saving one whose row or language is gone
- giving it to `updateMany`, `deleteMany` or `sync` of the model. Save several versions
  together in a [transaction](transactions.md)
- giving a relation its members with `sync`: sync it on the row

## Outdated translations

Each translation is kept with the base text it was made from, so the file knows which ones
no longer fit:

| status     | means                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------- |
| `missing`  | there is a base text, and no translation of it                                           |
| `current`  | it was made from the base text as it is now; or the base text is empty and there is none |
| `outdated` | it was made from a base text that says something else now                                |

```ts
french.translationStatus('title'); // 'missing' | 'current' | 'outdated'
french.madeFrom('title'); // the base text it was translated from, or null

await french.confirm('title'); // it is right as it is
await french.clear('title'); // back to missing

await recipe.confirmTranslations('title'); // in every language at once
```

```svelte
{#each recipes as recipe (recipe.id)}
	{@const french = recipe.in('fr')}

	<p>{recipe.title}</p>
	<input bind:value={french.draft().title} placeholder={recipe.title} />

	{#if french.translationStatus('title') === 'outdated'}
		<p>Translated from: {french.madeFrom('title')}</p>
		<button onclick={() => french.confirm('title')}>Still right</button>
	{/if}
{/each}
```

- `translationStatus` and `madeFrom` fetch nothing and are live, whoever changed the base
  text or the translation. They show what is saved, not what the draft holds.
- A base text changed back to what the translation was made from makes it `current` again.
- An empty base text needs no translation. One that was emptied after it was translated
  leaves its translations `outdated`.
- `confirm` changes no text, so no event and no mutator runs. A missing translation becomes
  the words of the base text, as for a name that is the same in both languages. Unsaved
  edits stay.
- `clear` is a save of nothing: `save` and `update` events run, with null in `to`. It drops an
  unsaved edit of that column.
- `confirmTranslations` is asked of the row itself, for a corrected comma. It confirms every
  translation of the column, one that was outdated before included. A missing one stays
  missing, and no event runs.
- All three take a transaction's handle last, and are steps of the history where the table is
  recorded.

Asking the row for the status of a text is an `OrmError`, since its texts are the base texts;
so is naming a column that is not translated.

### What is left to do

```ts
await Recipe.query().whereTranslation('fr', 'outdated').toArray();
await Recipe.query().whereTranslation('fr', 'missing', 'title').count();

await languages.progress('fr'); // { texts: 240, missing: 12, outdated: 3 }
```

`whereTranslation(language, status, column?)` keeps the rows whose translation is in that
status. Without a column, any translated one may be. It goes with every other condition, in
groups and within `whereHas` too, and `orWhereTranslation` is there as well:

```ts
Recipe.query()
	.where('chapter_id', chapter.id)
	.where(group =>
		group
			.whereTranslation('fr', 'missing')
			.orWhereTranslation('fr', 'outdated'),
	);
```

A live list or count follows it: a base text that changes, a translation saved, confirmed or
cleared, undo, and a write from Rust.

`progress` counts over every translated column of the file. `texts` are all of them but the
empty base texts that have no translation; `missing` and `outdated` are how many of those are
so, the same ones `whereTranslation` finds. It is the number at that moment: read it
again, or use a live count.

Both refuse the main language and one the file has not, and `whereTranslation` a model or a
column that is not translated.

## Showing or exporting in one language

A page or an export that shows one language names it in the query:

```ts
const steps = await Step.query().in('fr').with('recipe.chapter').toArray();

steps[0].text; // the French text, or the base text while there is none
steps[0].recipe.title; // the French title
steps[0].recipe.chapter.title; // and so on, through every relation

await Recipe.query().in('fr').where('title', 'Tarte').first(); // filtered in French
await Recipe.query().in('fr').orderBy('title').get(); // sorted in French, and live
```

An app whose readers choose the language they read in passes that choice:

```ts
readonly recipes = this.query(() =>
	Recipe.query().in(settings.language).orderBy('title'),
);
```

- The rows are the versions `row.in('fr')` gives, and so are those of every relation, behind
  a model without translated columns too.
- Conditions, sorting, aggregates, `whereHas`, joins and raw fragments go by the texts shown,
  whether they stand before `in` or after it.
- Without an order the rows come in any: often in that of an indexed translated column, and not
  in that of the app's own query. As for any list, ask for the order you want with `orderBy`.
- A missing text shows the base text, and an outdated one is still shown. An export that must
  not do that looks for them first with [`whereTranslation`](#what-is-left-to-do), or asks each
  row with `translationStatus`.
- In the main language it is the app's own query, with the rows themselves.
- A collection, a count and the other aggregates follow what a version follows.
- `rows()` answers what the database has beside each text as well: `title$text` is the
  translation, `title$from` what it was made from, `title$status` its status.
- `update()` writes the translations of the rows it matches. `delete()` is refused, as deleting
  a version is.

A query within the query reads in the same language, unless it names one itself. So the rows
in the main language can be found by their French:

```ts
Recipe.query().whereHas('steps', steps =>
	steps.in('fr').where('text', 'Couper'),
);
```

A `FROM` written in a raw fragment reads the base texts.

These throw an `OrmError` when the query runs:

- a language the file has not
- a [model over a view](models.md#models-over-views), which has no versions, and a relation of
  a version to one
- `withLanguages` beside it: the other languages are asked of the row
- `in` another language in the constraint a relation is loaded with

## Changing the main language

For an author who began in English and goes on in French:

```ts
await languages.changeMain('fr');

languages.main; // 'fr'
recipe.title; // the French text, now the row's own
recipe.in('fr'); // the recipe itself
```

The French texts become the base texts, and the English ones translations of them. A
translation in a third language that was current stays so, and an outdated one stays
outdated. What the page shows follows, and the app's own pages read and write French from
then on.

- It is one step of the [history](history.md) where the tables are recorded, and undo takes
  all of it back. As undo, it is not called inside a transaction.
- A query of a [store](state.md#queries) that is read `in` a language runs again by itself. A
  list you read with `get()` in a language before the change is stale: read it again.
- Another window of the app is told, and shows it too. Only the window that changes it is
  asked for unsaved edits.

It is refused, and nothing is written, while

- a text has no translation in that language. This is a `DatabaseError` with
  `code: 'misuse'`, which counts them and names the first. Outdated ones do not stop it, and
  an empty base text needs none
- a row of a translated table, or a version of one, has an unsaved edit, which would come to
  mean another language. This is an `OrmError`: save or discard the edit. `Model.unsaved()`
  lists them

## Undo

Where the table is recorded, a saved translation is a step of the [history](history.md)
like any other. What the history answers says which language a change was in:

```ts
const [{ model }] = await history.undo();
model.language; // 'fr'

await history.changes(step);
// { table: 'recipes', model: Recipe, key: { id: 1 }, language: 'fr', kind: 'updated',
//   before: { title: null, title$from: null },
//   after: { title: 'Tarte', title$from: 'Pie' } }
```

A translation is named by its row, never as a row of its own: making one and taking one
away are `updated`, and a missing one is null. `title$from` is the base text it was made
from.

## Its limits

- TypeScript does not know which columns are translated: only the migration says it. So
  naming a column that is not translated is an error when it runs, not while it is typed.
  And `french.draft().title` is typed as the column is, though it is null while there is no
  translation.
- Raw SQL and Rust models read and write the base text.
  [The crate's README](../../backend/README.md#translated-columns) says where the
  translations are.
- Only text columns are translated.
- A missing text shows the base text, never a third language.
- `language`, `translationStatus`, `madeFrom`, `confirm`, `clear`, `in`, `loadLanguages` and
  `confirmTranslations` cannot name a column or relation of any model
  ([Models](models.md)).

## What it costs

- Where it is not used it costs nothing: the app's own queries are the ones they were.
- Finding and sorting by a translated column that has an index costs about twice what it
  does by the base text.
- Reading every row of a large table in a language, and counting them, cost much more: each
  row is looked up in several places over the file. SQLite's own cache is 2 MB by default.
  On a file much larger than that, give it more:

    ```ts
    new Database({ path, pragmas: { cache_size: -65536 } }); // 64 MB
    ```

    In our measurements both then took about a tenth to a quarter of the time.

- A new row of a table whose translated column has an index gets its shown text in every
  other language at once, so inserts there cost a few times more. A table whose translated
  columns have no index pays nothing.
- A translation takes the room of two texts: its own and the one it was made from. A missing
  one takes none, but for the shown text of a column with an index.

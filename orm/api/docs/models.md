# Models

```ts
import { Column, Model } from '@7otion-tauri/orm';

class User extends Model<typeof User.schema> {
	static readonly schema = this.define({
		table: 'users',
		columns: {
			id: Column.integer().primary().generated(),
			name: Column.text(),
			email: Column.text().nullable(),
			active: Column.boolean(),
			settings: Column.json<{ theme: string }>(),
			created_at: Column.date('unix'),
			updated_at: Column.date('unix'),
		},
		timestamps: true,
	});

	static readonly mutators = this.mutate({
		name: value => value.trim(),
	});

	get label(): string {
		return `${this.name} <${this.email ?? 'no email'}>`;
	}
}
```

The class must name its own schema in `extends`; that is where the column types
come from. Declare `schema` before the other statics.

Don't redeclare columns as class fields (`id!: number`); that hides the column,
and the ORM throws when it sees it.

A column or relation can't have the name of something every model has, such as `save`,
`exists` or `draft`. The names for [translations](translations.md) are among them: `in`,
`language`, `loadLanguages`, `translationStatus`, `madeFrom`, `confirm`, `clear` and
`confirmTranslations`. The class that declares one throws.

## Reading and the draft

Columns are read-only. Edits go on the model's **draft**, and `save()` writes
them:

```ts
const user = (await User.find(1))!;
user.name = 'Annie'; // compile error

const draft = user.draft();
draft.name = 'Annie';
user.name; // still 'Ann'
user.isDirty; // true
await user.save(); // now 'Annie' everywhere
```

There is one draft per model. `discard()` drops all edits, `discard('name')`
just one. In a Svelte app an edit nobody shows any more is discarded by itself,
unless the model is held
([Svelte](svelte.md#editing-with-bind)).

JSON, date and custom values read from a model are frozen. Edit them through
the draft:

```ts
user.settings.theme = 'dark'; // throws
user.draft().settings.theme = 'dark'; // fine
```

A draft keeps JSON of its own: what is assigned to it, or put inside, is copied, so
a later change to the object given is not the draft's.

```ts
const { items } = list.draft();
items.push(item);
item.done = true; // not in the draft
items.at(-1)!.done = true; // in the draft
```

Fields a model class declares beside its columns are not on its draft, and the
methods of a class of your own in a column can't use `#private` fields there: read
both from the model.

A new model has nothing in the database yet, so read it through its draft until
it is saved.

## Mutators

A mutator transforms a value when it is assigned: on the draft, in `fill()`,
`update()`, `create()` and friends. Values read from the database are not
mutated. The second argument is the draft, so a mutator can set other columns:

```ts
static readonly mutators = this.mutate({
	title: (value, post) => {
		post.slug = slugify(value);
		return value.trim();
	},
});
```

## define() options

| option       | meaning                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `table`      | Required.                                                                                      |
| `columns`    | Required. At least one `primary()`.                                                            |
| `timestamps` | `true` for `created_at` / `updated_at`, or `{ createdAt, updatedAt }`.                         |
| `fillable`   | The only columns `fill()` and `create()` may set.                                              |
| `guarded`    | Columns `fill()` and `create()` may never set.                                                 |
| `reads`      | For a model over a view: `() => [Entry, Collection]`, the models of the tables the view reads. |

The ORM creates no tables; use the crate's
[migrations](../../backend/README.md#migrations), or `db.run` in tests.

### Models over views

```ts
class LibraryItem extends Model<typeof LibraryItem.schema> {
	static readonly schema = this.define({
		table: 'library_items',
		columns: {
			key: Column.text().primary(),
			title: Column.text(),
			favorite: Column.boolean(),
		},
		reads: () => [Entry, Collection],
	});
}
```

A view's rows are written through the tables it reads, so a commit to any model
`reads` names reads every live query, collection, count, aggregate and relation
of `LibraryItem` again, the stores' `this.query()` and `this.counted()`
included, and writing a `LibraryItem` throws. Nothing has to be refreshed by
hand.

`reads` is what makes a model a view's. Without it the model is taken for a
table: no write reaches it, so nothing of it follows any commit. Name the model
of every table the view reads, those read through a join, a subquery or another
view included; a table left out, or written with raw SQL, is not followed. A
model over another view may be named instead of that view's tables: it stands
for what its own `reads` names.

A model in `reads` may name the columns the view reads of it:

```ts
reads: () => [Entry, Asset.reading('kind', 'size', 'entry_id')],
```

A commit that created or deleted assets reads the view again, and so does one
that updated `kind`, `size` or `entry_id`; one that only updated other columns
of assets is passed over, and nothing asks the database. A model named alone
follows every column. The names are checked against the model's columns, and
`reading()` on a model over a view throws: such a model is named alone.

`updating()` names columns the same way, and passes over commits that only
created or deleted rows of the model. It is for a table the view reaches only
through a key another model in `reads` holds, where a row nothing points at
changes nothing:

```ts
reads: () => [Asset.reading('file_id'), File.updating('size', 'duration')],
```

## Columns

| factory                     | TypeScript   | stored as   |
| --------------------------- | ------------ | ----------- |
| `Column.integer()`          | `number`     | as given    |
| `Column.real()`             | `number`     | as given    |
| `Column.text()`             | `string`     | as given    |
| `Column.text<'a' \| 'b'>()` | `'a' \| 'b'` | as given    |
| `Column.uuid()`             | `Uuid`       | as given    |
| `Column.blob()`             | `Uint8Array` | as given    |
| `Column.boolean()`          | `boolean`    | `1` or `0`  |
| `Column.json<T>()`          | `T`          | JSON text   |
| `Column.date(storage?)`     | `Date`       | see below   |
| `Column.custom(codec)`      | your type    | your choice |

| modifier        | effect                                                                                                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nullable()`    | Allows `null`.                                                                                                                                                                                                                     |
| `primary()`     | Part of the primary key; several make a composite key.                                                                                                                                                                             |
| `generated()`   | On the key, the database fills it on insert, or the ORM when it is a [UUID](#uuids); on any other column, the database computes it, it is read back after every write, and it cannot be assigned; `fill()` and `create()` skip it. |
| `emptyToNull()` | Stores `''` as `NULL`.                                                                                                                                                                                                             |
| `nocase()`      | The column is `COLLATE NOCASE`.                                                                                                                                                                                                    |
| `oneOf(values)` | Takes only `values`, and is typed by them.                                                                                                                                                                                         |

Conversions apply everywhere, including values passed to `where()`.

The ORM does not read collations from the database. If a key column is
`COLLATE NOCASE`, also mark it `nocase()` so relations match it the same way.

### Listed values

```ts
export const JOB_KINDS = ['import', 'compress', 'edit'] as const;

kind: Column.text().oneOf(JOB_KINDS), // 'import' | 'compress' | 'edit'
step: Column.integer().oneOf([1, 2, 3]).nullable(), // 1 | 2 | 3 | null
```

`Column.text<'a' | 'b'>()` only types the column; `oneOf` also checks it. A row
read holding another value is refused, and the read rejects with an `OrmError`
naming the model, the column and the value. Assigning another value is a type
error, and a write of one that gets past the types (a cast, a mutator's result)
is refused before its statement is sent. `null` passes where the column is
nullable, and so does `''` where `emptyToNull()` stores it as null. Dates and
JSON are compared by what they hold. Values given to `where()` are not checked.

### UUIDs

```ts
class Line extends Model<typeof Line.schema> {
	static readonly schema = this.define({
		table: 'lines',
		columns: {
			id: Column.uuid().primary().generated(),
			scene_id: Column.uuid(),
			text: Column.text(),
		},
	});
}

const line = new Line();
line.id; // there at once, and the same once saved
```

A `generated()` UUID key is made by the ORM when it is first read, or else when the
row is saved, not by the database on insert. So a row can be told apart, as by `{#each}`, and others can point at it,
before any of them is saved:

```ts
const line = new Line().fill({ scene_id: scene.id, text: 'Fog.' });
const sound = new Sound().fill({ line_id: line.id, file: 'horn.ogg' });

await db.transaction(async tx => {
	await line.save(tx);
	await sound.save(tx);
});
```

A new row may be given another, as `create({ id, … })`; a saved one keeps its own.
They are version 7, so they sort in the order they were made: of two new rows, the one
whose `id` was read or saved first comes first.

`Uuid` is a type of its own: any other string is a type error, and refused when it
gets past the types or stands in the database. It is a string at run time, so
`===`, `Map` keys and `JSON` work as with any other.

```ts
import { Uuid } from '@7otion-tauri/orm';

Uuid.create();
Uuid.parse(text); // throws when `text` is none
Uuid.is(value);
```

### Dates

| storage    | stored value                         |
| ---------- | ------------------------------------ |
| `iso`      | `2026-03-04T05:06:07.890Z` (default) |
| `datetime` | `2026-03-04 05:06:07.890`, UTC       |
| `unix`     | seconds                              |
| `unix_ms`  | milliseconds                         |

`create()`, `fill()` and `update()` also take a number for a date column:
milliseconds for `unix_ms`, seconds for everything else. The draft and `where()`
take a `Date`. `unix` drops milliseconds.

### Custom codecs

```ts
import { Column, Model, type Codec } from '@7otion-tauri/orm';

class Money {
	constructor(readonly cents: number) {}
}

const MoneyCodec: Codec<Money, number> = {
	decode: cents => new Money(Number(cents)),
	encode: money => money.cents,
};

class Product extends Model<typeof Product.schema> {
	static readonly schema = this.define({
		table: 'products',
		columns: {
			id: Column.integer().primary().generated(),
			price: Column.custom(MoneyCodec),
		},
	});
}

await Product.query().where('price', new Money(250)).get();
```

A codec may also define `clone(value)`, `equals(a, b)`, and `accept(value)`,
which turns what is assigned into the column's value. `encode` must return
`null`, a boolean, a finite number, a string or a `Uint8Array`.

## Composite keys

```ts
class OrderLine extends Model<typeof OrderLine.schema> {
	static readonly schema = this.define({
		table: 'order_lines',
		columns: {
			order_id: Column.integer().primary(),
			line: Column.integer().primary(),
			sku: Column.text(),
		},
	});
}

await OrderLine.find([42, 1]);
```

A model loaded without its key columns can be read, but not saved or deleted.

## Timestamps

With `timestamps` on, the ORM sets both columns itself. You can't assign them.

## Instances

```ts
const user = new User().fill({ name: 'Ann' });

user.exists; // false until saved
user.isDirty; // true
user.getDirty(); // ['name']
user.getPending(); // { name: { from: undefined, to: 'Ann' } }
user.draft().toObject(); // { name: 'Ann' }
user.toObject(); // {}, nothing saved yet
```

Use `toObject()` rather than spreading; `{ ...user }` is empty. Assign `null`,
not `undefined`, to clear a column.

### One row, one instance

Two reads of the same row return the same object, so a change is visible
everywhere:

```ts
const a = await User.find(1);
const b = (await Post.query().with('author').first())!.author;
a === b; // true
```

A row read in the moment between the end of its `create()`, or of a change of its
key, in the database and the answer reaching the page, is an object of its own.
As soon as the write is known it stands for the model written: it shows the same
values and edits, a call on it runs there, and collections hold the model in its
place. Only `===` tells the two apart.

`Model.unsaved()` lists every instance with pending edits.

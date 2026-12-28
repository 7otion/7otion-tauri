# Relationships

```ts
class User extends Model<typeof User.schema> {
	static readonly schema = this.define({ table: 'users', columns: { … } });

	declare profile: Profile | null;
	declare posts: Collection<Post>;
	declare roles: Collection<Role>;
	declare notes: Collection<Note>;

	static readonly relations = {
		profile: this.hasOne(() => Profile, { foreignKey: 'user_id' }),
		posts: this.hasMany(() => Post, { foreignKey: 'user_id' }),
		roles: this.belongsToMany(() => Role, {
			pivot: 'user_roles',
			foreignPivotKey: 'user_id',
			relatedPivotKey: 'role_id',
		}),
		notes: this.morphMany(() => Note, {
			foreignKey: 'target_id',
			typeColumn: 'target_kind',
			typeValue: 'user',
		}),
	};
}
```

The `relations` object defines the relations; the `declare` fields give them
types. Use `declare`, not `!`, or the field hides the relation.

Keys are always explicit. Pass the related model as a function (`() => Post`)
so models can refer to each other.

| relation        | options                                                                            |
| --------------- | ---------------------------------------------------------------------------------- |
| `hasOne`        | `foreignKey`; `localKey` defaults to the primary key.                              |
| `hasMany`       | Same as `hasOne`.                                                                  |
| `belongsTo`     | `foreignKey`; `ownerKey` defaults to the related primary key; `onDelete`.          |
| `belongsToMany` | `pivot`, `foreignPivotKey`, `relatedPivotKey`; optional `parentKey`, `relatedKey`. |
| `morphMany`     | Like `hasMany`, plus `typeColumn` and `typeValue`.                                 |
| `morphTo`       | `typeColumn`, `keyColumn`, and `types`; `onDelete`.                                |

`hasOne`, `hasMany`, `belongsTo` and `morphMany` accept composite keys as
arrays.

A pivot table with foreign keys needs a model of its own, whose `belongsTo`s say
`onDelete`. Pass it as `pivot: () => UserRole`; loaded lists then follow the
pivot rows written through it, which is how rows are linked and unlinked:

```ts
await UserRole.create({ user_id: user.id, role_id: role.id });
```

A `morphTo` names the model of each type:

```ts
class Note extends Model<typeof Note.schema> {
	static readonly schema = this.define({ table: 'notes', columns: { … } });

	declare target: User | Post | null;

	static readonly relations = {
		target: this.morphTo<User | Post>({
			typeColumn: 'target_kind',
			keyColumn: 'target_id',
			types: { user: () => User, post: () => Post },
		}),
	};
}
```

## Eager loading

```ts
const users = await User.query()
	.with('posts.comments', 'profile')
	.with({ posts: query => query.where('published', true).orderBy('id') })
	.get();
```

One query per relation, however many parents. A constraint callback must return
the query it builds. A `limit()` in it counts the rows of all the parents
together, not of each; after a write, the parent concerned is read again alone. For
"the latest three of each", query each parent.

A query [read in a language](translations.md#showing-or-exporting-in-one-language) loads its
relations in that one: `Step.query().in('fr').with('recipe.chapter')`.

## Lazy loading

```ts
const posts = await user.load('posts');
await user.load('posts.comments');
user.posts; // now available as a property
```

Reading a relation that hasn't been loaded throws an error telling you how to
load it.

In a component:

```svelte
{#await post.load('comments') then comments}
	{#each comments as comment (comment.id)}
		<p>{comment.body}</p>
	{/each}
{/await}
```

The list stays the relation's own: it follows every write, and shows what a
later load of the relation brings.

## Changing a relation

Relations are read-only. Change the foreign key instead:

```ts
post.draft().user_id = user.id;
await post.save(); // post.author now points at `user`
```

## When the row it points at is deleted

```ts
post: this.belongsTo(() => Post, { foreignKey: 'post_id', onDelete: 'cascade' }),
```

| `onDelete` | when the post is deleted, its comments are |
| ---------- | ------------------------------------------ |
| `cascade`  | deleted with it                            |
| `nullify`  | kept, with `post_id` set to null           |
| `restrict` | a reason to refuse the delete              |

`morphTo` takes it too. Every foreign key needs one: the first statement after
`Model.connect` fails, naming each that has none, and so does every one after
it. A model counts once its file is imported, so import them all where you
connect. The parent's `delete:before` runs first and still sees its children.

From a [recorded](history.md) table, `cascade` may only reach recorded ones: undo
could not bring back the rows of another.

## Loaded relations stay up to date

Once loaded, a relation follows every write made through the ORM: related rows
created, deleted or moved show up in or leave the list, and a to-one relation
follows its key.

`refresh()` re-reads the row and reloads its relations.
`refresh(['posts.comments'])` reloads only those paths.

## sync()

```ts
const result = await post.sync('tags', ['a', 'b', { tag: 'c', sort: 5 }]);
// { attached, detached, updated, unchanged }
```

`sync()` makes a `hasMany` or `morphMany` hold exactly the given set, in one
transaction: missing rows are created, extra ones deleted, changed ones updated.
Members are matched by key, or by the columns you pass as `matchOn`. A new model
that matches no row is saved itself; any other member only gives its values.

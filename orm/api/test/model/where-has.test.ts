import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Comment, Note, Post, Role, User, UserRole } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';

const SEED = [
	"INSERT INTO users (name, active) VALUES ('Ann', 1), ('Bob', 1), ('Cy', 0)",
	`INSERT INTO posts (user_id, title, published) VALUES
		(1, 'A1', 1), (1, 'A2', 0), (2, 'B1', 1)`,
	"INSERT INTO comments (post_id, body, sort) VALUES (1, 'c1', 1), (3, 'c3', 1)",
	"INSERT INTO roles (name) VALUES ('admin'), ('editor')",
	'INSERT INTO user_roles (user_id, role_id) VALUES (1, 1), (2, 2)',
	"INSERT INTO notes (target_kind, target_id, body) VALUES ('user', 3, 'on cy')",
];

describe('whereHas filters by a related table', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const names = async (query: { toArray(): Promise<User[]> }) =>
		(await query.toArray()).map(user => user.name);

	test('a hasMany: the rows that have a related row, or one the callback accepts', async () => {
		await open();

		expect(
			await names(User.query().whereHas('posts').orderBy('id')),
		).toEqual(['Ann', 'Bob']);
		expect(
			await names(
				User.query().whereHas('posts', posts =>
					posts.where('title', 'B1'),
				),
			),
		).toEqual(['Bob']);
	});

	test('whereDoesntHave gives the rows with none', async () => {
		await open();

		expect(await names(User.query().whereDoesntHave('posts'))).toEqual([
			'Cy',
		]);
		expect(
			await names(
				User.query()
					.whereDoesntHave('posts', posts =>
						posts.where('title', 'A1'),
					)
					.orderBy('id'),
			),
		).toEqual(['Bob', 'Cy']);
	});

	test('a dotted path asks through each relation in turn', async () => {
		await open();
		await Post.create({ title: 'C1', user_id: 3 });

		expect(
			await names(User.query().whereHas('posts').orderBy('id')),
		).toEqual(['Ann', 'Bob', 'Cy']);
		expect(
			await names(User.query().whereHas('posts.comments').orderBy('id')),
		).toEqual(['Ann', 'Bob']);
		expect(
			await names(
				User.query().whereHas('posts.comments', comments =>
					comments.where('body', 'c3'),
				),
			),
		).toEqual(['Bob']);
	});

	test('a belongsTo, a belongsToMany and a morphMany each ask their own way', async () => {
		await open();

		const posts = await Post.query()
			.whereHas('author', author => author.where('name', 'Bob'))
			.toArray();
		expect(posts.map(post => post.title)).toEqual(['B1']);
		expect(
			await names(
				User.query().whereHas('roles', roles =>
					roles.where('name', 'admin'),
				),
			),
		).toEqual(['Ann']);
		expect(await names(User.query().whereHas('notes'))).toEqual(['Cy']);
	});

	test('it joins the other conditions, and its values bind where it stands', async () => {
		await open();

		const query = User.query()
			.where('active', true)
			.whereHas('posts', posts => posts.where('title', 'LIKE', 'A%'))
			.orWhereHas('notes')
			.orderBy('id');

		expect(await names(query)).toEqual(['Ann', 'Cy']);
		expect(await query.count()).toBe(2);
		expect(query.toStatement().params).toEqual([1, 'A%', 'user']);
	});

	test('a morphTo is refused: it has no single related table', async () => {
		await open();

		expect(() => Note.query().whereHas('target')).toThrow(/polymorphic/);
	});

	test('a relation that is not declared is refused by name', async () => {
		await open();

		const error = await rejection(
			(async () => User.query().whereHas('nothing' as 'posts'))(),
		);
		expect(String(error)).toMatch(/declares no relation named 'nothing'/);
	});
});

describe('a list filtered by whereHas follows the related table', () => {
	const orm = OrmBed.use();
	const stops: (() => void)[] = [];
	afterEach(() => stops.splice(0).forEach(stop => stop()));
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const selects = (table: string) =>
		orm.crate.statements.filter(sql =>
			sql.startsWith(`SELECT * FROM \`${table}\``),
		);

	test('a related row created or deleted lets a row into the list or out of it', async () => {
		await open();
		const users = await User.query().whereHas('posts').orderBy('id').get();
		expect(users.pluck('name')).toEqual(['Ann', 'Bob']);

		const made = await Post.create({ title: 'C1', user_id: 3 });
		expect(users.pluck('name')).toEqual(['Ann', 'Bob', 'Cy']);

		await made.delete();
		expect(users.pluck('name')).toEqual(['Ann', 'Bob']);
	});

	test('a related row re-keyed to another parent moves the list with it', async () => {
		await open();
		const users = await User.query().whereHas('posts').orderBy('id').get();
		const bobs = (await Post.query().where('user_id', 2).first())!;

		await bobs.update({ user_id: 3 });

		expect(users.pluck('name')).toEqual(['Ann', 'Cy']);
	});

	test('a change to a related column the callback does not filter on asks for nothing', async () => {
		await open();
		const filtered = await User.query()
			.whereHas('posts', posts => posts.where('title', 'LIKE', 'A%'))
			.get();
		const post = (await Post.find(3))!;
		orm.crate.calls.length = 0;

		await post.update({ published_at: new Date(0) });
		expect(selects('users')).toHaveLength(0);

		await post.update({ title: 'A9' });
		expect(selects('users')).toHaveLength(1);
		expect(filtered.pluck('name').sort()).toEqual(['Ann', 'Bob']);
	});

	test('a dotted path follows the table at its end', async () => {
		await open();
		const users = await User.query()
			.whereHas('posts.comments')
			.orderBy('id')
			.get();
		expect(users.pluck('name')).toEqual(['Ann', 'Bob']);

		await (await Comment.query().where('post_id', 3).first())!.delete();

		expect(users.pluck('name')).toEqual(['Ann']);
	});

	test('a belongsToMany follows pivot rows written through the pivot’s model', async () => {
		await open();
		const users = await User.query()
			.whereHas('duties', roles => roles.where('name', 'admin'))
			.orderBy('id')
			.get();
		expect(users.pluck('name')).toEqual(['Ann']);

		await UserRole.create({ user_id: 3, role_id: 1 });
		expect(users.pluck('name')).toEqual(['Ann', 'Cy']);

		await (await Role.find(2))!.update({ name: 'admin' });
		expect(users.pluck('name')).toEqual(['Ann', 'Bob', 'Cy']);
	});

	test('a relation loaded under a whereHas constraint follows the table it asks about', async () => {
		await open();
		const ann = (await User.query()
			.with({ posts: posts => posts.whereHas('comments').orderBy('id') })
			.where('id', 1)
			.first())!;
		expect(ann.posts.pluck('title')).toEqual(['A1']);
		const shown = new Watch(() => ann.posts.pluck('title').join());
		stops.push(shown.stop);

		await Comment.create({ post_id: 2, body: 'c2', sort: 1 });

		expect(shown.last).toBe('A1,A2');
	});
});

describe('a group takes relation conditions', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const names = async (query: { toArray(): Promise<User[]> }) =>
		(await query.toArray()).map(user => user.name);
	const titles = async (query: { toArray(): Promise<Post[]> }) =>
		(await query.toArray()).map(post => post.title);

	test('whereHas, orWhereHas, whereDoesntHave and orWhereDoesntHave each ask inside the group', async () => {
		await open();

		expect(
			await names(
				User.query().where(group =>
					group.whereHas('posts', posts =>
						posts.where('title', 'B1'),
					),
				),
			),
		).toEqual(['Bob']);
		expect(
			await names(
				User.query()
					.where(group =>
						group.where('name', 'Cy').orWhereHas('roles'),
					)
					.orderBy('id'),
			),
		).toEqual(['Ann', 'Bob', 'Cy']);
		expect(
			await names(
				User.query().where(group =>
					group
						.where('active', true)
						.whereDoesntHave('roles', roles =>
							roles.where('name', 'admin'),
						),
				),
			),
		).toEqual(['Bob']);
		expect(
			await names(
				User.query()
					.where(group =>
						group.where('name', 'Ann').orWhereDoesntHave('posts'),
					)
					.orderBy('id'),
			),
		).toEqual(['Ann', 'Cy']);
	});

	test('groups nest to any depth, a dotted path included', async () => {
		await open();

		const query = User.query()
			.where('active', true)
			.where(outer =>
				outer
					.where(inner =>
						inner.whereHas('posts.comments', comments =>
							comments.where('body', 'c3'),
						),
					)
					.orWhere(inner =>
						inner.where('name', 'Ann').whereDoesntHave('notes'),
					),
			)
			.orderBy('id');

		expect(await names(query)).toEqual(['Ann', 'Bob']);
	});

	test('a plain condition OR a relation condition, ANDed with what stands outside the group', async () => {
		await open();

		// The rows in a state, or whose related row is in another.
		expect(
			await titles(
				Post.query()
					.where(group =>
						group
							.where('published', false)
							.orWhereHas('comments', comments =>
								comments.where('body', 'c3'),
							),
					)
					.orderBy('id'),
			),
		).toEqual(['A2', 'B1']);

		// The rows whose related rows match a search, or that match it themselves.
		const search = (outer = User.query()) =>
			outer.where(group =>
				group
					.whereHas('posts', posts =>
						posts.where('title', 'LIKE', 'A%'),
					)
					.orWhere('name', 'LIKE', 'C%'),
			);
		expect(await names(search().orderBy('id'))).toEqual(['Ann', 'Cy']);
		expect(await names(search(User.query().where('active', true)))).toEqual(
			['Ann'],
		);
	});

	test('whereDoesntHave inside orWhere', async () => {
		await open();

		const query = User.query()
			.where('name', 'Ann')
			.orWhere(group =>
				group
					.where('active', true)
					.whereDoesntHave('posts', posts =>
						posts.where('published', false),
					),
			)
			.orderBy('id');

		expect(await names(query)).toEqual(['Ann', 'Bob']);
	});

	test('the group holds the same EXISTS the top level writes, and its values bind where it stands', () => {
		const statement = User.query()
			.where('active', true)
			.where(group =>
				group
					.where('name', 'Cy')
					.orWhereHas('posts', posts =>
						posts.where('published', true),
					),
			)
			.toStatement();

		expect(statement.sql).toBe(
			'SELECT * FROM `users` WHERE `active` = ? AND (`name` = ? OR EXISTS ' +
				'(SELECT 1 FROM `posts` WHERE (`published` = ?) AND (`posts`.`user_id` = `users`.`id`)))',
		);
		expect(statement.params).toEqual([1, 'Cy', 1]);
		const top = User.query().whereHas('posts').toStatement().sql;
		expect(
			User.query()
				.where(group => group.whereHas('posts'))
				.toStatement().sql,
		).toBe(`${top.replace(' WHERE ', ' WHERE (')})`);
	});

	test('it reads the same rows as the raw EXISTS it stands for', async () => {
		await open();

		const grouped = User.query()
			.where('active', true)
			.where(group =>
				group
					.whereDoesntHave('posts', posts =>
						posts.where('published', false),
					)
					.orWhere('name', 'Ann'),
			)
			.orderBy('id');
		const raw = User.query()
			.where('active', true)
			.whereRaw(
				'NOT EXISTS (SELECT 1 FROM posts WHERE posts.user_id = users.id AND NOT posts.published) OR name = ?',
				['Ann'],
			)
			.orderBy('id');

		expect(await names(grouped)).toEqual(['Ann', 'Bob']);
		expect(await names(grouped)).toEqual(await names(raw));
	});

	test('a morphTo is refused inside a group as at the top level', async () => {
		await open();

		expect(() =>
			Note.query().where(group => group.whereHas('target')),
		).toThrow(/polymorphic/);
	});
});

describe('a live value over a relation condition in a group follows both tables', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const selects = (table: string) =>
		orm.crate.statements.filter(sql =>
			sql.startsWith(`SELECT * FROM \`${table}\``),
		);
	const counts = () =>
		orm.crate.statements.filter(sql => sql.startsWith('SELECT COUNT('));
	const query = () =>
		Post.query().where(group =>
			group
				.where('published', false)
				.orWhereHas('comments', comments =>
					comments.where('body', 'c3'),
				),
		);

	test('a live query moves with a write to the related table and to its own', async () => {
		await open();
		const posts = await query().orderBy('id').get();
		expect(posts.pluck('title')).toEqual(['A2', 'B1']);

		const comment = await Comment.create({
			post_id: 1,
			body: 'c3',
			sort: 2,
		});
		expect(posts.pluck('title')).toEqual(['A1', 'A2', 'B1']);

		await (await Post.find(2))!.update({ published: true });
		expect(posts.pluck('title')).toEqual(['A1', 'B1']);

		await comment.update({ body: 'other' });
		expect(posts.pluck('title')).toEqual(['B1']);

		await Post.create({ title: 'D1', user_id: 2 });
		expect(posts.pluck('title')).toEqual(['B1', 'D1']);
	});

	test('a related column the inner condition does not read asks for nothing', async () => {
		await open();
		const posts = await query().get();
		const comment = (await Comment.find(2))!;
		orm.crate.calls.length = 0;

		await comment.update({ sort: 5 });
		expect(selects('posts')).toHaveLength(0);

		await comment.update({ body: 'gone' });
		expect(selects('posts')).toHaveLength(1);
		expect(posts.pluck('title')).toEqual(['A2']);
	});

	test('a live count moves with a write to the related table and to its own', async () => {
		await open();
		const count = await query().liveCount();
		expect(count.current).toBe(2);

		await Comment.create({ post_id: 1, body: 'c3', sort: 2 });
		expect(count.current).toBe(3);

		await (await Post.find(2))!.update({ published: true });
		expect(count.current).toBe(2);

		// The plain branch decides an unpublished row in memory; a published one asks again.
		orm.crate.calls.length = 0;
		const made = await Post.create({ title: 'D1', user_id: 2 });
		expect(count.current).toBe(3);
		expect(counts()).toHaveLength(0);
		await made.update({ published: true });
		expect(count.current).toBe(2);
		expect(counts()).toHaveLength(1);

		await (await Comment.find(2))!.delete();
		expect(count.current).toBe(1);
		count.release();
	});
});

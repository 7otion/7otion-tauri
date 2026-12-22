import { describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Comment, Post, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

const SEED = [
	"INSERT INTO users (name, active) VALUES ('Ann', 1), ('Bob', 1), ('Cy', 0)",
	`INSERT INTO posts (user_id, title, published) VALUES
		(1, 'A1', 1), (1, 'A2', 0), (2, 'B1', 1)`,
	"INSERT INTO comments (post_id, body, sort) VALUES (1, 'c1', 1), (3, 'c3', 1)",
];

describe('whereIn takes a query that selects one column', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const names = async (query: { toArray(): Promise<User[]> }) =>
		(await query.toArray()).map(user => user.name);

	test('the rows whose column is among the values the query selects', async () => {
		await open();
		const authors = Post.query().select('user_id').where('published', true);

		expect(
			await names(User.query().whereIn('id', authors).orderBy('id')),
		).toEqual(['Ann', 'Bob']);
		expect(User.query().whereIn('id', authors).toStatement().sql).toContain(
			'`id` IN (SELECT `posts`.`user_id` FROM `posts` WHERE',
		);
	});

	test('queries nest, and orWhereIn and a group take one too', async () => {
		await open();
		const commented = Post.query()
			.select('user_id')
			.whereIn(
				'id',
				Comment.query().select('post_id').where('body', 'c3'),
			);

		expect(await names(User.query().whereIn('id', commented))).toEqual([
			'Bob',
		]);
		expect(
			await names(
				User.query()
					.where('active', false)
					.orWhereIn('id', commented)
					.orderBy('id'),
			),
		).toEqual(['Bob', 'Cy']);
		expect(
			await names(
				User.query()
					.where(group =>
						group.whereIn('id', commented).orWhere('name', 'Ann'),
					)
					.orderBy('id'),
			),
		).toEqual(['Ann', 'Bob']);
	});

	test('a row counts once however many times the query selects its value', async () => {
		await open();

		expect(
			await User.query()
				.whereIn('id', Post.query().select('user_id'))
				.count(),
		).toBe(2);
	});

	test('whereNotIn and orWhereNotIn take one too, written as NOT IN (SELECT …)', async () => {
		await open();
		const authors = Post.query().select('user_id').where('published', true);

		expect(await names(User.query().whereNotIn('id', authors))).toEqual([
			'Cy',
		]);
		expect(
			User.query().whereNotIn('id', authors).toStatement().sql,
		).toContain('`id` NOT IN (SELECT `posts`.`user_id` FROM `posts` WHERE');
		expect(
			await names(
				User.query()
					.where('name', 'Ann')
					.orWhereNotIn('id', authors)
					.orderBy('id'),
			),
		).toEqual(['Ann', 'Cy']);
		const count = await User.query().whereNotIn('id', authors).liveCount();
		await (await Post.find(3))!.update({ published: false });
		expect(count.current).toBe(2);
		count.release();
	});

	test('a query that selects every column or more than one is refused', async () => {
		await open();

		expect(() => User.query().whereIn('id', Post.query())).toThrow(
			/must select one/,
		);
		expect(() =>
			User.query().whereIn('id', Post.query().select('user_id', 'id')),
		).toThrow(/must select one/);
	});
});

describe('a live value over whereIn with a query follows both tables', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const counts = () =>
		orm.crate.statements.filter(sql => sql.startsWith('SELECT COUNT('));
	const query = () =>
		User.query().whereIn(
			'id',
			Post.query().select('user_id').where('published', true),
		);

	test('a live count moves with a write to the queried table and to its own', async () => {
		await open();
		const count = await query().liveCount();
		const users = await query().orderBy('id').get();
		expect(count.current).toBe(2);

		const made = await Post.create({ title: 'C1', user_id: 3 });
		expect(count.current).toBe(2);
		await made.update({ published: true });
		expect(count.current).toBe(3);
		expect(users.pluck('name')).toEqual(['Ann', 'Bob', 'Cy']);

		await (await Post.find(3))!.update({ published: false });
		expect(count.current).toBe(2);

		await (await User.find(1))!.delete();
		expect(count.current).toBe(1);
		expect(users.pluck('name')).toEqual(['Cy']);
		count.release();
		users.release();
	});

	test('a column of the queried table it neither reads nor selects asks for nothing', async () => {
		await open();
		const count = await query().liveCount();
		const post = (await Post.find(1))!;
		orm.crate.calls.length = 0;

		await post.update({ title: 'renamed' });
		expect(counts()).toHaveLength(0);

		await post.update({ user_id: 3 });
		expect(counts()).toHaveLength(1);
		expect(count.current).toBe(2);
		count.release();
	});
});

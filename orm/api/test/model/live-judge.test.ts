import { describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Post, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

const SEED = [
	"INSERT INTO users (name) VALUES ('Ann'), ('Bob')",
	`INSERT INTO posts (user_id, title, published) VALUES
		(1, 'A1', 1), (1, 'A2', 0), (2, 'B1', 1)`,
	`INSERT INTO comments (post_id, body, sort) VALUES
		(1, 'c1', 2), (1, 'c2', 1), (3, 'c3', 1)`,
];

async function post(
	title: string,
	user_id: number | null,
	published: boolean,
): Promise<Post> {
	const made = new Post().fill({ title, user_id });
	made.draft().published = published;
	await made.save();
	return made;
}

describe('a live query judges a written row without asking again', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const rereads = () =>
		orm.crate.statements.filter(sql =>
			sql.startsWith('SELECT * FROM `posts`'),
		).length;

	test('a created row that matches joins in its place', async () => {
		await open();
		const published = await Post.query()
			.where('published', true)
			.orderBy('title', 'desc')
			.get();
		orm.crate.calls.length = 0;

		await post('A9', 2, true);
		await post('C0', null, true);

		expect(published.pluck('title')).toEqual(['C0', 'B1', 'A9', 'A1']);
		expect(rereads()).toBe(0);
	});

	test('a created row that does not match is left out', async () => {
		await open();
		const published = await Post.query().where('published', true).get();
		const before = published.rows;
		orm.crate.calls.length = 0;

		await post('Draft', 1, false);

		expect(published.rows).toBe(before);
		expect(rereads()).toBe(0);
	});

	test('an unordered query takes a created row at its end', async () => {
		await open();
		const mine = await Post.query().where('user_id', 1).get();
		orm.crate.calls.length = 0;

		await post('A3', 1, false);

		expect(mine.pluck('title')).toEqual(['A1', 'A2', 'A3']);
		expect(rereads()).toBe(0);
	});

	test('an update moves a row in, out and along without asking again', async () => {
		await open();
		const published = await Post.query()
			.where('published', true)
			.orderBy('title')
			.get();
		orm.crate.calls.length = 0;

		const two = (await Post.find(2))!;
		orm.crate.calls.length = 0;
		await two.update({ published: true });
		expect(published.pluck('title')).toEqual(['A1', 'A2', 'B1']);

		await two.update({ title: 'Z2' });
		expect(published.pluck('title')).toEqual(['A1', 'B1', 'Z2']);

		const one = published.first!;
		await one.update({ published: false });
		expect(published.pluck('title')).toEqual(['B1', 'Z2']);
		expect(rereads()).toBe(0);
	});

	test('a NULL fails a negated comparison, as in SQLite', async () => {
		await open();
		const others = await Post.query().whereNot('user_id', 1).get();
		orm.crate.calls.length = 0;

		await post('Nobody', null, true);
		await post('Bob again', 2, true);

		expect(others.pluck('title')).toEqual(['B1', 'Bob again']);
		expect(rereads()).toBe(0);
	});

	test('a row put in place carries the relations its query loads', async () => {
		await open();
		const published = await Post.query()
			.where('published', true)
			.with('comments')
			.orderBy('id')
			.get();
		orm.crate.calls.length = 0;

		const made = await post('New', 1, true);

		expect(published.last).toBe(made);
		expect(made.comments.length).toBe(0);
		expect(rereads()).toBe(0);
		expect(
			orm.crate.statements.filter(sql =>
				sql.startsWith('SELECT * FROM `comments`'),
			),
		).toHaveLength(1);
	});

	test('a clause it cannot judge asks, unless another clause already fails', async () => {
		await open();
		const authored = await Post.query()
			.where('published', true)
			.whereHas('author')
			.orderBy('id')
			.get();
		orm.crate.calls.length = 0;

		await post('Hidden', 1, false);
		expect(rereads()).toBe(0);

		await post('Shown', 1, true);
		expect(rereads()).toBe(1);
		expect(authored.pluck('title')).toEqual(['A1', 'B1', 'Shown']);
	});

	test('under a limit, only a row that matches asks again', async () => {
		await open();
		const first = await Post.query()
			.where('published', true)
			.orderBy('id')
			.limit(1)
			.get();
		orm.crate.calls.length = 0;

		await post('Draft', 1, false);
		expect(rereads()).toBe(0);

		await post('Live', 1, true);
		expect(rereads()).toBe(1);
		expect(first.pluck('title')).toEqual(['A1']);
	});

	test('a row that joins without a column the list shows is read with it', async () => {
		await open();
		const published = await Post.query()
			.where('published', true)
			.with('author')
			.orderBy('id')
			.get();
		const titles = await Post.query()
			.select('id', 'title')
			.where('published', true)
			.orderBy('id')
			.get();
		const two = (await Post.query()
			.select('id', 'published')
			.where('id', 2)
			.first())!;

		await two.update({ published: true });

		expect(titles.pluck('title')).toEqual(['A1', 'A2', 'B1']);
		expect(published.map(row => row.author!.name)).toEqual([
			'Ann',
			'Ann',
			'Bob',
		]);
	});

	test('a JSON column that reads as null is asked about: the text null is not NULL', async () => {
		const db = await open();
		await orm.seed(db, ["UPDATE users SET settings = 'null' WHERE id = 1"]);
		const unset = await User.query()
			.where('name', 'Annie')
			.whereNull('settings')
			.get();

		await (await User.find(1))!.update({ name: 'Annie' });

		expect(unset.length).toBe(0);
	});
});

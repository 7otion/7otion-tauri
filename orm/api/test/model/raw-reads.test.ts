import { describe, expect, test } from 'bun:test';

import { Post, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

const SEED = [
	"INSERT INTO users (name, age) VALUES ('Ann', 30), ('Bob', 40), ('cy', 50)",
	"INSERT INTO posts (user_id, title) VALUES (1, 'A1'), (2, 'B1')",
];

describe('a raw fragment that names what it reads', () => {
	const orm = OrmBed.use();
	const open = async () => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	/** Statements that read users again, the write's own reads left out. */
	const asked = (pattern: RegExp) =>
		orm.crate.statements.filter(sql => pattern.test(sql)).length;

	test('without reads, a live query asks again after any update of its table', async () => {
		await open();
		const lowered = await User.query()
			.whereRaw('lower(name) = ?', ['cy'])
			.get();
		orm.crate.calls.length = 0;

		await (await User.find(1))!.update({ age: 31 });

		expect(asked(/lower\(name\)/)).toBe(1);
		expect(lowered.pluck('name')).toEqual(['cy']);
	});

	test('a live query passes over an update of a column it does not name, and asks for one it does', async () => {
		await open();
		const lowered = await User.query()
			.whereRaw('lower(name) = ?', ['cy'], { reads: ['name'] })
			.get();
		const ann = (await User.find(1))!;
		orm.crate.calls.length = 0;

		await ann.update({ age: 31 });
		expect(asked(/lower\(name\)/)).toBe(0);

		await ann.update({ name: 'CY' });
		expect(asked(/lower\(name\)/)).toBe(1);
		expect(lowered.pluck('name')).toEqual(['CY', 'cy']);

		await User.create({ name: 'Cy' });
		expect(asked(/lower\(name\)/)).toBe(2);
		expect(lowered.length).toBe(3);
	});

	test('a live count passes over an update of a column it does not name', async () => {
		await open();
		const count = await User.query()
			.whereRaw('age > ? * 2', [10], { reads: ['age'] })
			.liveCount();
		const ann = (await User.find(1))!;
		orm.crate.calls.length = 0;

		await ann.update({ name: 'Annie' });
		await User.query().where('id', 2).update({ email: 'b@example.com' });
		expect(asked(/COUNT/)).toBe(0);

		await User.query().where('id', 2).update({ age: 15 });
		expect(asked(/COUNT/)).toBe(1);
		expect(count.current).toBe(2);
	});

	test('a raw subquery follows the other table it names, with its columns', async () => {
		await open();
		const writers = await User.query()
			.whereRaw(
				"EXISTS (SELECT 1 FROM posts WHERE posts.user_id = users.id AND posts.title LIKE 'A%')",
				[],
				{ reads: ['id', Post.reading('user_id', 'title')] },
			)
			.liveCount();
		expect(writers.current).toBe(1);
		const b1 = (await Post.find(2))!;
		orm.crate.calls.length = 0;

		await b1.update({ published_at: new Date() });
		expect(asked(/EXISTS/)).toBe(0);

		await b1.update({ title: 'A3' });
		expect(writers.current).toBe(2);

		await Post.create({ title: 'A4', user_id: 3 });
		expect(writers.current).toBe(3);
	});

	test('without reads, a raw subquery does not follow the other table', async () => {
		await open();
		const writers = await User.query()
			.whereRaw(
				"EXISTS (SELECT 1 FROM posts WHERE posts.user_id = users.id AND posts.title LIKE 'A%')",
			)
			.liveCount();

		await Post.create({ title: 'A4', user_id: 3 });

		expect(writers.current).toBe(1);
	});

	test('a raw order passes over an update of a column it does not name, and orders again for one it does', async () => {
		await open();
		const ordered = await User.query()
			.orderByRaw('lower(name) DESC', [], { reads: ['name'] })
			.get();
		expect(ordered.pluck('name')).toEqual(['cy', 'Bob', 'Ann']);
		const ann = (await User.find(1))!;
		orm.crate.calls.length = 0;

		await ann.update({ age: 31 });
		expect(asked(/lower\(name\)/)).toBe(0);

		await ann.update({ name: 'Zed' });
		expect(ordered.pluck('name')).toEqual(['Zed', 'cy', 'Bob']);
	});
});

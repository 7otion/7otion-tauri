import { describe, expect, test } from 'bun:test';

import { Statement } from '../../src/database/statement';
import { Model } from '../../src/model/model';
import type { Collection } from '../../src/query/collection.svelte';
import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';
import { LateAnswers } from '../harness/late-answers';
import { Article, Post, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

describe('a row read before its write has answered', () => {
	const orm = OrmBed.use();
	const late = LateAnswers.use(() => orm.crate);

	/** Ann, created while `read` runs: it sees the row, and the page does not know yet whose it is. */
	async function created<T>(
		read: () => Promise<T>,
	): Promise<{ ann: User; found: T }> {
		await orm.open();
		const insert = late.keep('INSERT');
		const creating = User.create({ name: 'Ann', age: 3 });
		await insert.given;
		const found = await read();
		insert.release();
		return { ann: await creating, found };
	}

	test('is once in a list read meanwhile, as the created model', async () => {
		const { ann, found } = await created(() => User.query().get());

		expect(found.rows).toHaveLength(1);
		expect(found.first).toBe(ann);
		await ann.update({ name: 'Annie' });
		expect(found.pluck('name')).toEqual(['Annie']);
		await ann.delete();
		expect(found.rows).toEqual([]);
	});

	test('is counted once', async () => {
		const { found } = await created(() => User.query().liveCount());

		expect(found.current).toBe(1);
	});

	test('follows the created model where it was found meanwhile', async () => {
		const { ann, found } = await created(() => User.findOrFail(1));
		const name = new Watch(() => found.name);
		const isThere = new Watch(() => found.exists);

		await ann.update({ name: 'Annie' });
		expect(name.last).toBe('Annie');
		await found.update({ age: 4 });
		expect(ann.age).toBe(4);
		found.draft().name = 'Anna';
		expect(ann.getPending()).toEqual({
			name: { from: 'Annie', to: 'Anna' },
		});
		expect(Model.unsaved()).toEqual([ann]);
		await found.save();
		expect(ann.name).toBe('Anna');
		expect(await User.find(1)).toBe(ann);

		await found.delete();
		expect(isThere.last).toBe(false);
		expect(ann.exists).toBe(false);
		name.stop();
		isThere.stop();
	});

	test('keeps an edit made on it meanwhile, and a method the class overrides', async () => {
		const { ann, found } = await created(async () => {
			const user = await User.findOrFail(1);
			user.draft().name = 'Typed';
			return user;
		});

		expect(ann.getPending()).toEqual({
			name: { from: 'Ann', to: 'Typed' },
		});
		expect(found).toBeInstanceOf(User);
		expect(found.label).toBe(ann.label);
		expect(found.toObject()).toEqual(ann.toObject());
		expect({ ...found }).toEqual({} as never);
	});

	test('has the relations loaded on it meanwhile', async () => {
		const { ann, found } = await created(async () => {
			const user = await User.findOrFail(1);
			await user.load('posts');
			return user;
		});
		await Post.create({ user_id: 1, title: 'One' });

		expect(found.posts.pluck('title')).toEqual(['One']);
		expect(ann.posts).toBe(found.posts);
	});

	test('keeps what was written through it meanwhile', async () => {
		await orm.open();
		const insert = late.keep('INSERT');
		const creating = User.create({ name: 'Ann', age: 3 });
		await insert.given;
		await (await User.findOrFail(1)).update({ age: 9 });
		insert.release();

		expect((await creating).age).toBe(9);
	});

	test('is one row under its new key', async () => {
		await orm.open();
		const a = await Article.create({ ref: 'a', title: 'A' });
		const update = late.keep('UPDATE');
		const renaming = a.update({ ref: 'b' });
		await update.given;
		const list = await Article.query().get();
		update.release();
		await renaming;

		await a.update({ title: 'new' });
		expect(list.map(row => [row.ref, row.title])).toEqual([['b', 'new']]);
		expect(list.first).toBe(a);
	});

	test('is one row under a key a transaction gave it through its own instance', async () => {
		const db = await orm.open();
		const a = await Article.create({ ref: 'a', title: 'A' });
		const commit = late.keep('|commit');
		const renaming = db.transaction(async tx => {
			await (await Article.findOrFail('a', tx)).update({ ref: 'b' }, tx);
		});
		await commit.given;
		const list = await Article.query().get();
		commit.release();
		await renaming;

		await a.update({ title: 'new' });
		expect(list.map(row => [row.ref, row.title])).toEqual([['b', 'new']]);
	});

	test('an update that waited while its row was deleted and made again leaves the new one as its row is', async () => {
		const db = await orm.open();
		const old = await Article.create({ ref: 'a', title: 'old' });
		Article.registerEvent('delete:before', () => {});
		let deleting!: Promise<unknown>;
		let updating!: Promise<unknown>;
		let creating!: Promise<Article[]>;
		await db.transaction(async () => {
			// They wait for the writer; the update is sent once the delete has it.
			deleting = old.delete();
			await Bun.sleep(5);
			creating = Article.createMany([{ ref: 'a', title: 'new' }]);
			updating = Promise.allSettled([old.update({ title: 'late' })]);
			await Bun.sleep(5);
		});

		const [made] = await creating;
		await Promise.all([deleting, updating]);
		expect(old.exists).toBe(false);
		expect([made!.title]).toEqual(await Article.query().pluck('title'));
	});

	test('a model whose row is gone is not the one made under its key', async () => {
		const db = await orm.open();
		const old = await Article.create({ ref: 'a', title: 'old' });
		const list = await Article.query().get();
		await db.run(new Statement('DELETE FROM articles'));

		const made = await Article.create({ ref: 'a', title: 'new' });

		expect(old.exists).toBe(false);
		expect(old.title).toBe('old');
		expect(list.rows).toEqual([made]);
	});

	test('nor where a transaction deletes one through its own instance and makes the other', async () => {
		const db = await orm.open();
		const old = await Article.create({ ref: 'a', title: 'old' });
		const list = await Article.query().get();

		const made = await db.transaction(async tx => {
			await (await Article.findOrFail('a', tx)).delete(tx);
			return Article.create({ ref: 'a', title: 'new' }, tx);
		});

		expect([old.exists, old.title, made.title]).toEqual([
			false,
			'old',
			'new',
		]);
		expect(list.rows).toEqual([made]);
	});

	test('a key one row leaves to another in one write is no second instance', async () => {
		const db = await orm.open();
		const [a, b] = await Article.createMany([
			{ ref: 'a', title: 'A' },
			{ ref: 'b', title: 'B' },
		]);
		await db.transaction(async tx => {
			a!.draft().ref = 'c';
			b!.draft().ref = 'a';
			await Article.updateMany([a!, b!], tx);
		});

		expect([a!.title, b!.title]).toEqual(['A', 'B']);
		expect(await Article.find('a')).toBe(b!);
		expect(await Article.find('c')).toBe(a!);
	});
});

describe('a row read while a write that takes it away is open', () => {
	const orm = OrmBed.use();

	for (const write of ['delete', 'rekey'] as const) {
		test(`stays one instance when that ${write} rolls back`, async () => {
			const db = await orm.open();
			const ann = await User.create({ name: 'Ann', active: true });
			const post = await Post.create({ user_id: ann.id, title: 'One' });
			let list!: Collection<User>;
			await rejection(
				db.transaction(async tx => {
					if (write === 'delete') await ann.delete(tx);
					else await ann.update({ id: 9 }, tx);
					list = await User.query().where('active', true).get();
					await post.load('author');
					throw new Error('no');
				}),
			);

			expect(await User.find(1)).toBe(ann);
			expect(list.first).toBe(ann);
			await ann.update({ name: 'Annie', active: false });
			expect(list.rows).toEqual([]);
			expect(post.author?.name).toBe('Annie');
			await ann.update({ active: true });
			expect(list.rows).toHaveLength(1);
			await ann.delete();
			expect(list.rows).toEqual([]);
		});
	}

	test('is one instance of a transaction whose savepoint had it deleted and made again', async () => {
		const db = await orm.open();
		await User.create({ name: 'Ann' });
		const list = await User.query().orderBy('name').get();
		await db.transaction(async tx => {
			const own = await User.findOrFail(1, tx);
			let other!: User;
			await rejection(
				tx.savepoint(async () => {
					await own.delete(tx);
					await User.create({ id: 1, name: 'Eve' }, tx);
					other = await User.findOrFail(1, tx);
					throw new Error('no');
				}),
			);

			expect(await User.find(1, tx)).toBe(own);
			expect(list.rows).not.toContain(own);
			await own.update({ name: 'Annie' }, tx);
			expect(other.name).toBe('Annie');
		});

		expect(list.pluck('name')).toEqual(['Annie']);
	});

	test('is one row under its new key when that commits', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const list = await db.transaction(async tx => {
			await ann.update({ id: 9 }, tx);
			return User.query().get();
		});

		expect(list.pluck('id')).toEqual([9]);
		expect(list.first).toBe(ann);
		await orm.seed(db, ["INSERT INTO users (id, name) VALUES (1, 'Bob')"]);
		expect((await User.find(1))!.name).toBe('Bob');
		expect(ann.name).toBe('Ann');
	});

	test('leaves the to-one it was read for when that gives it another key', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const post = await Post.create({ user_id: ann.id, title: 'One' });

		await db.transaction(async tx => {
			await ann.update({ id: 9 }, tx);
			expect((await post.load('author'))!.id).toBe(1);
		});

		expect(post.author).toBeNull();
	});

	test('refresh() of a deleted model whose row was made again is the row’s instance', async () => {
		const db = await orm.open();
		const a = await Article.create({ ref: 'a', title: 'A' });
		await a.delete();
		await db.run(
			new Statement(
				"INSERT INTO articles (ref, title) VALUES ('a', 'B')",
			),
		);

		await a.refresh();

		expect(a.title).toBe('B');
		expect(await Article.find('a')).toBe(a);
	});
});

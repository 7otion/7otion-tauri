import { describe, expect, test } from 'bun:test';

import { Statement } from '../../src/database/statement';
import { LateAnswers } from '../harness/late-answers';
import { Article, Post, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

describe('a read answered after what has changed since it was made', () => {
	const orm = OrmBed.use();
	const late = LateAnswers.use(() => orm.crate);

	test('does not put back what a later read showed', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann', age: 3 });
		const select = late.keep('SELECT');
		const reading = User.query().first();
		await select.given;
		await db.run(new Statement("UPDATE users SET name = 'Raw'"));
		await ann.refresh();

		select.release();

		expect(await reading).toBe(ann);
		expect(ann.name).toBe('Raw');
	});

	test('fills in the columns the later read left out', async () => {
		const db = await orm.open();
		await orm.seed(db, [
			"INSERT INTO users (id, name, age) VALUES (1, 'Ann', 3)",
		]);
		const select = late.keep('SELECT');
		const reading = User.find(1);
		await select.given;
		await db.run(new Statement("UPDATE users SET name = 'Raw'"));
		const part = await User.query().select('id', 'name').firstOrFail();

		select.release();
		await reading;

		expect([part.name, part.age]).toEqual(['Raw', 3]);
	});

	test('does not bring a deleted row back', async () => {
		await orm.open();
		const a = await Article.create({ ref: 'a', title: 'A' });
		const select = late.keep('SELECT');
		const reading = Article.find('a');
		await select.given;
		await a.delete();

		select.release();

		expect(await reading).toBe(a);
		expect(a.exists).toBe(false);
		a.draft().title = 'again';
		await a.save();
		expect(await Article.find('a')).toBe(a);
	});

	test('shows a row under the key it has been given since', async () => {
		await orm.open();
		const a = await Article.create({ ref: 'a', title: 'A' });
		const select = late.keep('SELECT');
		const reading = Article.query().get();
		await select.given;
		const update = late.keep('UPDATE');
		const renaming = a.update({ ref: 'b' });
		await update.given;
		update.release();
		await Bun.sleep(5);

		select.release();
		await renaming;

		expect((await reading).pluck('ref')).toEqual(['b']);
		expect((await reading).first).toBe(a);
	});

	test('does not give the row that took the key since the values of the one before', async () => {
		await orm.open();
		const a = await Article.create({ ref: 'a', title: 'A' });
		const b = await Article.create({ ref: 'b', title: 'B' });
		const select = late.keep('SELECT');
		const reading = Article.find('a');
		await select.given;
		await a.update({ ref: 'x' });
		await b.update({ ref: 'a' });

		select.release();

		expect(await reading).toBe(a);
		expect([a.ref, a.title, b.ref, b.title]).toEqual(['x', 'A', 'a', 'B']);
	});
});

describe('a read answered before the write it already holds', () => {
	const orm = OrmBed.use();
	const late = LateAnswers.use(() => orm.crate);

	test('leaves the write to tell what it changed: the list a row left lets it go', async () => {
		await orm.open();
		const [ann, bob] = await User.createMany([
			{ name: 'Ann' },
			{ name: 'Bob' },
		]);
		const post = await Post.create({ title: 'One', user_id: ann!.id });
		await ann!.load('posts');
		await bob!.load('posts');
		const heard: unknown[] = [];
		Post.registerEvent('update:committed', written => {
			for (const [, { user_id }] of written) heard.push(user_id);
		});
		const update = late.keep('UPDATE');
		const moving = post.update({ user_id: bob!.id });
		await update.given;
		await Post.find(post.id);

		update.release();
		await moving;

		expect(heard).toEqual([{ from: ann!.id, to: bob!.id }]);
		expect([ann!.posts.rows, bob!.posts.rows]).toEqual([[], [post]]);
	});

	test('shows what else it holds once the write was refused', async () => {
		const db = await orm.open();
		await User.create({ name: 'Bob', email: 'b@x' });
		const ann = await User.create({ name: 'Ann', email: 'a@x' });
		const update = late.keep('UPDATE');
		const writing = ann.update({ email: 'b@x' });
		await update.given;
		await db.run(
			new Statement("UPDATE users SET name = 'Raw' WHERE id = 2"),
		);
		await User.find(ann.id);
		update.release();

		await expect(writing).rejects.toThrow('UNIQUE');
		expect(ann.name).toBe('Raw');
	});
});

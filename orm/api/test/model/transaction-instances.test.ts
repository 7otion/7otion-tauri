import { describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { Post, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

class Word extends Model<typeof Word.schema> {
	static readonly schema = this.define({
		table: 'words',
		columns: {
			id: Column.integer().primary().generated(),
			text: Column.text(),
			size: Column.integer().generated(),
		},
	});
}

/** In a transaction a row has two instances: the shared one, and the one the transaction reads. */
describe('writing a row whose other instance wrote it in the same transaction', () => {
	const orm = OrmBed.use();

	const published = async (db: Database) =>
		(
			await db.run(
				new Statement('SELECT published FROM posts ORDER BY id'),
			)
		).rows.map(row => row.published);

	/** Two posts, the first published, as the shared instances show it. */
	async function open(): Promise<{ db: Database; post: Post }> {
		const db = await orm.open();
		const [post] = await Post.createMany([{ title: 'a' }, { title: 'b' }]);
		await post!.update({ published: true });
		return { db, post: post! };
	}

	test('update() sets again what a query cleared on every row', async () => {
		const { db, post } = await open();

		await db.transaction(async tx => {
			await Post.query().update({ published: false }, tx);
			await post.update({ published: true }, tx);
		});

		expect(await published(db)).toEqual([1, 0]);
		expect(post.published).toBe(true);
	});

	test('its handlers hear what the row held in the transaction', async () => {
		const { db, post } = await open();
		const heard: unknown[] = [];
		Post.registerEvent('update:committed', written => {
			for (const [, changes] of written) heard.push(changes.published);
		});

		await db.transaction(async tx => {
			await Post.query().where('id', 1).update({ published: false }, tx);
			await post.update({ published: true }, tx);
		});

		expect(heard).toEqual([
			{ from: true, to: false },
			{ from: false, to: true },
		]);
	});

	test('save() sets again what a query cleared on every row', async () => {
		const { db, post } = await open();

		await db.transaction(async tx => {
			await Post.query().update({ published: false }, tx);
			post.draft().published = true;
			await post.save(tx);
		});

		expect(await published(db)).toEqual([1, 0]);
		expect([post.published, post.isDirty]).toEqual([true, false]);
	});

	test('the transaction’s own instance sets again what the shared one cleared', async () => {
		const { db, post } = await open();

		await db.transaction(async tx => {
			const own = await Post.findOrFail(post.id, tx);
			await post.update({ published: false }, tx);
			await own.update({ published: true }, tx);
		});

		expect(await published(db)).toEqual([1, 0]);
		expect(post.published).toBe(true);
	});

	test('a value the transaction’s row holds already is not written', async () => {
		const { db, post } = await open();

		await db.transaction(async tx => {
			await Post.query().update({ published: true }, tx);
			orm.crate.calls.length = 0;
			await post.update({ published: true }, tx);
			expect(orm.crate.statements).toEqual([]);
		});
	});

	test('a generated column both instances changed is the one computed last', async () => {
		const db = await orm.open();
		await db.run(
			new Statement(
				'CREATE TABLE words (id INTEGER PRIMARY KEY, text TEXT NOT NULL, size INTEGER GENERATED ALWAYS AS (length(text)) VIRTUAL)',
			),
		);
		const word = await Word.create({ text: 'to' });

		await db.transaction(async tx => {
			await Word.query().update({ text: 'a' }, tx);
			await word.update({ text: 'or' }, tx);
		});

		expect([word.text, word.size]).toEqual(['or', 2]);
	});

	test('a value assigned before the query wrote the row is no edit, and is not written over it', async () => {
		const db = await orm.open();
		const user = await User.create({ name: 'Ann', age: 1 });
		user.draft().name = 'Ann';

		await db.transaction(async tx => {
			await User.query().update({ name: 'Bob' }, tx);
			user.draft().age = 2;
			await user.save(tx);
		});

		expect([user.name, user.draft().name, user.age]).toEqual([
			'Bob',
			'Bob',
			2,
		]);
	});
});

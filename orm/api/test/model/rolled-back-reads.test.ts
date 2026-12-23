import { describe, expect, spyOn, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import type { Transaction } from '../../src/database/transaction';
import { Model } from '../../src/model/model';
import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';
import { LateAnswers } from '../harness/late-answers';
import { SCHEMA, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

const undone = new Error('undone');

describe('what was read in a savepoint or transaction that rolls back', () => {
	const orm = OrmBed.use();

	/** Ann, aged 1; `work` runs on her in a transaction, whose savepoint makes her 5, reads her and rolls back. */
	async function open(
		work: (own: User, tx: Transaction) => Promise<void> = async () => {},
	): Promise<{ db: Database; ann: User }> {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann', age: 1 });
		await db.transaction(async tx => {
			const own = await User.findOrFail(1, tx);
			await own.update({ name: 'Annie' }, tx);
			await rejection(
				tx.savepoint(async () => {
					await db.run(new Statement('UPDATE users SET age = 5'), tx);
					expect(await User.find(1, tx)).toBe(own);
					expect(own.age).toBe(5);
					throw undone;
				}),
			);
			await work(own, tx);
		});
		return { db, ann };
	}

	test('is the row as it is again', async () => {
		await open(async own => expect(own.age).toBe(1));
	});

	test('keeps no write from being sent', async () => {
		const { ann } = await open(
			async (own, tx) => void (await own.update({ age: 5 }, tx)),
		);

		expect(await User.query().value('age')).toBe(5);
		expect(ann.age).toBe(5);
	});

	test('does not reach the shared instance with the commit', async () => {
		const { ann } = await open();

		expect([ann.name, ann.age]).toEqual(['Annie', 1]);
	});

	test('is the row as it is, read in a savepoint within the one that wrote it', async () => {
		const db = await orm.open();
		await User.create({ name: 'Ann', age: 1 });
		await db.transaction(async tx => {
			const own = await User.findOrFail(1, tx);
			await rejection(
				tx.savepoint(async () => {
					await db.run(new Statement('DELETE FROM users'), tx);
					await db.run(
						new Statement(
							"INSERT INTO users (id, name, age) VALUES (1, 'Eve', 5)",
						),
						tx,
					);
					await rejection(
						tx.savepoint(async () => {
							await User.find(1, tx);
							throw undone;
						}),
					);
					expect([own.name, own.age]).toEqual(['Eve', 5]);
					throw undone;
				}),
			);

			expect([own.name, own.age]).toEqual(['Ann', 1]);
		});
	});

	test('is put right on a model first read there, by a handler', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		await orm.seed(db, ["INSERT INTO users (id, name) VALUES (2, 'Bob')"]);
		const read: User[] = [];
		User.registerEvent('update:before', async (_written, tx) => {
			await db.run(
				new Statement("UPDATE users SET name = 'Zed' WHERE id = 2"),
				tx,
			);
			await db.run(
				new Statement("INSERT INTO users (id, name) VALUES (3, 'Cid')"),
				tx,
			);
			read.push(
				await User.findOrFail(2, tx),
				await User.findOrFail(3, tx),
			);
			throw undone;
		});

		await rejection(ann.update({ name: 'x' }));

		const [bob, cid] = read as [User, User];
		expect(bob.name).toBe('Bob');
		expect(cid.exists).toBe(false);
	});
});

describe('a rollback beside what happened to the model meanwhile', () => {
	const orm = OrmBed.use();
	const late = LateAnswers.use(() => orm.crate);

	test('leaves a model gone that another write deleted', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		User.registerEvent('save:before', () => {});
		const update = late.keep('UPDATE');
		const commit = late.keep('|commit');
		const deleting = db.transaction(async tx => {
			await User.query().where('id', 1).delete(tx);
		});
		await commit.given;
		// It has the writer and finds the row gone, before the page has heard of the delete.
		const saving = rejection(ann.update({ name: 'Annie' }));
		await update.given;
		commit.release();
		await deleting;
		expect(ann.exists).toBe(false);

		update.release();

		expect(String(await saving)).toContain('no longer exist');
		expect(ann.exists).toBe(false);
		expect(ann.isDirty).toBe(false);
	});

	test('shows what a transaction before it committed through its own instance', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		// The page's turn is taken: that commit is shown only after the next transaction has written.
		const list = await User.query().limit(1).get();
		const bob = User.create({ name: 'Bob' });
		const select = late.keep('SELECT');
		await select.given;
		const hasWriter = Promise.withResolvers<void>();
		const renaming = db.transaction(async tx => {
			hasWriter.resolve();
			await (await User.findOrFail(1, tx)).update({ name: 'Annie' }, tx);
		});
		await hasWriter.promise;
		const failing = rejection(
			db.transaction(async tx => {
				await ann.update({ name: 'Eve' }, tx);
				select.release();
				await renaming;
				throw undone;
			}),
		);

		await Promise.all([bob, failing]);
		expect(ann.name).toBe('Annie');
		expect(list.rows).toEqual([ann]);
	});

	/** Ann is renamed in a transaction; `leave` runs before it fails. */
	async function renamed(leave: () => Promise<unknown>): Promise<{
		ann: User;
		name: Watch<string>;
	}> {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const name = new Watch(() => ann.name);
		const complaint = spyOn(console, 'error').mockImplementation(() => {});
		await rejection(
			db.transaction(async tx => {
				await ann.update({ name: 'Eve' }, tx);
				await leave();
				throw undone;
			}),
		);
		complaint.mockRestore();
		return { ann, name };
	}

	test('shows the value put back once the models have left the database', async () => {
		const { name } = await renamed(() => Model.disconnect());

		expect(name.last).toBe('Ann');
		name.stop();
	});

	test('does not take the next database’s rows from their models', async () => {
		let next!: User;
		const { ann } = await renamed(async () => {
			const other = await orm.bed.databaseWith(SCHEMA, {
				path: 'next.sqlite',
			});
			await orm.seed(other, ["INSERT INTO users (name) VALUES ('Next')"]);
			Model.connect(other);
			next = await User.findOrFail(1);
		});

		expect(await User.find(1)).toBe(next);
		expect(next.name).toBe('Next');
		expect(ann.name).toBe('Ann');
	});
});

import { describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import type { Transaction } from '../../src/database/transaction';
import { rejection } from '../../test-kit/rejection';
import { Held } from '../harness/held';
import { Post, Profile, Role, User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { until } from '../harness/until';

const SEED = [
	"INSERT INTO users (name) VALUES ('Ann'), ('Bob'), ('Cy')",
	`INSERT INTO posts (user_id, title) VALUES
		(1, 'A1'), (1, 'A2'), (2, 'B1'), (4, 'waiting for the fourth')`,
	"INSERT INTO profiles (user_id, bio) VALUES (1, 'ann bio')",
];

describe('a relation loading while a transaction that rolls back reads it', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const authored = async (id: number): Promise<Post> =>
		(await Post.query().with('author').where('id', id).first())!;

	test('its answer, dropped for the transaction’s, is asked for again', async () => {
		const db = await open();
		const post = await authored(1);
		const held = new Held(orm.crate, sql =>
			sql.startsWith('SELECT * FROM `users`'),
		);

		const saving = post.update({ user_id: 2 });
		await held.reached(1);
		await rejection(
			db.transaction(async tx => {
				const reading = post.refresh(['author'], tx);
				await held.reached(2);
				held.release();
				await reading;
				throw new Error('undo');
			}),
		);
		await saving;
		held.restore();
		await until(() => post.author!.name === 'Bob');

		expect(post.author!.name).toBe('Bob');
	});

	test('its answer, given after the rollback, is held', async () => {
		const db = await open();
		const post = await authored(1);
		let isFirst = true;
		const held = new Held(orm.crate, sql => {
			if (!isFirst || !sql.startsWith('SELECT * FROM `users`'))
				return false;
			isFirst = false;
			return true;
		});

		const saving = post.update({ user_id: 2 });
		await held.reached(1);
		await rejection(
			db.transaction(async tx => {
				await post.refresh(['author'], tx);
				throw new Error('undo');
			}),
		);
		held.release();
		await saving;
		held.restore();

		expect(post.author!.name).toBe('Bob');
	});
});

describe('a commit put right while a transaction that rolls back has written its row', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};

	/** `write` lands, `half` writes in a transaction that rolls back, and `write` is put right in between: a slow read has held it up. */
	async function beside(
		db: Database,
		write: () => Promise<unknown>,
		half: (tx: Transaction) => Promise<unknown>,
	): Promise<void> {
		const held = new Held(orm.crate, sql => sql.includes('`roles`'));
		const slow = Role.query().get();
		await held.reached(1);
		const landed = held.answered(sql => /^(INSERT|UPDATE) /.test(sql));
		const writing = write();
		await landed;
		await rejection(
			db.transaction(async tx => {
				await half(tx);
				held.release();
				await slow;
				await writing;
				throw new Error('undo');
			}),
		);
		held.restore();
	}
	const everyone = (): Promise<User[]> =>
		User.query().with('posts', 'profile').orderBy('id').toArray();

	test('a row moved by both is in the list the commit moved it to', async () => {
		const db = await open();
		const users = await everyone();
		const post = (await Post.find(1))!;
		const posts = () =>
			users.map(user => user.posts.pluck('title').sort().join());

		await beside(
			db,
			() => post.update({ user_id: 2 }),
			tx => post.update({ user_id: 3 }, tx),
		);
		await until(() => posts()[1] === 'A1,B1');

		expect(posts()).toEqual(['A2', 'A1,B1', '']);
	});

	test('a row moved by both is on the to-one the commit moved it to', async () => {
		const db = await open();
		const users = await everyone();
		const profile = (await Profile.find(1))!;
		const profiles = () => users.map(user => user.profile?.id);

		await beside(
			db,
			() => profile.update({ user_id: 2 }),
			tx => profile.update({ user_id: 3 }, tx),
		);
		await until(() => profiles()[1] === 1);

		expect(profiles()).toEqual([undefined, 1, undefined]);
	});

	test('a row created is held by the to-one the transaction had pointed elsewhere', async () => {
		const db = await open();
		const post = (await Post.query()
			.with('author')
			.where('id', 4)
			.first())!;

		await beside(
			db,
			() => User.create({ name: 'Dee' }),
			tx => post.update({ user_id: 3 }, tx),
		);
		await until(() => post.author !== null);

		expect([post.user_id, post.author?.name]).toEqual([4, 'Dee']);
	});

	test('a list read inside a savepoint that rolls back within the one that moved a row', async () => {
		const db = await open();
		const bob = (await User.find(2))!;
		const post = (await Post.find(3))!;

		await db.transaction(async tx => {
			await rejection(
				tx.savepoint(async () => {
					await post.update({ user_id: 3 }, tx);
					await rejection(
						tx.savepoint(async () => {
							await bob.load('posts');
							throw new Error('undo inner');
						}),
					);
					await Bun.sleep(5);
					throw new Error('undo outer');
				}),
			);
			await until(() => bob.posts.length === 1);
		});

		expect(bob.posts.pluck('title')).toEqual(['B1']);
	});

	test('a relation both transactions read is shared again, the first of them committed', async () => {
		const db = await open();
		const [ann] = await everyone();
		const held = new Held(orm.crate, sql => sql.includes('`roles`'));
		const slow = Role.query().get();
		await held.reached(1);
		let isDone = false;
		const first = db.transaction(async tx => {
			await ann!.update({ name: 'Anna' }, tx);
			await ann!.refresh(['posts', 'profile'], tx);
			isDone = true;
		});
		await until(() => isDone);
		await rejection(
			db.transaction(async tx => {
				await ann!.refresh(['posts', 'profile'], tx);
				held.release();
				await slow;
				await first;
				throw new Error('undo');
			}),
		);
		held.restore();
		const post = (await Post.find(1))!;
		const profile = (await Profile.find(1))!;
		await until(() => ann!.posts.includes(post));

		expect(ann!.posts.includes(post)).toBe(true);
		expect(ann!.profile).toBe(profile);
		await profile.delete();
		await post.delete();
		expect(ann!.profile).toBeNull();
		expect(ann!.posts.pluck('title')).toEqual(['A2']);
	});

	test('a list read while the transaction has a row of it elsewhere holds that row again', async () => {
		const db = await open();
		const bob = (await User.find(2))!;
		const post = (await Post.find(3))!;

		await rejection(
			db.transaction(async tx => {
				await post.update({ user_id: 3 }, tx);
				await bob.load('posts');
				throw new Error('undo');
			}),
		);
		await until(() => bob.posts.length === 1);

		expect(bob.posts.at(0)).toBe(post);
	});
});

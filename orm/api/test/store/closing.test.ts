import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import { DatabaseError, OrmError } from '../../src/errors';
import { Model } from '../../src/model/model';
import { ConnectionStore } from '../../src/store/connection-store';
import { Query } from '../../src/store/query.svelte';
import { rejection } from '../../test-kit/rejection';
import { reported } from '../../test-kit/unawaited';
import { mounted } from '../../test-kit/watch.svelte';
import { Held } from '../harness/held';
import { Comment, Post, SCHEMA, User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { Ages, Census, Named, Users } from '../harness/stores.svelte';

/** Several live queries, a count and an eager load, as a store of an app declares them. */
class Shelf extends ConnectionStore {
	readonly users = this.query(() =>
		User.query().with('posts').orderBy('name'),
	);
	readonly posts = this.query(() => Post.query().with('author'));
	readonly total = this.counted(() => User.query());
}

/** A page of users and the sum of their ages: a new user makes both ask the database again. */
class Page extends ConnectionStore {
	readonly users = this.query(() => User.query().orderBy('name').limit(5));
	readonly ages = this.summed(() => User.query(), 'age');
}

/** One more turn of the event loop, so a rejection nobody holds is reported within the test. */
function turn(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}

describe('a database closed while its loads are out', () => {
	const orm = OrmBed.use();
	const errors = reported();
	let held: Held | null = null;
	const hold = (holds: (sql: string) => boolean): Held =>
		(held = new Held(orm.crate, holds));
	afterEach(() => {
		held?.restore();
		held = null;
	});

	/** A database whose models are connected and whose check before first use has not run. */
	async function unchecked(): Promise<Database> {
		const database = await orm.bed.databaseWith(SCHEMA);
		Model.connect(database);
		return database;
	}

	/** Builds the stores and lets their effects start the first loads; returns each value's `settled`. */
	function build(): (() => Promise<unknown>)[] {
		const users = Users.get();
		const ages = Ages.get();
		const census = Census.get();
		const named = Named.get();
		const shelf = Shelf.get();
		flushSync();
		return [
			() => users.all.settled(),
			() => users.total.settled(),
			() => ages.total.settled(),
			() => ages.mean.settled(),
			() => ages.youngest.settled(),
			() => ages.oldest.settled(),
			() => census.users.settled(),
			() => named.count.settled(),
			() => shelf.users.settled(),
			() => shelf.posts.settled(),
			() => shelf.total.settled(),
		];
	}

	test('stores ended and the database closed while the check before first use is out report nothing and leave nothing unhandled or pending', async () => {
		const database = await unchecked();
		const check = hold(sql => sql.includes('sqlite_master'));
		const values = build();
		await check.reached(1);

		await database.close();
		check.release();
		await Promise.all(values.map(settled => settled()));
		await turn();

		// The crate's own answer: the handle had closed before the held check reached it.
		expect(await check.settled()).toEqual([
			expect.objectContaining({ code: 'misuse' }),
		]);
		expect(errors).toEqual([]);
	});

	test('the same, closed the way an app closes it, through disconnect', async () => {
		await unchecked();
		const check = hold(sql => sql.includes('sqlite_master'));
		const values = build();
		await check.reached(1);

		await Model.disconnect();
		check.release();
		await check.settled();
		await Promise.all(values.map(settled => settled()));
		await turn();

		expect(errors).toEqual([]);
	});

	test('first reads sent before the close and answered after it reject to owners that ended, which report nothing', async () => {
		const database = await orm.open();
		await User.create({ name: 'Ann' });
		const reads = hold(sql => sql.startsWith('SELECT'));
		const values = build();
		await reads.reached(1);

		await database.close();
		reads.release();
		const answers = await reads.settled();
		await Promise.all(values.map(settled => settled()));
		await turn();

		expect(answers.length).toBeGreaterThan(0);
		for (const answer of answers)
			expect(answer).toMatchObject({ code: 'misuse' });
		expect(errors).toEqual([]);
	});

	test('a query built again just before the end reports nothing', async () => {
		const database = await orm.open();
		const reads = hold(sql => sql.startsWith('SELECT'));
		const users = Users.get();
		flushSync();
		await reads.reached(1);

		users.onlyActive = true;
		flushSync();
		await database.close();
		reads.release();
		await reads.settled();
		await turn();

		expect(errors).toEqual([]);
	});

	test('a statement asked for after the close rejects once, to its caller, whether or not the check before first use had answered', async () => {
		const database = await unchecked();
		const check = hold(sql => sql.includes('sqlite_master'));
		const waiting = rejection(
			database.run(new Statement('SELECT 1 AS one')),
		);
		await check.reached(1);

		await database.close();
		const before = rejection(database.run(new Statement('SELECT 2')));
		check.release();
		const after = rejection(database.run(new Statement('SELECT 3')));
		const writing = rejection(database.transaction(async () => {}));
		await turn();

		expect(await waiting).toBeInstanceOf(DatabaseError);
		for (const failure of [await before, await after, await writing]) {
			expect(failure).toBeInstanceOf(OrmError);
			expect(String(failure.message)).toContain('is closed');
		}
		expect(errors).toEqual([]);
	});

	test('a live value whose owner is alive reports its database closing under it once', async () => {
		const database = await orm.open();
		const reads = hold(sql => sql.startsWith('SELECT'));
		const users = mounted(() => new Query(() => User.query()));
		await reads.reached(1);

		await database.close();
		reads.release();
		await users.made.settled();
		await turn();
		users.unmount();

		expect(errors).toEqual([users.made.error]);
		expect(users.made.error).toBeInstanceOf(DatabaseError);
	});

	test('a store that lives still reports a read that failed once', async () => {
		await orm.open();
		orm.crate.failNext('run', {
			code: 'unknown',
			message: 'disk I/O error',
			transactionEnded: false,
		});
		const users = Users.get();
		await users.all.settled();
		await users.total.settled();

		expect(errors).toHaveLength(1);
	});
});

describe('a commit put right while the owners of what it puts right end', () => {
	const orm = OrmBed.use();
	const errors = reported();
	let held: Held | null = null;
	afterEach(() => {
		held?.restore();
		held = null;
	});

	test('values whose owner ended before they answered do not fail the write', async () => {
		const database = await orm.open();
		const page = Page.get();
		await page.users.settled();
		await page.ages.settled();
		const reads = (held = new Held(orm.crate, sql =>
			sql.startsWith('SELECT'),
		));

		const writing = rejection(User.create({ name: 'Ann', age: 30 }));
		await reads.reached(1);
		await database.close();
		reads.release();
		await reads.settled();
		await turn();

		expect(await writing).not.toBeInstanceOf(Error);
		expect(errors).toEqual([]);
	});

	test('a loaded relation released before its refetch answered does not fail the write', async () => {
		const database = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		await ann.load('posts');
		const reads = (held = new Held(orm.crate, sql =>
			sql.startsWith('SELECT'),
		));

		const writing = rejection(Post.create({ user_id: ann.id, title: 'p' }));
		await reads.reached(1);
		ann.$relations.clear('posts');
		await database.close();
		reads.release();
		await reads.settled();
		await turn();

		expect(await writing).not.toBeInstanceOf(Error);
		expect(errors).toEqual([]);
	});

	test('a loaded relation read again after an awaited save reports nothing once the database is left', async () => {
		await orm.open();
		await User.create({ name: 'Ann' });
		Post.registerEvent('create:after', async (written, tx) => {
			for (const [post] of written)
				await Comment.create({ post_id: post.id, body: 'first' }, tx);
		});
		const post = new Post().fill({ title: 'Draft', user_id: 1 });
		await post.load('comments');
		await post.save();

		await Model.disconnect();
		await turn();

		expect(errors).toEqual([]);
	});

	test('a loaded relation that was reading for its new key as the database was left does not fail the write', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const bob = await User.create({ name: 'Bob' });
		const post = await Post.create({ user_id: ann.id, title: 'p' });
		await post.load('author');
		const reads = (held = new Held(orm.crate, sql =>
			sql.startsWith('SELECT'),
		));

		const writing = rejection(post.update({ user_id: bob.id }));
		await reads.reached(1);
		await Model.disconnect();
		reads.release();

		expect(await writing).not.toBeInstanceOf(Error);
		expect(errors).toEqual([]);
	});

	test('a value whose owner lives still fails the write, and is not reported', async () => {
		const database = await orm.open();
		const page = mounted(
			() => new Query(() => User.query().orderBy('name').limit(5)),
		);
		await page.made.settled();
		const reads = (held = new Held(orm.crate, sql =>
			sql.startsWith('SELECT'),
		));

		const writing = rejection(User.create({ name: 'Ann' }));
		await reads.reached(1);
		await database.close();
		reads.release();
		await reads.settled();
		const failure = await writing;
		page.unmount();

		expect(failure).toMatchObject({
			failures: [{ source: 'collections' }],
		});
		expect(errors).toEqual([]);
	});
});

import { describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import type { Transaction } from '../../src/database/transaction';
import type {
	Collection,
	LiveCollection,
} from '../../src/query/collection.svelte';
import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { Held } from '../harness/held';
import { Post, Role, User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { rejection } from '../../test-kit/rejection';

class Person extends Model<typeof Person.schema> {
	static readonly schema = this.define({
		table: 'people',
		columns: {
			id: Column.integer().primary().generated(),
			code: Column.text(),
		},
	});

	declare tasks: Collection<Task>;
	static readonly relations = {
		tasks: this.hasMany(() => Task, {
			foreignKey: 'owner',
			localKey: 'code',
		}),
	};
}

class Task extends Model<typeof Task.schema> {
	static readonly schema = this.define({
		table: 'tasks',
		columns: {
			id: Column.integer().primary().generated(),
			owner: Column.text(),
			title: Column.text(),
		},
	});
}

const SEED = [
	"INSERT INTO users (name) VALUES ('Ann'), ('Bob'), ('Cy')",
	`INSERT INTO posts (user_id, title, published) VALUES
		(1, 'A1', 1), (1, 'A2', 0), (2, 'B1', 1), (NULL, 'Orphan', 1)`,
	`INSERT INTO comments (post_id, body, sort) VALUES
		(1, 'c1', 2), (1, 'c2', 1), (3, 'c3', 1)`,
];

function within<T>(promise: Promise<T>, ms: number): Promise<T | 'pending'> {
	return Promise.race([
		promise,
		new Promise<'pending'>(resolve =>
			setTimeout(() => resolve('pending'), ms),
		),
	]);
}

describe('lazy loads racing', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};

	test('a dropped load waiting on a later one that rejects still settles and resolves', async () => {
		const db = await open();
		const ann = (await User.find(1))!;
		let ended!: Transaction;
		await db.transaction(async tx => {
			ended = tx;
		});

		const first = ann.load('posts');
		ann.$relations.clear('posts');
		const second = ann.load('posts', ended);

		const secondError = await rejection(second);
		const settled = await within(first, 2000);

		expect(secondError).toBeInstanceOf(Error);
		expect(settled).not.toBe('pending');
		expect((settled as Collection<Post>).length).toBe(2);
	});

	test('a rollback does not put back an older value over one loaded outside the transaction afterwards', async () => {
		const db = await open();
		const ann = (await User.find(1))!;
		await ann.load('posts');
		let outside: Collection<Post> | undefined;

		await rejection(
			db.transaction(async tx => {
				await ann.refresh(['posts'], tx);
				// Another flow of the app refreshes outside the transaction.
				await ann.refresh(['posts.comments']);
				outside = ann.posts;
				throw new Error('undo');
			}),
		);

		expect(ann.posts).toBe(outside!);
		expect(() => ann.posts.at(0)!.comments).not.toThrow();
	});

	test('a key saved while the relation is synced ends on the rows of the new key', async () => {
		const db = await open();
		await db.run(
			new Statement(
				'CREATE TABLE people (id INTEGER PRIMARY KEY, code TEXT); ' +
					'CREATE TABLE tasks (id INTEGER PRIMARY KEY, owner TEXT, title TEXT)',
			),
		);
		const ann = await Person.create({ code: 'a' });
		await Task.createMany([
			{ owner: 'a', title: 'one' },
			{ owner: 'b', title: 'two' },
		]);
		await ann.load('tasks');
		// A slow read elsewhere, which what follows the sync waits for.
		const slow = new Held(orm.crate, sql => sql.includes('`roles`'));
		const roles = Role.query().get();
		await slow.reached(1);
		const landed = slow.answered(sql => sql.startsWith('DELETE'));
		const syncing = ann.sync('tasks', []);
		await landed;
		const reload = new Held(orm.crate, sql =>
			sql.startsWith('SELECT * FROM `tasks`'),
		);

		const saving = ann.update({ code: 'b' });
		await reload.reached(1);
		slow.release();
		await roles;
		await syncing;
		reload.release();
		await saving;
		slow.restore();

		expect(ann.tasks.pluck('title')).toEqual(['two']);
	});

	test('two loads in one rolled-back transaction put back the value from before it', async () => {
		const db = await open();
		const ann = (await User.find(1))!;
		const before = await ann.load('posts');

		await rejection(
			db.transaction(async tx => {
				await ann.refresh(['posts'], tx);
				await tx.savepoint(async () => {
					await ann.refresh(['posts'], tx);
				});
				throw new Error('undo');
			}),
		);

		expect(ann.posts).toBe(before);
	});

	test('a failed savepoint puts back the value loaded inside it, and the outer transaction commits', async () => {
		const db = await open();
		const ann = (await User.find(1))!;
		const before = await ann.load('posts');

		await db.transaction(async tx => {
			await rejection(
				tx.savepoint(async () => {
					await ann.refresh(['posts'], tx);
					throw new Error('undo inner');
				}),
			);
		});

		expect(ann.posts).toBe(before);
	});

	test('a nested load whose child segment is cleared while its query is answered loads it again', async () => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		const ann = (await User.find(1))!;
		await ann.load('posts');
		const post = ann.posts.at(0)!;

		const crate = orm.crate;
		const original = crate.invoke.bind(crate);
		let release!: () => void;
		const gate = new Promise<void>(resolve => (release = resolve));
		let held = false;
		crate.invoke = async (command: string, args: unknown) => {
			const sql = (args as { sql?: string } | undefined)?.sql ?? '';
			if (!held && sql.includes('FROM `comments`')) {
				held = true;
				const answer = await original(command, args);
				await gate;
				return answer;
			}
			return original(command, args);
		};

		const loading = ann.load('posts.comments');
		while (!held) await new Promise(resolve => setTimeout(resolve, 0));
		post.$relations.clear('comments');
		release();
		await loading;

		expect(post.comments).toHaveLength(2);
	});
});

describe('eager loads racing', () => {
	const orm = OrmBed.use();

	test('a live query refetched while another query loads its new rows shows them loaded', async () => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		const live = (await Post.query()
			.where('title', 'Late')
			.with('author')
			.get()) as LiveCollection<Post>;
		await orm.seed(db, [
			"INSERT INTO posts (user_id, title, published) VALUES (1, 'Late', 1)",
		]);

		const crate = orm.crate;
		const original = crate.invoke.bind(crate);
		let firstSent!: () => void;
		const first = new Promise<void>(resolve => (firstSent = resolve));
		let secondSent!: () => void;
		const second = new Promise<void>(resolve => (secondSent = resolve));
		let releaseSecond!: () => void;
		const secondGate = new Promise<void>(
			resolve => (releaseSecond = resolve),
		);
		let authors = 0;
		crate.invoke = async (command: string, args: unknown) => {
			const sql = (args as { sql?: string } | undefined)?.sql ?? '';
			if (!sql.includes('FROM `users`')) return original(command, args);
			const turn = ++authors;
			if (turn === 1) {
				firstSent();
				await second;
			}
			if (turn === 2) {
				secondSent();
				await secondGate;
			}
			return original(command, args);
		};

		// The harness may answer two queries in either order, so the second starts only once the
		// refetch's authors are asked for: the first `users` query is the refetch's.
		const refetching = live.refetch();
		await first;
		const other = Post.query()
			.where('title', 'Late')
			.with('author')
			.toArray();
		await refetching;

		const shown = live.rows.map(post => post.author?.name);
		releaseSecond();
		const [read] = await other;

		expect(shown).toEqual(['Ann']);
		expect(read!.author?.name).toBe('Ann');
		live.release();
	});
});

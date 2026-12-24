import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { ConnectionStore } from '../../src/store/connection-store';
import { Loaded } from '../../src/store/loaded.svelte';
import { Query } from '../../src/store/query.svelte';
import { mounted } from '../../test-kit/watch.svelte';
import { Held } from '../harness/held';
import { Note, Post, SCHEMA, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

/** A view of the active users. */
class Active extends Model<typeof Active.schema> {
	static readonly schema = this.define({
		table: 'active_users',
		columns: {
			id: Column.integer().primary(),
			name: Column.text(),
		},
		reads: () => [User.reading('active')],
	});
}

/** A page that counts with a filter, built while its table is empty. */
class Scan extends ConnectionStore {
	readonly kept = this.counted(() => User.query().where('active', true));
}

const VIEW =
	'CREATE VIEW active_users AS SELECT id, name FROM users WHERE active = 1';
const INSERT = (sql: string) => sql.startsWith('INSERT INTO `users`');
const counts = (sql: string) => sql.startsWith('SELECT COUNT(');

describe('a live value read while a write lands', () => {
	const orm = OrmBed.use();
	let held: Held | null = null;
	const made: { unmount(): void }[] = [];
	afterEach(() => {
		held?.restore();
		held = null;
		made.splice(0).forEach(shown => shown.unmount());
	});

	const mount = <T>(make: () => T): T => {
		const shown = mounted(make);
		made.push(shown);
		return shown.made;
	};

	async function open(seed: string[] = []): Promise<void> {
		const database = await orm.bed.databaseWith([...SCHEMA, VIEW]);
		Model.connect(database);
		await orm.seed(database, seed);
	}

	const asked = () => orm.crate.statements.filter(counts).length;

	/**
	 * `write` lands while `read` waits for its turn behind a held read of notes, so `read` asks
	 * the database after the write landed and before the write is put right.
	 */
	async function landedFirst<T>(
		read: () => T,
		write: () => Promise<unknown>,
		picks: (sql: string) => boolean = INSERT,
		statements = 1,
	): Promise<T> {
		const turns = (held = new Held(orm.crate, sql =>
			sql.includes('FROM `notes`'),
		));
		const busy = Note.query().liveCount();
		await turns.reached(1);
		const value = read();
		const landed = turns.answered(picks, statements);
		const writing = write();
		await landed;
		turns.release();
		await Promise.all([busy, writing]);
		return value;
	}

	test('a count with a filter, built on an empty table, counts the first row once when it landed during its first read', async () => {
		await open();
		const scan = await landedFirst(
			() => {
				const built = Scan.get();
				flushSync();
				return built;
			},
			() => User.create({ name: 'Ann', active: true }),
		);

		expect(await scan.kept.settled()).toBe(1);

		const before = asked();
		await User.create({ name: 'Bob', active: true });

		expect(scan.kept.current).toBe(2);
		expect(asked()).toBe(before);
	});

	test('a count with no filter counts it once too', async () => {
		await open();
		const all = await landedFirst(
			() => User.query().liveCount(),
			() => User.create({ name: 'Ann' }),
		);

		expect(all.current).toBe(1);
	});

	test('rows created in one commit from empty are counted once each', async () => {
		await open();
		const active = await landedFirst(
			() => User.query().where('active', true).liveCount(),
			() =>
				User.createMany(
					['Ann', 'Bob', 'Cy'].map(name => ({ name, active: true })),
				),
		);

		expect(active.current).toBe(3);
	});

	test('rows created in several commits from empty are counted once each', async () => {
		await open();
		const active = await landedFirst(
			() => User.query().where('active', true).liveCount(),
			() =>
				Promise.all(
					['Ann', 'Bob', 'Cy'].map(name =>
						User.create({ name, active: true }),
					),
				),
			INSERT,
			3,
		);

		expect(active.current).toBe(3);
	});

	test('a row deleted is taken off once', async () => {
		await open([
			"INSERT INTO users (name, active) VALUES ('Ann', 1), ('Bob', 1)",
		]);
		const ann = (await User.find(1))!;
		const active = await landedFirst(
			() => User.query().where('active', true).liveCount(),
			() => ann.delete(),
			sql => sql.startsWith('DELETE FROM `users`'),
		);

		expect(active.current).toBe(1);
	});

	test('read before the write began, it is moved by the write without asking', async () => {
		await open();
		const active = await User.query().where('active', true).liveCount();
		const before = asked();

		await User.create({ name: 'Ann', active: true });

		expect(active.current).toBe(1);
		expect(asked()).toBe(before);
	});

	test('read while a write that began before it is still out, it asks again once the write lands', async () => {
		await open();
		const writes = (held = new Held(orm.crate, INSERT));
		const writing = User.create({ name: 'Ann', active: true });
		await writes.reached(1);
		const active = await User.query().where('active', true).liveCount();
		expect(active.current).toBe(0);

		writes.release();
		await writing;

		expect(active.current).toBe(1);
	});

	test('a sum, mean, least and greatest read while a row lands each hold it once', async () => {
		await open();
		const values = await landedFirst(
			() => {
				const active = () => User.query().where('active', true);
				return Promise.all([
					active().liveSum('age'),
					active().liveAvg('age'),
					active().liveMin('age'),
					active().liveMax('age'),
				]);
			},
			() => User.create({ name: 'Ann', active: true, age: 30 }),
		);

		expect(values.map(value => value.current)).toEqual([30, 30, 30, 30]);
	});

	test('a live collection under a limit holds the row once', async () => {
		await open();
		const users = await landedFirst(
			() =>
				mount(
					() =>
						new Query(() =>
							User.query()
								.where('active', true)
								.orderBy('name')
								.limit(2),
						),
				),
			() => User.create({ name: 'Ann', active: true }),
		);
		await users.settled();

		expect(users.collection.pluck('name')).toEqual(['Ann']);
	});

	test('a count through whereHas counts the row once', async () => {
		await open(["INSERT INTO users (name, active) VALUES ('Ann', 1)"]);
		const authors = await landedFirst(
			() => User.query().whereHas('posts').liveCount(),
			() => Post.create({ title: 'A1', user_id: 1, published: true }),
			sql => sql.startsWith('INSERT INTO `posts`'),
		);

		expect(authors.current).toBe(1);
	});

	test('a count over a view counts the row once', async () => {
		await open();
		const active = await landedFirst(
			() => Active.query().liveCount(),
			() => User.create({ name: 'Ann', active: true }),
		);

		expect(active.current).toBe(1);
	});

	test('a count inside a loaded value counts the row once', async () => {
		await open();
		const loaded = await landedFirst(
			() =>
				mount(
					() =>
						new Loaded(
							() => User.query().where('active', true).count(),
							0,
							{ reads: () => [User.reading('active')] },
						),
				),
			() => User.create({ name: 'Ann', active: true }),
		);

		expect(await loaded.settled()).toBe(1);
	});
});

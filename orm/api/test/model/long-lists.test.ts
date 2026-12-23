import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import { SqlWriter } from '../../src/sql/sql-writer';
import { Count } from '../../src/store/count.svelte';
import { Query } from '../../src/store/query.svelte';
import { SelectBuilder } from '../../src/sql/select';
import { User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { mounted } from '../../test-kit/watch.svelte';

const ROWS = 80_000;
const ids = Array.from({ length: 40_000 }, (_, index) => index * 2 + 1);

const SEED = [
	`WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM n WHERE id < ${ROWS})
		INSERT INTO users (id, name, email, active) SELECT id, 'user ' || id, NULL, id % 2 FROM n`,
	`INSERT INTO posts (user_id, title) VALUES (1, 'by one'), (2, 'by two'), (79999, 'by the last')`,
];

describe('a list longer than SQLite takes in one statement', () => {
	const orm = OrmBed.use();
	const made: { unmount(): void }[] = [];
	afterEach(() => made.splice(0).forEach(mount => mount.unmount()));
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};

	test('binds as one value, and every way of reading follows it', async () => {
		await open();
		const among = User.query().whereIn('id', ids);

		expect(await among.count()).toBe(ids.length);
		expect(await among.exists()).toBe(true);
		expect((await among.orderBy('id', 'desc').first())!.id).toBe(79_999);
		expect(
			await among.orderBy('id').limit(3).offset(1).pluck('id'),
		).toEqual([3, 5, 7]);
		expect((await among.toArray()).length).toBe(ids.length);
		expect(orm.crate.calls.every(call => call.params.length <= 1)).toBe(
			true,
		);
	});

	test('the list is read through json_each, which keeps the key lookup', async () => {
		const db = await open();
		const statement = User.query().whereIn('id', ids).toStatement();

		const plan = await db.run(
			new Statement(
				`EXPLAIN QUERY PLAN ${statement.sql}`,
				statement.params,
			),
		);

		expect(statement.sql).toContain('IN (SELECT +value FROM json_each(?))');
		expect(plan.rows.map(row => row.detail)).toContain(
			'SEARCH users USING INTEGER PRIMARY KEY (rowid=?)',
		);
	});

	test('whereNotIn, strings, and a null in the list keep their meaning', async () => {
		await open();
		const names = ids.map(id => `user ${id}`);

		expect(await User.query().whereNotIn('id', ids).count()).toBe(
			ROWS - ids.length,
		);
		expect(await User.query().whereIn('name', names).count()).toBe(
			ids.length,
		);
		expect(
			await User.query()
				.whereIn('email', [...names, null])
				.count(),
		).toBe(ROWS);
		expect(
			await User.query()
				.whereNotIn('email', [...names, null])
				.count(),
		).toBe(0);
		expect(
			await User.query()
				.whereIn(
					'active',
					ids.map(id => id % 4 === 1),
				)
				.count(),
		).toBe(ROWS);
	});

	// Each write reads its 40,000 rows whole for its events, about five seconds on an idle machine.
	test('an update and a delete over the list run inside a transaction', async () => {
		const db = await open();

		await db.transaction(async tx => {
			await User.query().whereIn('id', ids).update({ age: 7 }, tx);
			await User.query().whereNotIn('id', ids).delete(tx);
		});

		expect(await User.query().count()).toBe(ids.length);
		expect(await User.query().where('age', 7).count()).toBe(ids.length);
	}, 30_000);

	test('whereHas carries a long list into its subquery', async () => {
		await open();

		const authors = await User.query()
			.whereHas('posts', posts => posts.whereIn('user_id', ids))
			.orderBy('id')
			.pluck('id');

		expect(authors).toEqual([1, 79_999]);
	});

	test('a live collection and a live count over the list follow a write', async () => {
		await open();
		const users = mounted(
			() => new Query(() => User.query().whereIn('id', ids).limit(5)),
		);
		const count = mounted(
			() =>
				new Count(() =>
					User.query().whereIn('id', ids).where('active', true),
				),
		);
		made.push(users, count);
		await users.made.settled();

		expect(await count.made.settled()).toBe(ids.length);

		await (await User.find(1))!.delete();
		await users.made.settled();

		expect(count.made.current).toBe(ids.length - 1);
		expect(users.made.collection.pluck('id')).toEqual([3, 5, 7, 9, 11]);
	});

	test('a relation to that many rows is loaded in the order it asks for', async () => {
		const db = await orm.open();
		await User.create({ name: 'Ann' });
		await orm.seed(db, [
			`WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM n WHERE id < ${ids.length})
				INSERT INTO roles (id, name) SELECT id, printf('%06d', ${ids.length} - id) FROM n`,
			'INSERT INTO user_roles (user_id, role_id) SELECT 1, id FROM roles',
		]);

		const [ann] = await User.query()
			.with({ roles: roles => roles.orderBy('name') })
			.toArray();

		const names = ann!.roles.pluck('name');
		expect(names).toHaveLength(ids.length);
		expect(names.every((name, at) => Number(name) === at)).toBe(true);
	});

	test('several columns matched together bind as one value too', async () => {
		const db = await open();
		const tuples = ids.map(id => [`user ${id}`, id % 2]);

		const statement = SelectBuilder.from('users')
			.selectAggregate('count', '*', 'aggregate')
			.whereTuplesIn(['name', 'active'], tuples)
			.toStatement();
		const { rows } = await db.run(statement);

		expect(statement.params).toHaveLength(1);
		expect(rows[0]!.aggregate).toBe(ids.length);
	});

	test('a list at the threshold or under it binds value by value, as before', () => {
		const short = Array.from(
			{ length: SqlWriter.LONG_LIST },
			(_, at) => at,
		);

		const statement = User.query().whereIn('id', short).toStatement();

		expect(statement.params).toEqual(short);
		expect(statement.sql).not.toContain('json_each');
	});
});

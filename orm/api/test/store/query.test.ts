import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import { QueryError, Unawaited } from '../../src/errors';
import { Count } from '../../src/store/count.svelte';
import { Loaded } from '../../src/store/loaded.svelte';
import { Query } from '../../src/store/query.svelte';
import { Model } from '../../src/model/model';
import { User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { Users } from '../harness/stores.svelte';
import { reported } from '../../test-kit/unawaited';
import { mounted, State, Watch } from '../../test-kit/watch.svelte';

describe('a query', () => {
	const orm = OrmBed.use();
	const errors = reported();
	const made: { unmount(): void }[] = [];
	const query = <T>(make: () => T): T => {
		const mount = mounted(make);
		made.push(mount);
		return mount.made;
	};
	afterEach(() => made.splice(0).forEach(mount => mount.unmount()));

	test('loads itself: empty and not loaded until the first result lands', async () => {
		await orm.open();
		await User.create({ name: 'Ann' });
		const users = query(
			() => new Query(() => User.query().orderBy('name')),
		);

		expect(users.rows.length).toBe(0);
		expect(users.loaded).toBe(false);

		await users.settled();

		expect(users.collection.pluck('name')).toEqual(['Ann']);
		expect(users.loaded).toBe(true);
	});

	test('follows commits: what reads it is shown each commit that changed the rows', async () => {
		await orm.open();
		const users = query(
			() => new Query(() => User.query().orderBy('name')),
		);
		await users.settled();
		const names = new Watch(() => [...users].map(user => user.name).join());

		await User.create({ name: 'Bob' });
		await User.create({ name: 'Ann' });

		expect(names.seen).toEqual(['', 'Bob', 'Ann,Bob']);
	});

	test('is built again when state it read changes, and the collection follows the new query', async () => {
		await orm.open();
		await User.create({ name: 'Ann', active: true });
		await User.create({ name: 'Bob', active: false });
		const onlyActive = new State(false);
		const users = query(
			() =>
				new Query(() =>
					onlyActive.value
						? User.query().where('active', true)
						: User.query(),
				),
		);
		await users.settled();
		expect(users.rows.length).toBe(2);

		onlyActive.value = true;
		await users.settled();

		expect(users.collection.pluck('name')).toEqual(['Ann']);
		await User.create({ name: 'Cid', active: true });
		expect(users.collection.pluck('name')).toEqual(['Ann', 'Cid']);
	});

	test('gives its first row, and follows that row’s own commits as well as which row it is', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const users = query(
			() => new Query(() => User.query().orderBy('name').limit(1)),
		);
		const first = new Watch(() => users.first?.name ?? null);
		await users.settled();

		await ann.update({ name: 'Bea' });
		await User.create({ name: 'Al' });

		expect(first.seen).toEqual([null, 'Ann', 'Bea', 'Al']);
	});

	test('a failed load keeps the rows it had and reports the error', async () => {
		await orm.open();
		const users = query(
			() =>
				new Query(() =>
					User.query().whereRaw('no_such_column = ?', [1]),
				),
		);
		await users.settled();

		expect(users.rows.length).toBe(0);
		expect(users.error).toBeInstanceOf(Error);
		expect(users.loaded).toBe(false);
		expect(errors).toEqual([users.error]);
	});

	test('a count whose load fails reports it once, and one ended before it answered reports nothing', async () => {
		await orm.open();
		const counted = query(
			() =>
				new Count(() =>
					User.query().whereRaw('no_such_column = ?', [1]),
				),
		);
		await counted.settled();
		expect(errors).toEqual([counted.error]);

		const ended = mounted(
			() =>
				new Count(() =>
					User.query().whereRaw('no_such_column = ?', [2]),
				),
		);
		ended.unmount();
		await new Promise(resolve => setTimeout(resolve, 50));
		expect(errors).toHaveLength(1);
	});

	test('rebuilt several times while a load runs, it loads the latest build alone after it', async () => {
		await orm.open();
		await User.create({ name: 'Ann' });
		await User.create({ name: 'Bob' });
		const term = new State('A');
		const crate = orm.crate;
		const original = crate.invoke.bind(crate);
		let reached!: () => void;
		const atRead = new Promise<void>(resolve => (reached = resolve));
		let release!: () => void;
		const gate = new Promise<void>(resolve => (release = resolve));
		let held = false;
		crate.invoke = async (command: string, args: unknown) => {
			const sql = (args as { sql?: string } | undefined)?.sql ?? '';
			const answer = await original(command, args);
			if (!held && sql.startsWith('SELECT * FROM `users`')) {
				held = true;
				reached();
				await gate;
			}
			return answer;
		};
		crate.calls.length = 0;

		try {
			const users = query(
				() =>
					new Query(() =>
						User.query().where('name', 'LIKE', `${term.value}%`),
					),
			);
			await atRead;
			for (const typed of ['B', 'Bo', 'Bob']) {
				term.value = typed;
				flushSync();
			}
			release();
			await users.settled();

			expect(users.collection.pluck('name')).toEqual(['Bob']);
			const asked = crate.calls.filter(call =>
				call.sql?.startsWith('SELECT * FROM `users`'),
			);
			expect(asked.map(call => call.params)).toEqual([['A%'], ['Bob%']]);
		} finally {
			crate.invoke = original;
		}
	});

	test('stops following once what made it is gone', async () => {
		await orm.open();
		const mount = mounted(() => new Query(() => User.query()));
		const users = mount.made;
		await users.settled();

		mount.unmount();
		await User.create({ name: 'Ann' });

		expect(users.rows.length).toBe(0);
	});

	test('made outside a store or a component, it is refused by Svelte', async () => {
		await orm.open();
		expect(() => new Query(() => User.query())).toThrow(/effect_orphan/);
	});

	test('as a store’s field it loads with the store, feeds what the store derives, and ends with its database', async () => {
		const database = await orm.open();
		await User.create({ name: 'Ann', active: true });
		await User.create({ name: 'Bob', active: false });
		const users = Users.get();
		await users.all.settled();
		expect(users.names).toBe('Ann,Bob');

		users.onlyActive = true;
		await users.all.settled();
		expect(users.names).toBe('Ann');

		await database.close();
		Model.connect(orm.bed.database());
		await User.create({ name: 'Cy', active: true });
		expect(users.names).toBe('Ann');
	});

	test('built again the same, from a new array of the same values, it keeps its collection and asks for nothing', async () => {
		await orm.open();
		const [ann, bob] = await User.createMany([
			{ name: 'Ann' },
			{ name: 'Bob' },
		]);
		const ids = new State([ann!.id, bob!.id]);
		const users = query(
			() =>
				new Query(() =>
					User.query()
						.whereIn('id', ids.value)
						.with({
							posts: posts => posts.where('published', true),
						})
						.orderBy('name'),
				),
		);
		const held = await users.settled();
		orm.crate.calls.length = 0;

		ids.value = [ann!.id, bob!.id];
		await users.settled();

		expect(users.collection).toBe(held);
		expect(orm.crate.calls).toEqual([]);

		await bob!.update({ name: 'Al' });
		expect(users.collection.pluck('name')).toEqual(['Al', 'Ann']);

		ids.value = [ann!.id];
		await users.settled();
		expect(users.collection.pluck('name')).toEqual(['Ann']);
	});

	test('relations to load, or a constraint on them, that differ make it load again', async () => {
		await orm.open();
		await User.create({ name: 'Ann' });
		const published = new State(true);
		const users = query(
			() =>
				new Query(() => {
					const shown = published.value;
					return User.query().with({
						posts: posts => posts.where('published', shown),
					});
				}),
		);
		const held = await users.settled();

		published.value = false;
		await users.settled();

		expect(users.collection).not.toBe(held);
	});

	test('a live count built again the same keeps counting without asking', async () => {
		await orm.open();
		await User.create({ name: 'Ann', active: true });
		const active = new State(true);
		const count = query(
			() => new Count(() => User.query().where('active', active.value)),
		);
		expect(await count.settled()).toBe(1);
		orm.crate.calls.length = 0;

		active.value = !active.value;
		active.value = true;
		await count.settled();
		expect(orm.crate.calls).toEqual([]);

		await User.create({ name: 'Bob', active: true });
		expect(count.current).toBe(2);
	});

	test('a failed load built again the same is asked for again', async () => {
		await orm.open();
		const tries = new State(0);
		const users = query(
			() =>
				new Query(() => {
					void tries.value;
					return User.query().whereRaw('no_such_column = ?', [1]);
				}),
		);
		await users.settled();
		orm.crate.calls.length = 0;

		tries.value++;
		await users.settled();

		expect(orm.crate.calls).toHaveLength(1);
		expect(users.error).toBeInstanceOf(Error);
		expect(errors).toHaveLength(2);
	});

	test('a query whose build throws is a failed load, and what else changed still runs', async () => {
		await orm.open();
		await User.create({ name: 'Ann' });
		const offset = new State(0);
		const page = query(() => ({
			users: new Query(() =>
				User.query().orderBy('id').limit(5).offset(offset.value),
			),
			label: new Loaded(async () => `from ${offset.value}`, ''),
		}));
		await page.users.settled();

		offset.value = -5;
		await page.users.settled();

		expect(page.users.error).toBeInstanceOf(QueryError);
		expect(errors).toEqual([page.users.error]);
		expect(page.users.rows.length).toBe(1);
		expect(await page.label.settled()).toBe('from -5');

		offset.value = 0;
		await page.users.settled();
		expect(page.users.error).toBeNull();
		expect(errors).toHaveLength(1);
	});

	test('a build that throws drops the load it overtook', async () => {
		await orm.open();
		await User.create({ name: 'Ann' });
		const offset = new State(0);
		const users = query(
			() =>
				new Query(() =>
					User.query().orderBy('id').limit(5).offset(offset.value),
				),
		);

		offset.value = -5;
		await users.settled();
		await new Promise(resolve => setTimeout(resolve, 20));

		expect(users.loaded).toBe(false);
		expect(users.error).toBeInstanceOf(QueryError);
	});

	test('a report that throws is left uncaught with the error, and the query loads again', async () => {
		await orm.open();
		await User.create({ name: 'Ann' });
		const { uncaught } = Unawaited;
		const left: unknown[] = [];
		Unawaited.uncaught = error => void left.push(error);
		const thrown = new Error('no toaster yet');
		Unawaited.report = () => {
			throw thrown;
		};
		const isBroken = new State(true);
		const users = query(
			() =>
				new Query(() =>
					isBroken.value
						? User.query().whereRaw('no_such_column = 1')
						: User.query(),
				),
		);
		try {
			await users.settled();
			expect(left).toEqual([users.error, thrown]);

			isBroken.value = false;
			await users.settled();
			expect(users.rows.length).toBe(1);
		} finally {
			Unawaited.uncaught = uncaught;
		}
	});
});

import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import type { Database } from '../../src/database/database';
import { Unawaited } from '../../src/errors';
import { Model } from '../../src/model/model';
import type { ModelClass } from '../../src/model/types';
import { LiveRegistry } from '../../src/query/live';
import type { Reading } from '../../src/query/reads';
import { Loaded } from '../../src/store/loaded.svelte';
import { TabScope } from '../../src/store/tab-scope';
import { Post, SCHEMA, User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { Census, Named, TabCensus } from '../harness/stores.svelte';
import { rejection } from '../../test-kit/rejection';
import { reported } from '../../test-kit/unawaited';
import { mounted, State } from '../../test-kit/watch.svelte';

/** A promise answered from outside, for a run that lands when the test says. */
function later<T>(): { promise: Promise<T>; answer(value: T): void } {
	let answer!: (value: T) => void;
	const promise = new Promise<T>(resolve => (answer = resolve));
	return { promise, answer };
}

describe('a loaded value', () => {
	const errors = reported();
	const made: { unmount(): void }[] = [];
	const loaded = <T>(make: () => Loaded<T>): Loaded<T> => {
		const mount = mounted(make);
		made.push(mount);
		return mount.made;
	};
	afterEach(() => made.splice(0).forEach(mount => mount.unmount()));

	test('starts from the initial value, is loading while it runs, then holds the answer', async () => {
		const run = later<number>();
		const value = loaded(() => new Loaded(() => run.promise, 0));

		expect(value.current).toBe(0);
		expect(value.loading).toBe(true);

		run.answer(7);
		expect(await value.settled()).toBe(7);
		expect(value.loading).toBe(false);
	});

	test('runs again when what it read before its first await changes, and not for what it read after', async () => {
		const before = new State(1);
		const after = new State(10);
		let runs = 0;
		const value = loaded(
			() =>
				new Loaded(async () => {
					runs++;
					const read = before.value;
					await Promise.resolve();
					return read + after.value;
				}, 0),
		);
		expect(await value.settled()).toBe(11);

		after.value = 20;
		flushSync();
		expect(runs).toBe(1);

		before.value = 2;
		expect(await value.settled()).toBe(22);
		expect(runs).toBe(2);
	});

	test('a run overtaken by a later one never lands, whichever answers first', async () => {
		const term = new State('a');
		const runs = new Map<string, ReturnType<typeof later<string>>>();
		const value = loaded(
			() =>
				new Loaded(() => {
					const run = later<string>();
					runs.set(term.value, run);
					return run.promise;
				}, ''),
		);
		term.value = 'b';
		flushSync();

		runs.get('b')!.answer('b');
		await value.settled();
		runs.get('a')!.answer('a');
		await Promise.resolve();

		expect(value.current).toBe('b');
		expect(value.loading).toBe(false);
	});

	test('a run that fails keeps the value it had and reports the error until one answers', async () => {
		const fail = new State(false);
		const value = loaded(
			() =>
				new Loaded(async () => {
					if (fail.value) throw new Error('no');
					return 1;
				}, 0),
		);
		await value.settled();

		fail.value = true;
		await value.settled();
		expect(value.current).toBe(1);
		expect(value.error).toBeInstanceOf(Error);
		expect(errors).toEqual([value.error]);

		fail.value = false;
		await value.settled();
		expect(value.error).toBeNull();
		expect(errors).toHaveLength(1);
	});

	test('a failed run is reported once, and awaiting it hands nothing on twice', async () => {
		const failure = new Error('no');
		const value = loaded(
			() =>
				new Loaded(async () => {
					throw failure;
				}, 0),
		);

		expect(await value.settled()).toBe(0);
		await value.settled();

		expect(value.error).toBe(failure);
		expect(errors).toEqual([failure]);
	});

	test('a failed run that a later one overtook reports nothing', async () => {
		const runs: ReturnType<typeof later<number>>[] = [];
		const fails: ((error: Error) => void)[] = [];
		const which = new State(0);
		const value = loaded(
			() =>
				new Loaded(() => {
					void which.value;
					const run = later<number>();
					runs.push(run);
					return new Promise<number>((resolve, reject) => {
						fails.push(reject);
						void run.promise.then(resolve);
					});
				}, 0),
		);
		which.value = 1;
		flushSync();
		expect(runs).toHaveLength(2);

		runs[1]!.answer(2);
		expect(await value.settled()).toBe(2);
		fails[0]!(new Error('late'));
		await Promise.resolve();

		expect(value.error).toBeNull();
		expect(errors).toEqual([]);
	});

	test('a run that fails after what made it is gone reports nothing', async () => {
		let fail!: (error: Error) => void;
		const mount = mounted(
			() =>
				new Loaded(
					() => new Promise<number>((_, reject) => (fail = reject)),
					0,
				),
		);

		mount.unmount();
		fail(new Error('late'));
		await Promise.resolve();
		await Promise.resolve();

		expect(errors).toEqual([]);
	});

	test('the report can be replaced, and put back', async () => {
		const seen: unknown[] = [];
		Unawaited.report = error => void seen.push(error);
		const value = loaded(
			() =>
				new Loaded(async () => {
					throw new Error('no');
				}, 0),
		);
		await value.settled();
		expect(seen).toEqual([value.error]);
		expect(errors).toEqual([]);

		Unawaited.report = Unawaited.uncaught;
		expect(Unawaited.report).toBe(Unawaited.uncaught);
	});

	test('once what made it is gone, a run still out never lands', async () => {
		const run = later<number>();
		const mount = mounted(() => new Loaded(() => run.promise, 0));

		mount.unmount();
		run.answer(5);
		await Promise.resolve();

		expect(mount.made.current).toBe(0);
	});

	test('made outside a store or a component, it is refused by Svelte', () => {
		expect(() => new Loaded(async () => 1, 0)).toThrow(/effect_orphan/);
	});
});

describe('a store’s loaded value', () => {
	const orm = OrmBed.use();

	test('reads the database and follows the store’s state', async () => {
		await orm.open();
		await User.createMany([
			{ name: 'Ann' },
			{ name: 'Bob' },
			{ name: 'Bob' },
		]);
		const named = Named.get();
		expect(await named.count.settled()).toBe(1);

		named.name = 'Bob';
		expect(await named.count.settled()).toBe(2);
	});
});

/** How many live values the database still puts right after its commits. */
function following(database: Database): number {
	let count = 0;
	for (const refs of LiveRegistry.of(database)['held'].values()) {
		for (const ref of refs) if (ref.deref()) count++;
	}
	return count;
}

describe('a loaded value that names models in reads', () => {
	const orm = OrmBed.use();
	const made: { unmount(): void }[] = [];
	afterEach(() => made.splice(0).forEach(mount => mount.unmount()));

	/** Counts users, and how many times it ran. */
	const census = (reads: () => readonly ModelClass<any>[] = () => [User]) => {
		const runs = { count: 0 };
		const mount = mounted(
			() =>
				new Loaded(
					async () => {
						runs.count++;
						return User.query().count();
					},
					0,
					{ reads },
				),
		);
		made.push(mount);
		return { value: mount.made, runs, unmount: mount.unmount };
	};

	test('runs again after an insert, an update that changes no count, and a delete', async () => {
		await orm.open();
		const { value, runs } = census();
		expect(await value.settled()).toBe(0);

		const user = await User.create({ name: 'Ann' });
		expect(await value.settled()).toBe(1);
		expect(runs.count).toBe(2);

		await user.update({ email: 'ann@example.com' });
		await value.settled();
		expect(runs.count).toBe(3);

		await user.delete();
		expect(await value.settled()).toBe(0);
		expect(runs.count).toBe(4);
	});

	test('runs again after a query’s update and delete', async () => {
		await orm.open();
		await User.createMany([{ name: 'Ann' }, { name: 'Bob' }]);
		const { value, runs } = census();
		expect(await value.settled()).toBe(2);

		await User.query().where('name', 'Ann').update({ age: 30 });
		await value.settled();
		expect(runs.count).toBe(2);

		await User.query().where('name', 'Bob').delete();
		expect(await value.settled()).toBe(1);
		expect(runs.count).toBe(3);
	});

	test('runs once for a commit that wrote many rows of several models it names', async () => {
		const db = await orm.open();
		const { value, runs } = census(() => [User, Post]);
		await value.settled();

		await User.createMany([{ name: 'Ann' }, { name: 'Bob' }]);
		expect(await value.settled()).toBe(2);
		expect(runs.count).toBe(2);

		await db.transaction(async tx => {
			const cy = await User.create({ name: 'Cy' }, tx);
			await cy.update({ age: 4 }, tx);
			await Post.create({ title: 'T', user_id: cy.id }, tx);
		});
		expect(await value.settled()).toBe(3);
		expect(runs.count).toBe(3);
	});

	test('does not run after a rolled-back transaction or a write to a model it does not name', async () => {
		const db = await orm.open();
		const { value, runs } = census();
		await value.settled();

		await rejection(
			db.transaction(async tx => {
				await User.create({ name: 'Ann' }, tx);
				throw new Error('undo');
			}),
		);
		await Post.create({ title: 'T' });
		await value.settled();

		expect(runs.count).toBe(1);
		expect(value.current).toBe(0);
	});

	test('a run a later write overtook never lands', async () => {
		await orm.open();
		const runs: ReturnType<typeof later<number>>[] = [];
		const mount = mounted(
			() =>
				new Loaded(
					() => {
						const run = later<number>();
						runs.push(run);
						return run.promise;
					},
					0,
					{ reads: () => [User] },
				),
		);
		made.push(mount);
		runs[0]!.answer(0);
		await mount.made.settled();

		await User.create({ name: 'Ann' });
		await User.create({ name: 'Bob' });
		expect(runs.length).toBe(3);

		runs[2]!.answer(2);
		await mount.made.settled();
		runs[1]!.answer(1);
		await Promise.resolve();

		expect(mount.made.current).toBe(2);
		expect(mount.made.loading).toBe(false);
	});

	test('follows the state it read too', async () => {
		await orm.open();
		await User.createMany([{ name: 'Ann' }, { name: 'Bob' }]);
		const name = new State('Ann');
		const mount = mounted(
			() =>
				new Loaded(
					async () => {
						const read = name.value;
						return User.query().where('name', read).count();
					},
					0,
					{ reads: () => [User] },
				),
		);
		made.push(mount);
		expect(await mount.made.settled()).toBe(1);

		await User.create({ name: 'Ann' });
		expect(await mount.made.settled()).toBe(2);

		name.value = 'Bob';
		expect(await mount.made.settled()).toBe(1);
	});

	test('follows the writes of the database it now reads, and no longer those of the one before', async () => {
		const before = await orm.open();
		const nudge = new State(0);
		const mount = mounted(
			() =>
				new Loaded(
					async () => {
						void nudge.value;
						return User.query().count();
					},
					0,
					{ reads: () => [User] },
				),
		);
		made.push(mount);
		await mount.made.settled();

		Model.connect(
			await orm.bed.databaseWith(SCHEMA, { path: 'other.sqlite' }),
		);
		nudge.value++;
		await mount.made.settled();
		await User.create({ name: 'Ann' });

		expect(await mount.made.settled()).toBe(1);
		expect(following(before)).toBe(0);
	});

	test('stops with the component that made it, leaving nothing behind', async () => {
		const db = await orm.open();
		const before = following(db);
		const { value, runs, unmount } = census();
		await value.settled();
		expect(following(db)).toBe(before + 1);

		unmount();
		await User.create({ name: 'Ann' });

		expect(runs.count).toBe(1);
		expect(following(db)).toBe(before);
	});

	test('a store’s stops when its tab ends, and a connection store’s when its database closes', async () => {
		const db = await orm.open();
		const before = following(db);
		const scope = new TabScope();
		const tab = TabCensus.get(scope);
		const connected = Census.get();
		await tab.users.settled();
		await connected.users.settled();

		await User.create({ name: 'Ann' });
		expect(await tab.users.settled()).toBe(1);
		expect(await connected.users.settled()).toBe(1);
		expect(following(db)).toBe(before + 2);

		scope.end();
		await User.create({ name: 'Bob' });
		expect(await connected.users.settled()).toBe(2);
		expect(tab.runs).toBe(2);
		expect(following(db)).toBe(before + 1);

		await db.close();
		expect(following(db)).toBe(before);
	});
});

describe('a loaded value that names the columns that decide it', () => {
	const orm = OrmBed.use();
	const made: { unmount(): void }[] = [];
	afterEach(() => made.splice(0).forEach(mount => mount.unmount()));

	/** Counts active users, and how many times it ran. */
	const active = (
		reads: () => readonly (ModelClass<any> | Reading<any>)[] = () => [
			User.reading('active'),
		],
	) => {
		const runs = { count: 0 };
		const mount = mounted(
			() =>
				new Loaded(
					async () => {
						runs.count++;
						return User.query().where('active', true).count();
					},
					0,
					{ reads },
				),
		);
		made.push(mount);
		return { value: mount.made, runs };
	};
	const counted = () =>
		orm.crate.statements.filter(sql => sql.includes('COUNT')).length;

	test('passes over an update of other columns, asking nothing, and runs for one of a named column', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', active: true });
		const { value, runs } = active();
		expect(await value.settled()).toBe(1);
		orm.crate.calls.length = 0;

		await ann.update({ name: 'Annie', age: 30 });
		await value.settled();
		expect(runs.count).toBe(1);
		expect(counted()).toBe(0);

		await ann.update({ active: false });
		expect(await value.settled()).toBe(0);
		expect(runs.count).toBe(2);
		expect(counted()).toBe(1);
	});

	test('runs for every create and delete, whatever their columns', async () => {
		await orm.open();
		const { value, runs } = active();
		await value.settled();

		const bob = await User.create({ name: 'Bob', active: false });
		await value.settled();
		expect(runs.count).toBe(2);

		await bob.delete();
		await value.settled();
		expect(runs.count).toBe(3);

		await User.createMany([
			{ name: 'Cy', active: false },
			{ name: 'Dee', active: true },
		]);
		expect(await value.settled()).toBe(1);
		expect(runs.count).toBe(4);
	});

	test('runs once for a commit that mixes a passed-over and a deciding write', async () => {
		const db = await orm.open();
		const [ann, bob] = await User.createMany([
			{ name: 'Ann', active: true },
			{ name: 'Bob', active: false },
		]);
		const { value, runs } = active();
		await value.settled();

		await db.transaction(async tx => {
			await ann!.update({ name: 'Annie' }, tx);
			await bob!.update({ active: true }, tx);
			await ann!.update({ age: 3 }, tx);
		});
		expect(await value.settled()).toBe(2);
		expect(runs.count).toBe(2);

		await db.transaction(async tx => {
			await ann!.update({ name: 'Ann' }, tx);
			await bob!.update({ email: 'bob@example.com' }, tx);
		});
		await value.settled();
		expect(runs.count).toBe(2);
	});

	test('passes over a query’s update of other columns and runs for one of a named column', async () => {
		await orm.open();
		await User.createMany([
			{ name: 'Ann', active: true },
			{ name: 'Bob', active: false },
		]);
		const { value, runs } = active();
		await value.settled();
		orm.crate.calls.length = 0;

		await User.query().where('name', 'Ann').update({ age: 30 });
		await value.settled();
		expect(runs.count).toBe(1);
		expect(counted()).toBe(0);

		await User.query().where('name', 'Bob').update({ active: true });
		expect(await value.settled()).toBe(2);
		expect(runs.count).toBe(2);

		await User.query().where('name', 'Bob').delete();
		expect(await value.settled()).toBe(1);
		expect(runs.count).toBe(3);
	});

	test('a model named alone beside one with columns still follows every column', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', active: false });
		const post = await Post.create({ title: 'T', user_id: ann.id });
		const { value, runs } = active(() => [User, Post.reading('user_id')]);
		await value.settled();

		await ann.update({ name: 'Annie' });
		await value.settled();
		expect(runs.count).toBe(2);

		await post.update({ title: 'U' });
		await value.settled();
		expect(runs.count).toBe(2);

		await post.update({ user_id: null });
		await value.settled();
		expect(runs.count).toBe(3);
	});

	test('a model named with no column follows only rows that come and go', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', active: false });
		const { value, runs } = active(() => [User.reading()]);
		await value.settled();

		await ann.update({ active: true });
		await value.settled();
		expect(runs.count).toBe(1);

		await ann.delete();
		await value.settled();
		expect(runs.count).toBe(2);
	});

	test('a column the model does not declare is refused', async () => {
		await orm.open();
		expect(() => User.reading('nmae' as never)).toThrow(
			"declares no column named 'nmae'",
		);
	});
});

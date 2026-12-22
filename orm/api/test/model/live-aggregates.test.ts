import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { Ages } from '../harness/stores.svelte';
import { Watch } from '../../test-kit/watch.svelte';

const SEED = [
	`INSERT INTO users (name, active, age, created_at, updated_at) VALUES
		('Ann', 1, 30, 1000, 1000), ('Bob', 1, 40, 2000, 2000), ('Cy', 0, 20, 3000, 3000)`,
];

describe('live aggregates follow the rows they read', () => {
	const orm = OrmBed.use();
	const stops: (() => void)[] = [];
	afterEach(() => stops.splice(0).forEach(stop => stop()));
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const aggregates = () =>
		orm.crate.statements.filter(sql =>
			/^SELECT (COUNT|SUM|AVG|MIN|MAX)\(/.test(sql),
		);

	test('sum, avg, min and max move with a created, changed or deleted row', async () => {
		await open();
		const active = User.query().where('active', true);
		const sum = await active.liveSum('age');
		const avg = await active.liveAvg('age');
		const min = await active.liveMin('age');
		const max = await active.liveMax('age');
		const shown = new Watch(() => [
			sum.current,
			avg.current,
			min.current,
			max.current,
		]);
		stops.push(shown.stop);

		const dee = await User.create({ name: 'Dee', active: true, age: 50 });
		await (await User.find(1))!.update({ age: 10 });
		await dee.delete();

		expect(shown.seen).toEqual([
			[70, 35, 30, 40],
			[120, 40, 30, 50],
			[100, 100 / 3, 10, 50],
			[50, 25, 10, 40],
		]);
	});

	test('a row the query does not match asks for nothing', async () => {
		await open();
		const active = User.query().where('active', true);
		const sum = await active.liveSum('age');
		const count = await active.liveCount();
		orm.crate.calls.length = 0;

		const cy = await User.create({ name: 'Eve', active: false, age: 99 });
		await cy.delete();
		await (await User.find(3))!.update({ name: 'Cyd' });

		expect(sum.current).toBe(70);
		expect(count.current).toBe(2);
		expect(aggregates()).toHaveLength(0);
	});

	test('a count takes a matching row created or deleted without asking', async () => {
		await open();
		const count = await User.query().where('active', true).liveCount();
		orm.crate.calls.length = 0;

		const dee = await User.create({ name: 'Dee', active: true });
		expect(count.current).toBe(3);
		await dee.delete();

		expect(count.current).toBe(2);
		expect(aggregates()).toHaveLength(0);
	});

	test('a min or max of dates is shown once per value, not once per read', async () => {
		await open();
		const earliest = await User.query().liveMin('created_at');
		const shown = new Watch(() => earliest.current);
		stops.push(shown.stop);

		await User.create({ name: 'Dee', active: true, age: 1 });

		expect(shown.seen.map(date => date?.getTime())).toEqual([1_000_000]);
	});

	test('as store fields they load, follow commits, and read again when state they read changes', async () => {
		await open();
		const ages = Ages.get();
		expect(ages.total.current).toBe(0);
		expect(ages.mean.current).toBeNull();

		expect(await ages.total.settled()).toBe(90);
		expect(await ages.mean.settled()).toBe(30);
		expect(await ages.youngest.settled()).toBe(20);
		expect(await ages.oldest.settled()).toBe(40);
		expect((await ages.firstJoined.settled())?.getTime()).toBe(1_000_000);

		await User.create({ name: 'Dee', active: false, age: 60 });
		expect(ages.total.current).toBe(150);
		expect(ages.oldest.current).toBe(60);

		ages.onlyActive = true;
		expect(await ages.total.settled()).toBe(70);
		expect(await ages.youngest.settled()).toBe(30);
	});
});

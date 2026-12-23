import { describe, expect, test } from 'bun:test';

import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { Count } from '../../src/store/count.svelte';
import { Loaded } from '../../src/store/loaded.svelte';
import { Query } from '../../src/store/query.svelte';
import { SCHEMA } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { rejection } from '../../test-kit/rejection';
import { mounted, Watch } from '../../test-kit/watch.svelte';

class Item extends Model<typeof Item.schema> {
	static readonly schema = this.define({
		table: 'items',
		columns: {
			id: Column.integer().primary().generated(),
			size: Column.integer(),
			used: Column.integer().nullable(),
			freed: Column.integer().generated(),
			code: Column.text().generated(),
		},
	});
}

class Freed extends Model<typeof Freed.schema> {
	static readonly schema = this.define({
		table: 'freed_items',
		columns: {
			code: Column.text().primary(),
			freed: Column.integer(),
		},
		reads: () => [Item],
	});
}

/** A view whose rows only `size` of an item decides. */
class Sized extends Model<typeof Sized.schema> {
	static readonly schema = this.define({
		table: 'item_sizes',
		columns: {
			id: Column.integer().primary(),
			size: Column.integer(),
		},
		reads: () => [Item.reading('size')],
	});
}

/** A view over `Sized`, which stands for what that view reads. */
class Big extends Model<typeof Big.schema> {
	static readonly schema = this.define({
		table: 'big_items',
		columns: {
			id: Column.integer().primary(),
			size: Column.integer(),
		},
		reads: () => [Sized],
	});
}

/** The same view, declared without `reads`: taken for a table. */
class Unfollowed extends Model<typeof Unfollowed.schema> {
	static readonly schema = this.define({
		table: 'freed_items',
		columns: {
			code: Column.text().primary(),
			freed: Column.integer(),
		},
	});
}

const EXTRA = [
	`CREATE TABLE items (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		size INTEGER NOT NULL,
		used INTEGER,
		freed INTEGER GENERATED ALWAYS AS (MAX(0, size - COALESCE(used, 0))) VIRTUAL,
		code TEXT GENERATED ALWAYS AS ('i' || id) VIRTUAL
	)`,
	'CREATE VIEW freed_items AS SELECT code, freed FROM items WHERE freed > 0',
	'CREATE VIEW item_sizes AS SELECT id, size FROM items',
	'CREATE VIEW big_items AS SELECT id, size FROM item_sizes WHERE size > 5',
];

describe('generated columns and models over views', () => {
	const orm = OrmBed.use();
	const open = async () => {
		const db = await orm.bed.databaseWith([...SCHEMA, ...EXTRA]);
		Model.connect(db);
		return db;
	};

	test('a generated column is read back on insert and recomputed on update', async () => {
		await open();
		const item = await Item.create({ size: 10, used: 4 });
		expect([item.code, item.freed]).toEqual([`i${item.id}`, 6]);
		const freed = new Watch(() => item.freed);

		await item.update({ used: 9 });

		expect(item.freed).toBe(1);
		expect(freed.seen).toEqual([6, 1]);
	});

	test('a generated column follows the last write of a transaction that wrote the row through both its instances', async () => {
		const db = await open();
		const item = await Item.create({ size: 10 });

		await db.transaction(async tx => {
			await Item.query().update({ size: 3 }, tx);
			await item.update({ size: 12, used: 2 }, tx);
		});

		expect([item.size, item.used, item.freed]).toEqual([12, 2, 10]);
	});

	test('a generated column cannot be assigned, filled or set by a query update', async () => {
		await open();
		const item = await Item.create({ size: 10 });

		expect(() => {
			(item.draft() as unknown as Record<string, unknown>).freed = 3;
		}).toThrow('is generated');
		item.fill({ freed: 3 } as never);
		expect(item.isDirty).toBe(false);
		expect(
			(await rejection(Item.query().update({ freed: 3 } as never)))
				.message,
		).toContain('is generated');
	});

	test('a live query and a live sum follow a generated column', async () => {
		await open();
		const small = await Item.create({ size: 2 });
		await Item.create({ size: 10 });
		const big = await Item.query().where('freed', '>', 5).get();
		const total = await Item.query().liveSum('freed');
		expect(big.length).toBe(1);

		await small.update({ size: 20 });

		expect(big.length).toBe(2);
		expect(total.current).toBe(30);
	});

	test('a model over a view follows the tables it reads', async () => {
		await open();
		const freed = await Freed.query().orderBy('code').get();
		const shown = new Watch(() => freed.pluck('freed'));

		const item = await Item.create({ size: 10, used: 4 });
		await item.update({ used: 10 });
		await item.update({ used: 1 });
		await item.delete();

		expect(shown.seen).toEqual([[], [6], [], [9], []]);
	});

	test('a model over a view refuses every write', async () => {
		await open();
		await Item.create({ size: 10 });
		const [row] = await Freed.query().toArray();

		for (const write of [
			() => Freed.create({ code: 'x', freed: 1 }),
			() => row!.update({ freed: 2 }),
			() => row!.delete(),
			() => Freed.query().update({ freed: 2 }),
		]) {
			expect((await rejection(write())).message).toContain(
				'is read from a view',
			);
		}
	});

	test('a live count and sum over a view, and a store’s query and count, follow the tables it reads', async () => {
		await open();
		const count = await Freed.query().liveCount();
		const sum = await Freed.query().liveSum('freed');
		const rows = mounted(
			() => new Query(() => Freed.query().orderBy('code')),
		);
		const counted = mounted(
			() => new Count(() => Freed.query().where('freed', '>', 5)),
		);
		await rows.made.settled();
		await counted.made.settled();

		const item = await Item.create({ size: 10, used: 4 });
		await Item.create({ size: 3 });
		await item.update({ used: 9 });

		expect([count.current, sum.current]).toEqual([2, 4]);
		expect(rows.made.collection.pluck('code')).toEqual(['i1', 'i2']);
		expect(counted.made.current).toBe(0);

		await item.delete();

		expect([count.current, sum.current]).toEqual([1, 3]);
		expect(rows.made.collection.pluck('code')).toEqual(['i2']);
		rows.unmount();
		counted.unmount();
	});

	test('a loaded value that names a view model in reads runs again after writes to the tables the view reads', async () => {
		await open();
		let runs = 0;
		const sizes = mounted(
			() =>
				new Loaded(
					async () => {
						runs++;
						return (
							await Freed.query()
								.selectRaw('SUM(freed) AS total')
								.rows<{ total: number | null }>()
						)[0]!.total;
					},
					null,
					{ reads: () => [Freed] },
				),
		);
		await sizes.made.settled();

		const item = await Item.create({ size: 10, used: 4 });
		expect(await sizes.made.settled()).toBe(6);
		await item.update({ used: 9 });
		expect(await sizes.made.settled()).toBe(1);
		expect(runs).toBe(3);
		sizes.unmount();
	});

	test('a model over a view that names no reads is taken for a table and follows no write', async () => {
		await open();
		const freed = await Unfollowed.query().get();

		await Item.create({ size: 10 });

		expect(freed.length).toBe(0);
		expect(await Unfollowed.query().count()).toBe(1);
	});

	describe('a view whose reads names the columns that decide', () => {
		/** Statements that read one of the views. */
		const viewReads = () =>
			orm.crate.statements.filter(sql =>
				/FROM `(item_sizes|big_items)`/.test(sql),
			).length;

		test('a live query, count and sum pass over an update of other columns, asking nothing', async () => {
			await open();
			const item = await Item.create({ size: 10, used: 1 });
			const rows = await Sized.query().orderBy('id').get();
			const count = await Sized.query().liveCount();
			const sum = await Sized.query().liveSum('size');
			const big = await Big.query().get();
			orm.crate.calls.length = 0;

			await item.update({ used: 4 });
			await Item.query().update({ used: 5 });
			expect(viewReads()).toBe(0);

			await item.update({ size: 3 });
			expect(viewReads()).toBe(4);
			expect(rows.pluck('size')).toEqual([3]);
			expect([count.current, sum.current, big.length]).toEqual([1, 3, 0]);
		});

		test('create and delete always ask, and a commit that mixes a passed-over and a deciding write asks once', async () => {
			const db = await open();
			const rows = await Sized.query().orderBy('id').get();
			orm.crate.calls.length = 0;

			const item = await Item.create({ size: 10 });
			expect(viewReads()).toBe(1);
			expect(rows.pluck('size')).toEqual([10]);

			await db.transaction(async tx => {
				await item.update({ used: 2 }, tx);
				await item.update({ size: 12 }, tx);
				await Item.create({ size: 1 }, tx);
			});
			expect(viewReads()).toBe(2);
			expect(rows.pluck('size')).toEqual([12, 1]);

			await item.delete();
			expect(viewReads()).toBe(3);
			expect(rows.pluck('size')).toEqual([1]);
		});

		test('a query’s update of a named column asks again', async () => {
			await open();
			await Item.create({ size: 10 });
			const count = await Big.query().liveCount();
			expect(count.current).toBe(1);

			await Item.query().update({ size: 2 });
			expect(count.current).toBe(0);
		});

		test('a loaded value and a store’s query follow it with the view’s own columns', async () => {
			await open();
			const item = await Item.create({ size: 10 });
			let runs = 0;
			const total = mounted(
				() =>
					new Loaded(
						async () => {
							runs++;
							return Big.query().count();
						},
						0,
						{ reads: () => [Big] },
					),
			);
			const rows = mounted(() => new Query(() => Sized.query()));
			await total.made.settled();
			await rows.made.settled();
			orm.crate.calls.length = 0;

			await item.update({ used: 3 });
			await total.made.settled();
			await rows.made.settled();
			expect(runs).toBe(1);
			expect(viewReads()).toBe(0);

			await item.update({ size: 4 });
			expect(await total.made.settled()).toBe(0);
			expect(runs).toBe(2);
			expect((await rows.made.settled()).pluck('size')).toEqual([4]);
			total.unmount();
			rows.unmount();
		});

		test('a model over a view cannot be named with columns', async () => {
			await open();
			expect(() => Sized.reading('size')).toThrow('is read from a view');
		});
	});
});

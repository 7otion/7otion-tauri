import { describe, expect, test } from 'bun:test';

import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { SCHEMA } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';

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

const EXTRA = [
	`CREATE TABLE items (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		size INTEGER NOT NULL,
		used INTEGER,
		freed INTEGER GENERATED ALWAYS AS (MAX(0, size - COALESCE(used, 0))) VIRTUAL,
		code TEXT GENERATED ALWAYS AS ('i' || id) VIRTUAL
	)`,
	'CREATE VIEW freed_items AS SELECT code, freed FROM items WHERE freed > 0',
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
});

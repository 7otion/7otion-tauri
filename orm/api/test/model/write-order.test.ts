import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import { rejection } from '../../test-kit/rejection';
import { Held } from '../harness/held';
import { User } from '../harness/models';
import { OrmBed } from '../harness/orm';

describe('writes of one model that nobody awaited in between', () => {
	const orm = OrmBed.use();
	let held: Held | null = null;
	afterEach(() => {
		held?.restore();
		held = null;
	});

	/** Keeps the first UPDATE from the crate, as a command overtaken on its way there is. */
	function holdFirstUpdate(): Held {
		let updates = 0;
		held = new Held(
			orm.crate,
			sql => sql.startsWith('UPDATE') && updates++ === 0,
		);
		return held;
	}

	const stored = async (db: Database) =>
		(await db.run(new Statement('SELECT name FROM users'))).rows.map(
			row => row.name,
		);

	test('two updates of one column: the later one stays', async () => {
		const db = await orm.open();
		const user = await User.create({ name: 'start' });
		const first = holdFirstUpdate();

		const writing = [
			user.update({ name: 'a' }),
			user.update({ name: 'b' }),
		];
		await first.reached(1);
		await Bun.sleep(20);
		first.release();
		await Promise.all(writing);

		expect(await stored(db)).toEqual(['b']);
		expect(user.name).toBe('b');
	});

	test('a save, then an update that puts the column back', async () => {
		const db = await orm.open();
		const user = await User.create({ name: 'start' });
		const first = holdFirstUpdate();

		user.draft().name = 'a';
		const writing = [user.save(), user.update({ name: 'start' })];
		await first.reached(1);
		await Bun.sleep(20);
		first.release();
		await Promise.all(writing);

		expect(await stored(db)).toEqual(['start']);
		expect([user.name, user.isDirty]).toEqual(['start', false]);
	});

	test('a save, then a delete: both are done', async () => {
		const db = await orm.open();
		const user = await User.create({ name: 'start' });
		const first = holdFirstUpdate();

		user.draft().name = 'a';
		const saving = user.save();
		const deleting = user.delete();
		await first.reached(1);
		await Bun.sleep(20);
		first.release();
		await saving;

		expect(await deleting).toBe(true);
		expect(await stored(db)).toEqual([]);
	});

	test('a key change, then a delete: the row is gone under its new key', async () => {
		const db = await orm.open();
		const user = await User.create({ name: 'start' });
		const first = holdFirstUpdate();

		const moving = user.update({ id: 9 });
		const deleting = user.delete();
		await first.reached(1);
		await Bun.sleep(20);
		first.release();
		await moving;

		expect(await deleting).toBe(true);
		expect(await stored(db)).toEqual([]);
	});

	test('a write that fails lets the one behind it go on', async () => {
		const db = await orm.open();
		await User.create({ name: 'other', email: 'taken' });
		const user = await User.create({ name: 'start' });

		const failing = rejection(user.update({ email: 'taken' }));
		await user.update({ name: 'b' });

		expect((await failing).code).toBe('unique');
		expect(await stored(db)).toEqual(['other', 'b']);
	});

	test('a write in a transaction does not wait for one outside, which waits for the transaction', async () => {
		const db = await orm.open();
		const user = await User.create({ name: 'start' });

		let outside!: Promise<unknown>;
		await db.transaction(async tx => {
			outside = user.update({ name: 'outside' });
			await user.update({ name: 'inside' }, tx);
		});
		await outside;

		expect(await stored(db)).toEqual(['outside']);
	});

	test('a delete that waited for a transaction giving its row another key deletes that row', async () => {
		const db = await orm.open();
		const user = await User.create({ name: 'start' });

		let deleting!: Promise<boolean>;
		await db.transaction(async tx => {
			deleting = user.delete();
			await Bun.sleep(5);
			await user.update({ id: 9 }, tx);
		});

		expect(await deleting).toBe(true);
		expect(user.exists).toBe(false);
		expect(await stored(db)).toEqual([]);
	});

	test('a handler that writes its own model without the handle fails, rather than hangs', async () => {
		await orm.open({ writerWaitMs: 100 });
		const user = await User.create({ name: 'start' });
		User.registerEvent('update:after', async written => {
			await written[0]![0].update({ age: 1 });
		});

		const error = await rejection(user.update({ name: 'a' }));

		expect(error.code).toBe('busy');
		expect(error.message).toContain('missing the tx handle');
	});
});

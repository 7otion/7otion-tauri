import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { AfterCommitError } from '../../src/errors';
import { rejection } from '../../test-kit/rejection';
import { Held } from '../harness/held';
import { Note, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

describe('a live value that could not follow one commit', () => {
	const orm = OrmBed.use();
	let held: Held | null = null;
	afterEach(() => {
		held?.release();
		held?.restore();
		held = null;
	});

	/** Commits `write`, and fails the first read made after it. */
	const missing = (
		db: Database,
		write: (
			tx: Parameters<Parameters<Database['transaction']>[0]>[0],
		) => Promise<unknown>,
	) =>
		rejection(
			db.transaction(async tx => {
				await write(tx);
				orm.crate.failNext('run', {
					code: 'unknown',
					message: 'disk I/O error',
					transactionEnded: false,
				});
			}),
		);

	test('a list whose reading failed is read again after the next commit', async () => {
		const db = await orm.open();
		await User.createMany([{ name: 'Ann' }, { name: 'Bob' }]);
		const users = await User.query()
			.where('name', 'LIKE', '%')
			.orderBy('id')
			.get();

		const failure = await missing(db, tx =>
			User.create({ name: 'Cy' }, tx),
		);
		expect(failure).toBeInstanceOf(AfterCommitError);
		await User.query().where('name', 'Ann').delete();

		expect(users.pluck('name')).toEqual(['Bob', 'Cy']);
	});

	test('a count whose reading failed is counted again after the next commit', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann', active: true });
		await User.create({ name: 'Bob', active: true });
		const active = await User.query().where('active', true).liveCount();

		await missing(db, tx => ann.update({ active: false }, tx));
		await User.create({ name: 'Cy', active: true });

		expect(active.current).toBe(2);
	});

	test('a row that joins is in the list though a later transaction, rolled back since, had deleted it', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann', active: false });
		const active = await User.query().where('active', true).get();
		held = new Held(orm.crate, sql => sql.includes('FROM `notes`'));
		const busy = Note.query().liveCount();
		await held.reached(1);
		const landed = held.answered(sql => sql.startsWith('UPDATE'));

		const updating = ann.update({ active: true });
		await landed;
		await rejection(
			db.transaction(async tx => {
				await ann.delete(tx);
				held!.release();
				await updating;
				throw new Error('undo');
			}),
		);
		await busy;

		expect(active.pluck('id')).toEqual([ann.id]);
	});
});

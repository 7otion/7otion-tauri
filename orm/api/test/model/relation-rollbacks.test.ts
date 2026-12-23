import { describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { rejection } from '../../test-kit/rejection';
import { Held } from '../harness/held';
import { Post } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { until } from '../harness/until';

const SEED = [
	"INSERT INTO users (name) VALUES ('Ann'), ('Bob'), ('Cy')",
	`INSERT INTO posts (user_id, title) VALUES
		(1, 'A1'), (1, 'A2'), (2, 'B1'), (4, 'waiting for the fourth')`,
	"INSERT INTO profiles (user_id, bio) VALUES (1, 'ann bio')",
];

describe('a relation loading while a transaction that rolls back reads it', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const authored = async (id: number): Promise<Post> =>
		(await Post.query().with('author').where('id', id).first())!;

	test('its answer, dropped for the transaction’s, is asked for again', async () => {
		const db = await open();
		const post = await authored(1);
		const held = new Held(orm.crate, sql =>
			sql.startsWith('SELECT * FROM `users`'),
		);

		const saving = post.update({ user_id: 2 });
		await held.reached(1);
		await rejection(
			db.transaction(async tx => {
				const reading = post.refresh(['author'], tx);
				await held.reached(2);
				held.release();
				await reading;
				throw new Error('undo');
			}),
		);
		await saving;
		held.restore();
		await until(() => post.author!.name === 'Bob');

		expect(post.author!.name).toBe('Bob');
	});

	test('its answer, given after the rollback, is held', async () => {
		const db = await open();
		const post = await authored(1);
		let isFirst = true;
		const held = new Held(orm.crate, sql => {
			if (!isFirst || !sql.startsWith('SELECT * FROM `users`'))
				return false;
			isFirst = false;
			return true;
		});

		const saving = post.update({ user_id: 2 });
		await held.reached(1);
		await rejection(
			db.transaction(async tx => {
				await post.refresh(['author'], tx);
				throw new Error('undo');
			}),
		);
		held.release();
		await saving;
		held.restore();

		expect(post.author!.name).toBe('Bob');
	});
});

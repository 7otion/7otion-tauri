import { describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { rejection } from '../../test-kit/rejection';
import { Note, Post, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

const SEED = [
	"INSERT INTO users (name) VALUES ('Ann'), ('Bob')",
	"INSERT INTO posts (user_id, title) VALUES (1, 'A1'), (1, 'A2')",
	`INSERT INTO notes (target_kind, target_id, body) VALUES
		('user', 1, 'on ann'), ('post', 1, 'on a1'), ('user', 3, 'on nobody yet')`,
];

describe('a loaded morphTo follows the database', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<Database> => {
		const db = await orm.open();
		await orm.seed(db, SEED);
		return db;
	};
	const notes = async (): Promise<Note[]> =>
		Note.query().with('target').orderBy('id').toArray();

	test('a target created after the load is held', async () => {
		await open();
		const [, , waiting] = await notes();
		expect(waiting!.target === null).toBe(true);

		await Post.create({ title: 'A3', user_id: 1 });
		expect(waiting!.target === null).toBe(true);
		const cy = await User.create({ name: 'Cy' });

		expect(cy.id).toBe(3);
		expect(waiting!.target === cy).toBe(true);
	});

	test('a target given another key is let go, and one given its key taken', async () => {
		await open();
		const [onAnn] = await notes();
		const ann = (await User.find(1))!;
		const bob = (await User.find(2))!;

		await ann.update({ id: 7 });
		expect(onAnn!.target === null).toBe(true);

		await bob.update({ id: 1 });
		expect(onAnn!.target === bob).toBe(true);
	});

	test('a note pointed at another type follows that type from then on', async () => {
		await open();
		const [onAnn] = await notes();

		await onAnn!.update({ target_kind: 'post', target_id: 9 });
		expect(onAnn!.target === null).toBe(true);
		await User.create({ id: 9, name: 'Not it' });
		expect(onAnn!.target === null).toBe(true);
		const post = await Post.create({ id: 9, title: 'It', user_id: 1 });

		expect(onAnn!.target === post).toBe(true);
	});

	test('one loaded in a transaction follows once that commits', async () => {
		const db = await open();
		const waiting = (await Note.find(3))!;

		await db.transaction(async tx => {
			await waiting.load('target', tx);
		});
		const cy = await User.create({ name: 'Cy' });

		expect(waiting.target === cy).toBe(true);
	});

	test('one put back by a rollback still follows', async () => {
		const db = await open();
		const waiting = (await Note.find(3))!;
		await waiting.load('target');

		await rejection(
			db.transaction(async tx => {
				await waiting.update({ target_id: 1 }, tx);
				throw new Error('undo');
			}),
		);
		const cy = await User.create({ name: 'Cy' });

		expect(waiting.target === cy).toBe(true);
	});

	test('a target created for one note asks for nothing', async () => {
		await open();
		const held = await notes();
		orm.crate.calls.length = 0;

		await User.create({ name: 'Cy' });

		expect(held[2]!.target === null).toBe(false);
		expect(orm.crate.statements).toHaveLength(1);
	});
});

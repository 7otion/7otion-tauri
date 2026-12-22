import { describe, expect, test } from 'bun:test';

import type { Shared } from '../../src/events/events';
import { Model } from '../../src/model/model';
import { User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { rejection } from '../../test-kit/rejection';

type Names = Shared<{ names: string[] }>;

describe('what the handlers of one write share', () => {
	const orm = OrmBed.use();

	test('a value put in delete:before is read in delete:after and delete:committed', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const seen: (string[] | undefined)[] = [];
		User.registerEvent('delete:before', (written, _tx, shared: Names) => {
			shared.names = written.map(([user]) => user.name);
		});
		User.registerEvent('delete:after', (_written, _tx, shared: Names) => {
			seen.push(shared.names);
		});
		User.registerEvent('delete:committed', (_written, shared: Names) => {
			seen.push(shared.names);
		});

		await ann.delete();

		expect(seen).toEqual([['Ann'], ['Ann']]);
	});

	test('every handler of the write gets the same one, those on Model and on save included', async () => {
		await orm.open();
		const handed: object[] = [];
		const keep = (_written: unknown, ...rest: unknown[]) => {
			handed.push(rest.at(-1) as object);
		};
		Model.registerEvent('save:before', keep);
		User.registerEvent('save:before', keep);
		User.registerEvent('create:before', keep);
		User.registerEvent('create:after', keep);
		User.registerEvent('save:committed', keep);

		await User.create({ name: 'Ann' });

		expect(handed).toHaveLength(5);
		expect(new Set(handed).size).toBe(1);
		expect(handed[0]).toEqual({});
	});

	test('two writes running at once each see only their own', async () => {
		await orm.open();
		const [ann, bob] = await User.createMany([
			{ name: 'Ann' },
			{ name: 'Bob' },
		]);
		const seen: string[][] = [];
		User.registerEvent(
			'delete:before',
			async (written, _tx, shared: Names) => {
				shared.names = written.map(([user]) => user.name);
				await Promise.resolve();
			},
		);
		User.registerEvent('delete:committed', (_written, shared: Names) => {
			seen.push(shared.names!);
		});

		await Promise.all([ann!.delete(), bob!.delete()]);

		expect(seen.sort()).toEqual([['Ann'], ['Bob']]);
	});

	test('a write a handler makes has its own, and leaves the outer one as it was', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const inner: object[] = [];
		const outer: object[] = [];
		User.registerEvent(
			'delete:before',
			async (written, tx, shared: Names) => {
				shared.names = written.map(([user]) => user.name);
				outer.push(shared);
				await User.create({ name: 'Heir' }, tx);
			},
		);
		User.registerEvent('create:before', (_written, _tx, shared: Names) => {
			inner.push({ ...shared });
			shared.names = ['Heir'];
		});
		User.registerEvent('delete:committed', (_written, shared: Names) => {
			outer.push(shared);
		});

		await ann.delete();

		expect(inner).toEqual([{}]);
		expect(outer[1]).toBe(outer[0]!);
		expect(outer[1]).toEqual({ names: ['Ann'] });
	});

	test('a rolled-back transaction runs no committed handler, and the next write starts empty', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const before: object[] = [];
		const committed: string[][] = [];
		User.registerEvent('delete:before', (written, _tx, shared: Names) => {
			before.push({ ...shared });
			shared.names = written.map(([user]) => user.name);
		});
		User.registerEvent('delete:committed', (_written, shared: Names) => {
			committed.push(shared.names!);
		});

		await rejection(
			db.transaction(async tx => {
				await ann.delete(tx);
				throw new Error('changed my mind');
			}),
		);
		await ann.delete();

		expect(before).toEqual([{}, {}]);
		expect(committed).toEqual([['Ann']]);
	});
});

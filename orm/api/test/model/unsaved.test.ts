import { describe, expect, test } from 'bun:test';

import { Model } from '../../src/model/model';
import { rejection } from '../../test-kit/rejection';
import { Post, PostTag, SCHEMA, User } from '../harness/models';
import { OrmBed } from '../harness/orm';

describe('models a failed call made, which nobody holds', () => {
	const orm = OrmBed.use();

	test('create() leaves none unsaved', async () => {
		await orm.open();
		await User.create({ name: 'Ann', email: 'a' });

		await rejection(User.create({ name: 'Bob', email: 'a' }));

		expect(Model.unsaved().length).toBe(0);
	});

	test('createMany() leaves none unsaved', async () => {
		await orm.open();

		await rejection(
			User.createMany([
				{ name: 'Ann', email: 'a' },
				{ name: 'Bob', email: 'a' },
			]),
		);

		expect(Model.unsaved().length).toBe(0);
	});

	test('firstOrCreate() leaves none unsaved', async () => {
		await orm.open();
		await User.create({ name: 'Ann', email: 'a' });

		await rejection(User.firstOrCreate({ name: 'Bob' }, { email: 'a' }));

		expect(Model.unsaved().length).toBe(0);
	});

	test('sync() leaves none unsaved', async () => {
		await orm.open();
		const post = await Post.create({ title: 'x' });
		PostTag.registerEvent('create:before', () => {
			throw new Error('refused');
		});

		await rejection(post.sync('tags', [{ tag: 'a', sort: 1 }]));

		expect(Model.unsaved().length).toBe(0);
	});

	test('nor does the transaction they failed in, once it rolls back', async () => {
		const db = await orm.open();
		await User.create({ name: 'Ann', email: 'a' });

		await rejection(
			db.transaction(tx => User.create({ name: 'Bob', email: 'a' }, tx)),
		);

		expect(Model.unsaved().length).toBe(0);
	});

	test('nor does a model of a database left and come back to, which can be saved no more', async () => {
		const first = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		ann.draft().name = 'Annie';
		const other = await orm.bed.databaseWith(SCHEMA, {
			path: 'other.sqlite',
		});

		Model.connect(other);
		Model.connect(first);
		expect(Model.unsaved()).toEqual([]);
		ann.discard();
		expect(Model.unsaved()).toEqual([]);
	});

	test('a model that was handed out and whose transaction rolled back is unsaved', async () => {
		const db = await orm.open();
		let user!: User;

		await rejection(
			db.transaction(async tx => {
				user = await User.create({ name: 'Ann' }, tx);
				throw new Error('undo');
			}),
		);

		expect(Model.unsaved()).toEqual([user]);
	});
});

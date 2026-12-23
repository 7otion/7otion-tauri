import { afterEach, describe, expect, test } from 'bun:test';

import { Held } from '../harness/held';
import { Post, User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';

describe('what a commit tells Svelte', () => {
	const orm = OrmBed.use();
	let held: Held | null = null;
	afterEach(() => {
		held?.release();
		held?.restore();
		held = null;
	});

	test('a write without a transaction tells what reads its row once it is done', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann' });
		const exists = new Watch(() => user.exists);
		const age = new Watch(() => user.age);

		await user.update({ age: 3 });
		expect([exists.reruns, age.reruns]).toEqual([0, 1]);

		await user.delete();
		expect([exists.reruns, age.reruns]).toEqual([1, 2]);
		expect(exists.last).toBe(false);
	});

	test('a transaction shows everything it did at once, after its commit and before its :committed handlers', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const post = await Post.create({ title: 'Hello' });
		const order: string[] = [];
		User.registerEvent(
			'update:committed',
			() => void order.push('handler'),
		);
		new Watch(() => order.push(`shown ${ann.name} ${post.title}`));
		order.length = 0;

		await db.transaction(async tx => {
			await ann.update({ name: 'Annie' }, tx);
			await post.update({ title: 'Hi' }, tx);
			expect(order).toEqual([]);
		});

		expect(order).toEqual(['shown Annie Hi', 'handler']);
	});

	test('a row and the list it moves in are shown together', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann' });
		await User.create({ name: 'Bob' });
		const users = await User.query().orderBy('name').get();
		const shown = new Watch(
			() => `${ann.name}: ${users.pluck('name').join()}`,
		);

		await ann.update({ name: 'Cy' });

		expect(shown.seen).toEqual(['Ann: Ann,Bob', 'Cy: Bob,Cy']);
	});

	test('a rollback tells the values it puts back, and a commit tells once whatever savepoints rolled back inside it', async () => {
		const db = await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const name = new Watch(() => ann.name);

		await rejection(
			db.transaction(async tx => {
				await ann.update({ name: 'Gone' }, tx);
				throw new Error('undo');
			}),
		);
		await db.transaction(async tx => {
			await ann.update({ name: 'Kept' }, tx);
			await rejection(
				tx.savepoint(async () => {
					await ann.update({ name: 'Undone' }, tx);
					throw new Error('undo');
				}),
			);
		});

		// The shared instance showed each write at once; a rollback puts the value back and says so.
		expect(name.seen).toEqual(['Ann', 'Ann', 'Kept', 'Kept']);
	});

	test('a row written through a transaction’s own instance tells what reads its shared instance', async () => {
		const db = await orm.open();
		const shared = await User.create({ name: 'Ann' });
		const age = new Watch(() => shared.age);

		await db.transaction(async tx => {
			const inside = (await User.find(shared.id, tx))!;
			await inside.update({ age: 5 }, tx);
			expect(shared.age).toBeNull();
		});

		expect(age.seen).toEqual([null, 5]);
	});

	test('a commit is shown once it is put right, whatever other commits wait', async () => {
		await orm.open();
		const users = await User.query().where('name', 'LIKE', '%n%').get();
		const posts = await Post.query().where('title', 'LIKE', '%l%').get();
		const names = new Watch(() => users.pluck('name').join());
		const usersRead = new Held(orm.crate, sql =>
			sql.startsWith('SELECT * FROM `users`'),
		);
		held = new Held(orm.crate, sql =>
			sql.startsWith('SELECT * FROM `posts`'),
		);

		const creatingAnn = User.create({ name: 'Ann' });
		await usersRead.reached(1);
		const postLanded = held.answered(sql => sql.startsWith('INSERT'));
		const creatingPost = Post.create({ title: 'Hello' });
		await postLanded;
		usersRead.release();
		await creatingAnn;
		await held.reached(1);

		expect(names.last).toBe('Ann');

		held.release();
		await creatingPost;
		expect(posts.length).toBe(1);
	});

	test('an edit on a draft is shown at once while a commit is being put right', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const posts = await Post.query().where('title', 'LIKE', '%l%').get();
		const shown = new Watch(() => `${ann.draft().name} ${ann.isDirty}`);
		held = new Held(orm.crate, sql =>
			sql.startsWith('SELECT * FROM `posts`'),
		);

		const creating = Post.create({ title: 'Hello' });
		await held.reached(1);
		ann.draft().name = 'Annie';

		expect(shown.last).toBe('Annie true');

		held.release();
		await creating;
		expect(posts.length).toBe(1);
	});

	test('a loaded relation is shown with the write that moved it while other commits overlap', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const bob = await User.create({ name: 'Bob' });
		const post = await Post.create({ user_id: ann.id, title: 'Hi' });
		await post.load('author');
		await bob.load('posts');
		const shown = new Watch(
			() => `${post.user_id} ${post.author?.name} ${bob.posts.length}`,
		);

		await Promise.all([
			...['Cy', 'Dan', 'Eve'].map(name => User.create({ name })),
			post.update({ user_id: bob.id }),
			...['Fay', 'Gil', 'Hal'].map(name => User.create({ name })),
		]);

		expect(shown.seen).toEqual(['1 Ann 0', '2 Bob 1']);
	});

	test('a :committed handler that takes its time holds back no other commit', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann' });
		const posts = await Post.query().get();
		let release!: () => void;
		const uploading = new Promise<void>(resolve => (release = resolve));
		let started!: () => void;
		const handlerStarted = new Promise<void>(
			resolve => (started = resolve),
		);
		Post.registerEvent('create:committed', async () => {
			started();
			await uploading;
		});
		const titles = new Watch(() => posts.pluck('title').join());
		const name = new Watch(() => ann.name);

		const creating = Post.create({ title: 'Hello' });
		await handlerStarted;
		await ann.update({ name: 'Annie' });

		expect([titles.last, name.last]).toEqual(['Hello', 'Annie']);

		release();
		await creating;
	});
});

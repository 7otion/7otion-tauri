import { describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import { Model } from '../../src/model/model';
import { User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { rejection } from '../../test-kit/rejection';
import {
	readInDerivedOnly,
	shownThroughDerived,
} from '../harness/shown.svelte';
import { State, Watch } from '../../test-kit/watch.svelte';

const settle = (): Promise<void> =>
	new Promise(resolve => setTimeout(resolve, 0));

async function storedName(user: User): Promise<string | undefined> {
	const [name] = await User.query().where('id', user.id).pluck('name');
	return name;
}

describe('a draft column nobody shows', () => {
	const orm = OrmBed.use();

	test('keeps its edit while an effect reads it, and drops it once the last one stops', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const shown = new Watch(() => user.draft().name);

		user.draft().name = 'Annie';
		await settle();
		expect(user.isDirty).toBe(true);

		shown.stop();
		expect(user.draft().name).toBe('Annie');
		await settle();
		expect(user.isDirty).toBe(false);
		expect(user.draft().name).toBe('Ann');
	});

	test('drops only the columns no one reads', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const name = new Watch(() => user.draft().name);
		const age = new Watch(() => user.draft().age);
		user.draft().name = 'Annie';
		user.draft().age = 31;

		name.stop();
		await settle();

		expect(user.getDirty()).toEqual(['age']);
		age.stop();
	});

	test('a column shown in two places stays until both stop', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);
		const preview = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		field.stop();
		await settle();
		expect(user.draft().name).toBe('Annie');

		preview.stop();
		await settle();
		expect(user.draft().name).toBe('Ann');
	});

	test('an edit made where no effect reads it is never dropped', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });

		user.draft().name = 'Annie';
		await settle();

		expect(user.draft().name).toBe('Annie');
		expect(user.isDirty).toBe(true);
	});

	test('an effect moving to another model drops the first one’s edit and leaves the second’s', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', age: 30 });
		const bob = await User.create({ name: 'Bob', age: 40 });
		const chosen = new State<User>(ann);
		const field = new Watch(() => chosen.value.draft().name);
		ann.draft().name = 'Annie';
		bob.draft().name = 'Bobby';

		chosen.value = bob;
		flushSync();
		await settle();

		expect(ann.draft().name).toBe('Ann');
		expect(bob.draft().name).toBe('Bobby');
		field.stop();
	});

	test('an effect that stops reading one column while it still runs drops that column', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const showsAge = new State(true);
		const card = new Watch(() =>
			showsAge.value
				? [user.draft().name, user.draft().age]
				: [user.draft().name],
		);
		user.draft().name = 'Annie';
		user.draft().age = 31;

		showsAge.value = false;
		flushSync();
		await settle();

		expect(user.getDirty()).toEqual(['name']);
		card.stop();
	});

	test('an effect that reruns keeps the column, however often', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);

		for (const name of ['A', 'An', 'Ann ', 'Anni', 'Annie']) {
			user.draft().name = name;
			flushSync();
			await settle();
		}

		expect(field.last).toBe('Annie');
		expect(user.draft().name).toBe('Annie');
		field.stop();
	});

	test('an editor closed and opened again in the same moment keeps the edit', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const first = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		first.stop();
		const second = new Watch(() => user.draft().name);
		await settle();

		expect(user.draft().name).toBe('Annie');
		second.stop();
		await settle();
		expect(user.draft().name).toBe('Ann');
	});

	test('a column read through a $derived the effect reads is held by that effect', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const stop = shownThroughDerived(() => user.draft().name.trim());
		user.draft().name = 'Annie';
		await settle();
		expect(user.draft().name).toBe('Annie');

		stop();
		await settle();
		expect(user.draft().name).toBe('Ann');
	});

	test('a column read only by a $derived nothing shows is held while that derived lives', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const derived = readInDerivedOnly(() => user.draft().name);
		user.draft().name = 'Annie';
		expect(derived.value()).toBe('Annie');
		await settle();
		expect(user.draft().name).toBe('Annie');

		derived.stop();
		await settle();
		expect(user.draft().name).toBe('Ann');
	});
});

describe('a draft column nobody shows, against writes', () => {
	const orm = OrmBed.use();

	test('a save started before the editor closed writes the edit', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		const saving = user.save('name');
		field.stop();
		await saving;
		await settle();

		expect(user.name).toBe('Annie');
		expect(await storedName(user)).toBe('Annie');
		expect(user.isDirty).toBe(false);
	});

	test('a column left pending beside a save that wrote another is dropped after it', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const name = new Watch(() => user.draft().name);
		const age = new Watch(() => user.draft().age);
		user.draft().name = 'Annie';
		user.draft().age = 31;

		const saving = user.save('age');
		name.stop();
		age.stop();
		await saving;
		await settle();

		expect([user.name, user.age]).toEqual(['Ann', 31]);
		expect(user.isDirty).toBe(false);
	});

	test('a save that fails while no one shows the edit leaves no edit behind', async () => {
		await orm.open();
		await User.create({ name: 'Ann', email: 'ann@x', age: 30 });
		const bob = await User.create({ name: 'Bob', email: 'bob@x', age: 40 });
		const field = new Watch(() => bob.draft().email);
		bob.draft().email = 'ann@x';

		const saving = bob.save('email');
		field.stop();
		expect(await rejection(saving)).toBeInstanceOf(Error);
		await settle();

		expect(bob.email).toBe('bob@x');
		expect(bob.isDirty).toBe(false);
	});

	test('a save that fails while the editor is still open keeps the edit to fix', async () => {
		await orm.open();
		await User.create({ name: 'Ann', email: 'ann@x', age: 30 });
		const bob = await User.create({ name: 'Bob', email: 'bob@x', age: 40 });
		const field = new Watch(() => bob.draft().email);
		bob.draft().email = 'ann@x';

		expect(await rejection(bob.save('email'))).toBeInstanceOf(Error);
		await settle();

		expect(bob.draft().email).toBe('ann@x');
		field.stop();
	});

	test('two saves in a row on a closed editor both land before the edit is dropped', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => [user.draft().name, user.draft().age]);
		user.draft().name = 'Annie';
		user.draft().age = 31;

		const first = user.save('name');
		const second = user.save('age');
		field.stop();
		await Promise.all([first, second]);
		await settle();

		expect([user.name, user.age]).toEqual(['Annie', 31]);
		expect(await storedName(user)).toBe('Annie');
	});

	test('a new model saved while its form closes is inserted with what was typed', async () => {
		await orm.open();
		const user = new User();
		user.draft().name = 'Nell';
		user.draft().age = 20;
		const form = new Watch(() => [user.draft().name, user.draft().age]);

		const saving = user.save();
		form.stop();
		await saving;
		await settle();

		expect(user.exists).toBe(true);
		expect(await storedName(user)).toBe('Nell');
	});

	test('updateMany started before the rows close writes every row', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', age: 30 });
		const bob = await User.create({ name: 'Bob', age: 40 });
		const rows = new Watch(() => [ann.draft().age, bob.draft().age]);
		ann.draft().age = 31;
		bob.draft().age = 41;

		const saving = User.updateMany([ann, bob]);
		rows.stop();
		await saving;
		await settle();

		expect([ann.age, bob.age]).toEqual([31, 41]);
	});

	test('a save inside a transaction, started before the editor closed, writes the edit', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		const saving = User.database.transaction(tx => user.save(tx, 'name'));
		field.stop();
		await saving;
		await settle();

		expect(await storedName(user)).toBe('Annie');
	});

	test('a transaction that saves the draft after other writes, begun before the editor closed, writes the edit', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', age: 30 });
		const bob = await User.create({ name: 'Bob', age: 40 });
		const field = new Watch(() => ann.draft().name);
		ann.draft().name = 'Annie';

		const saving = User.database.transaction(async tx => {
			await bob.update({ age: 41 }, tx);
			await User.find(bob.id, tx);
			await ann.save(tx, 'name');
		});
		field.stop();
		await saving;
		await settle();

		expect(await storedName(ann)).toBe('Annie');
		expect(ann.isDirty).toBe(false);
	});

	test('a write of another row holds the drop until it ends, then drops', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', age: 30 });
		const bob = await User.create({ name: 'Bob', age: 40 });
		const field = new Watch(() => ann.draft().name);
		ann.draft().name = 'Annie';

		const elsewhere = bob.update({ age: 41 });
		field.stop();
		await Promise.resolve();
		await Promise.resolve();
		expect(ann.draft().name).toBe('Annie');
		await elsewhere;
		await settle();

		expect(ann.draft().name).toBe('Ann');
	});

	test('an editor shown again while a write held the drop keeps the edit', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', age: 30 });
		const bob = await User.create({ name: 'Bob', age: 40 });
		const first = new Watch(() => ann.draft().name);
		ann.draft().name = 'Annie';

		const elsewhere = bob.update({ age: 41 });
		first.stop();
		await Promise.resolve();
		await Promise.resolve();
		const second = new Watch(() => ann.draft().name);
		await elsewhere;
		await settle();

		expect(ann.draft().name).toBe('Annie');
		second.stop();
		await settle();
		expect(ann.draft().name).toBe('Ann');
	});

	test('a handler that closes the editor and then saves writes the edit', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		field.stop();
		const saving = user.save('name');
		await saving;
		await settle();

		expect(await storedName(user)).toBe('Annie');
	});

	test('a save after closing and awaiting something else in the same handler finds the edit dropped', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		field.stop();
		await Promise.resolve();
		await Promise.resolve();
		await user.save('name');

		expect(await storedName(user)).toBe('Ann');
	});

	test('a save the app starts only after its editor closed finds the edit dropped', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		field.stop();
		await settle();
		await user.save('name');

		expect(await storedName(user)).toBe('Ann');
	});
});

describe('a draft column nobody shows, at the edges', () => {
	const orm = OrmBed.use();

	test('an editor closing because its model was deleted throws nothing', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		await user.delete();
		field.stop();
		await settle();

		expect(user.exists).toBe(false);
		expect(user.isDirty).toBe(false);
	});

	test('an editor closing after the database was disconnected throws nothing', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		await Model.disconnect();
		field.stop();
		await settle();

		expect(user.draft().name).toBe('Ann');
	});

	test('an edited json column is dropped whole, its nested edits too', async () => {
		await orm.open();
		const user = await User.create({
			name: 'Ann',
			age: 30,
			settings: { theme: 'light', tags: ['a'] },
		});
		const field = new Watch(() => user.draft().settings?.theme);
		user.draft().settings!.tags.push('b');
		user.draft().settings!.theme = 'dark';

		field.stop();
		await settle();

		expect(user.draft().settings).toEqual({ theme: 'light', tags: ['a'] });
		expect(user.isDirty).toBe(false);
	});

	test('a json column only read, never edited, stays as the row has it', async () => {
		await orm.open();
		const user = await User.create({
			name: 'Ann',
			age: 30,
			settings: { theme: 'light', tags: [] },
		});
		const field = new Watch(() => user.draft().settings?.theme);

		field.stop();
		await settle();

		expect(user.isDirty).toBe(false);
		expect(user.draft().settings).toEqual({ theme: 'light', tags: [] });
	});

	test('a list of row editors drops each row’s edit as its row goes', async () => {
		await orm.open();
		const users = await User.createMany(
			Array.from({ length: 50 }, (_, index) => ({
				name: `User ${index}`,
				age: index,
			})),
		);
		const rows = users.map(user => new Watch(() => user.draft().age));
		for (const user of users) user.draft().age = 1000;

		for (const [index, row] of rows.entries()) if (index % 2) row.stop();
		await settle();

		expect(users.filter(user => user.isDirty).length).toBe(25);
		expect(
			users.every((user, index) => user.isDirty === (index % 2 === 0)),
		).toBe(true);
		for (const [index, row] of rows.entries()) if (!(index % 2)) row.stop();
	});

	test('a thousand editors opened and closed on one row leave it clean', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });

		for (let round = 0; round < 1000; round++) {
			const field = new Watch(() => user.draft().name);
			user.draft().name = `Ann ${round}`;
			field.stop();
		}
		await settle();

		expect(user.isDirty).toBe(false);
		expect(user.draft().name).toBe('Ann');
	});

	test('the draft still tells the screen when a dropped edit changes what it shows', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const field = new Watch(() => user.draft().name);
		const dirty = new Watch(() => user.isDirty);
		user.draft().name = 'Annie';
		flushSync();

		field.stop();
		await settle();

		expect(dirty.seen).toEqual([false, true, false]);
		dirty.stop();
	});
});

describe('a held draft', () => {
	const orm = OrmBed.use();

	test('keeps an edit nobody shows while it is held, and drops it once released', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const release = user.hold();
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		field.stop();
		await settle();
		expect(user.draft().name).toBe('Annie');
		expect(user.isDirty).toBe(true);

		release();
		await settle();
		expect(user.draft().name).toBe('Ann');
		expect(user.isDirty).toBe(false);
	});

	test('an edit hidden and shown again while held stays after the release', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const release = user.hold();
		const first = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		first.stop();
		await settle();
		const second = new Watch(() => user.draft().name);
		release();
		await settle();
		expect(user.draft().name).toBe('Annie');

		second.stop();
		await settle();
		expect(user.draft().name).toBe('Ann');
	});

	test('drops on release only the columns nobody shows', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const release = user.hold();
		const name = new Watch(() => user.draft().name);
		const age = new Watch(() => user.draft().age);
		user.draft().name = 'Annie';
		user.draft().age = 31;

		name.stop();
		await settle();
		release();
		await settle();

		expect(user.getDirty()).toEqual(['age']);
		age.stop();
	});

	test('two holds keep the edit until both are released', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const editor = user.hold();
		const list = user.hold();
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';
		field.stop();

		editor();
		await settle();
		expect(user.draft().name).toBe('Annie');

		list();
		await settle();
		expect(user.draft().name).toBe('Ann');
	});

	test('a release called twice lets go once', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const editor = user.hold();
		const list = user.hold();
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';
		field.stop();

		editor();
		editor();
		await settle();
		expect(user.draft().name).toBe('Annie');
		list();
	});

	test('a held edit nobody shows is saved with what was typed', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const release = user.hold();
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';

		field.stop();
		await settle();
		await user.save();
		release();
		await settle();

		expect(await storedName(user)).toBe('Annie');
		expect(user.isDirty).toBe(false);
	});

	test('a held edit can still be discarded by hand', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const release = user.hold();
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';
		field.stop();

		user.discard();

		expect(user.draft().name).toBe('Ann');
		expect(user.isDirty).toBe(false);
		release();
	});

	test('a release while another write runs waits for it, then drops', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', age: 30 });
		const bob = await User.create({ name: 'Bob', age: 40 });
		const release = ann.hold();
		const field = new Watch(() => ann.draft().name);
		ann.draft().name = 'Annie';
		field.stop();

		const elsewhere = bob.update({ age: 41 });
		release();
		await Promise.resolve();
		await Promise.resolve();
		expect(ann.draft().name).toBe('Annie');
		await elsewhere;
		await settle();

		expect(ann.draft().name).toBe('Ann');
	});

	test('a hold taken while a write delays the drop keeps the edit', async () => {
		await orm.open();
		const ann = await User.create({ name: 'Ann', age: 30 });
		const bob = await User.create({ name: 'Bob', age: 40 });
		const field = new Watch(() => ann.draft().name);
		ann.draft().name = 'Annie';

		const elsewhere = bob.update({ age: 41 });
		field.stop();
		await Promise.resolve();
		await Promise.resolve();
		const release = ann.hold();
		await elsewhere;
		await settle();
		expect(ann.draft().name).toBe('Annie');

		release();
		await settle();
		expect(ann.draft().name).toBe('Ann');
	});

	test('a new model held while its form closes is inserted with what was typed', async () => {
		await orm.open();
		const user = new User();
		const release = user.hold();
		const form = new Watch(() => [user.draft().name, user.draft().age]);
		user.draft().name = 'Nell';
		user.draft().age = 20;

		form.stop();
		await settle();
		await user.save();
		release();

		expect(user.exists).toBe(true);
		expect(await storedName(user)).toBe('Nell');
	});

	test('a release after the model was deleted throws nothing', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const release = user.hold();
		const field = new Watch(() => user.draft().name);
		user.draft().name = 'Annie';
		field.stop();

		await user.delete();
		release();
		await settle();

		expect(user.exists).toBe(false);
		expect(user.isDirty).toBe(false);
	});

	test('an edit made where no effect reads it stays after a release', async () => {
		await orm.open();
		const user = await User.create({ name: 'Ann', age: 30 });
		const release = user.hold();
		user.draft().name = 'Annie';

		release();
		await settle();

		expect(user.draft().name).toBe('Annie');
	});
});

import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import type { DatabaseError } from '../../src/errors';
import { Model } from '../../src/model/model';
import type { Collection } from '../../src/query/collection.svelte';
import { Column } from '../../src/schema/column';
import { Uuid } from '../../src/schema/uuid';
import { TestBed } from '../../test-kit/database';
import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';

class Notebook extends Model<typeof Notebook.schema> {
	static readonly schema = this.define({
		table: 'notebooks',
		columns: {
			id: Column.uuid().primary().generated(),
			title: Column.text(),
		},
	});

	declare pages: Collection<Page>;

	static readonly relations = {
		pages: this.hasMany(() => Page, { foreignKey: 'notebook_id' }),
	};
}

class Page extends Model<typeof Page.schema> {
	static readonly schema = this.define({
		table: 'pages',
		columns: {
			id: Column.uuid().primary().generated(),
			notebook_id: Column.uuid(),
			text: Column.text(),
		},
	});

	declare notebook: Notebook | null;

	static readonly relations = {
		notebook: this.belongsTo(() => Notebook, {
			foreignKey: 'notebook_id',
			onDelete: 'cascade',
		}),
	};
}

describe('keys the ORM makes', () => {
	const bed = TestBed.use();
	afterEach(() => {
		Model.$default = null;
	});

	function open(): Database {
		const database = bed.database({ migrations: 'notebooks' });
		Model.connect(database);
		return database;
	}

	test('a model has its id from the start, and the same one once it is stored', async () => {
		open();
		const notebook = new Notebook();
		const { id } = notebook;
		expect(Uuid.is(id)).toBe(true);
		expect(notebook.draft().id).toBe(id);
		expect(notebook.isDirty).toBe(false);
		expect(() => notebook.title).toThrow('not saved yet');

		const shown = new Watch(() => notebook.id);
		await notebook.fill({ title: 'One' }).save();
		expect(notebook.id).toBe(id);
		expect(new Set(shown.seen)).toEqual(new Set([id]));
		expect(await Notebook.find(id)).toBe(notebook);
		expect(await Notebook.query().where('id', id).count()).toBe(1);
		shown.stop();
	});

	test('a parent and its children are linked before any of them is stored', async () => {
		const database = open();
		const notebook = new Notebook().fill({ title: 'One' });
		const pages = ['a', 'b', 'c'].map(text =>
			new Page().fill({ notebook_id: notebook.id, text }),
		);
		await database.transaction(async tx => {
			await notebook.save(tx);
			for (const page of pages) await page.save(tx);
		});
		const loaded = await notebook.load('pages');
		expect(new Set(loaded.rows)).toEqual(new Set(pages));
	});

	test('rows made in one call keep their order by id', async () => {
		open();
		const titles = Array.from({ length: 6000 }, (_, at) => `n${at}`);
		const made = await Notebook.createMany(
			titles.map(title => ({ title })),
		);
		expect(made.map(({ title }) => title)).toEqual(titles);
		const stored = await Notebook.query().orderBy('id').toArray();
		expect(stored.map(({ title }) => title)).toEqual(titles);
	});

	test('one given to a new row is taken, and no row changes its own', async () => {
		open();
		const id = Uuid.create();
		const notebook = await Notebook.create({ id, title: 'One' });
		expect(notebook.id).toBe(id);
		expect(() => {
			notebook.draft().id = Uuid.create();
		}).toThrow('keeps for good');
		const refused = await rejection(notebook.update({ id: Uuid.create() }));
		expect(refused.message).toContain('keeps for good');
		await notebook.update({ id, title: 'Two' });
		expect((await Notebook.findOrFail(id)).title).toBe('Two');
	});

	test('an insert that is rolled back leaves the id as it was', async () => {
		const database = open();
		const notebook = new Notebook().fill({ title: 'One' });
		const { id } = notebook;
		await rejection(
			database.transaction(async tx => {
				await notebook.save(tx);
				throw new Error('no');
			}),
		);
		expect(notebook.exists).toBe(false);
		expect(notebook.id).toBe(id);
		await notebook.save();
		expect(await Notebook.find(id)).toBe(notebook);
	});

	test('a deleted row and those below it come back as they were', async () => {
		const database = open();
		const notebook = await Notebook.create({ title: 'One' });
		const page = await Page.create({ notebook_id: notebook.id, text: 'a' });
		const ids = [notebook.id, page.id];
		await notebook.delete();
		expect(await Page.query().count()).toBe(0);
		await database.history.undo();
		expect([notebook.id, page.id]).toEqual(ids);
		expect(await Notebook.find(ids[0]!)).toBe(notebook);
		expect((await notebook.load('pages')).rows).toEqual([page]);
	});

	test('a lookup goes by what it was given, not by a fresh id', async () => {
		open();
		const one = await Notebook.firstOrCreate({ title: 'One' });
		expect(await Notebook.firstOrCreate({ title: 'One' })).toBe(one);
		const same = await Notebook.updateOrCreate(
			{ title: 'One' },
			{ title: 'Two' },
		);
		expect(same).toBe(one);
		const added = await Notebook.createManyOrIgnore([
			{ title: 'Two' },
			{ title: 'Three' },
		]);
		expect(added.map(({ title }) => title)).toEqual(['Three']);
	});

	test('a member of a relation is known by its id, and taken from another parent it gets its own', async () => {
		open();
		const [one, two] = await Notebook.createMany([
			{ title: 'One' },
			{ title: 'Two' },
		]);
		const page = await Page.create({ notebook_id: one!.id, text: 'a' });
		const nameless = await rejection(two!.sync('pages', [{ text: 'b' }]));
		expect(nameless.message).toContain("missing 'id'");
		await two!.sync('pages', [page], { matchOn: ['text'] });
		expect((await one!.load('pages')).length).toBe(1);
		const [copy] = (await two!.load('pages')).rows;
		expect(copy!.text).toBe('a');
		expect(copy!.id).not.toBe(page.id);
	});

	test('new models a parent is synced to are the rows stored, each under its id', async () => {
		open();
		const notebook = await Notebook.create({ title: 'One' });
		const pages = ['a', 'b'].map(text => new Page().fill({ text }));
		const ids = pages.map(({ id }) => id);
		const pointedAt = new Watch(() => pages[0]!.draft().notebook_id);
		await notebook.sync('pages', [pages[0]!, pages[1]!.draft()]);
		expect(pages.map(({ exists, id }) => (exists ? id : null))).toEqual(
			ids,
		);
		expect(pages.some(({ isDirty }) => isDirty)).toBe(false);
		expect(pointedAt.seen.at(-1)).toBe(notebook.id);
		pointedAt.stop();
		const loaded = await notebook.load('pages');
		expect(new Set(loaded.rows)).toEqual(new Set(pages));
		await pages[0]!.fill({ text: 'c' }).save();
		expect((await Page.findOrFail(ids[0]!)).text).toBe('c');
	});

	test('a new model matched by another column keeps its id, unless a row already matches it', async () => {
		open();
		const notebook = await Notebook.create({ title: 'One' });
		const held = await Page.create({ notebook_id: notebook.id, text: 'a' });
		const [same, added] = ['a', 'b'].map(text => new Page().fill({ text }));
		const { id } = added!;
		const result = await notebook.sync('pages', [same!, added!], {
			matchOn: ['text'],
		});
		expect(result).toEqual({
			attached: 1,
			detached: 0,
			updated: 0,
			unchanged: 1,
		});
		expect([same!.exists, added!.exists, added!.id]).toEqual([
			false,
			true,
			id,
		]);
		const loaded = await notebook.load('pages');
		expect(new Set(loaded.rows)).toEqual(new Set([held, added!]));
	});

	test('new models of a sync that is rolled back can be saved again', async () => {
		const database = open();
		const notebook = await Notebook.create({ title: 'One' });
		const page = new Page().fill({ text: 'a' });
		const { id } = page;
		await rejection(
			database.transaction(async tx => {
				await notebook.sync('pages', [page], {}, tx);
				throw new Error('no');
			}),
		);
		expect(page.exists).toBe(false);
		await notebook.sync('pages', [page]);
		expect([page.exists, page.id]).toEqual([true, id]);
	});

	test('text that is no uuid is refused, read or written', async () => {
		const database = open();
		const bad = 'not-one' as Uuid;
		expect((await rejection(Notebook.find(bad))).message).toContain(
			'declared as a uuid but was given "not-one"',
		);
		expect(
			(await rejection(Notebook.create({ id: bad, title: 'One' })))
				.message,
		).toContain('Uuid.parse()');
		const insert = new Statement(
			"INSERT INTO notebooks VALUES ('not-one', 'One')",
		);
		const refused = (await rejection(
			database.run(insert),
		)) as DatabaseError;
		expect(refused.code).toBe('check');
		// As a file whose table has no such check would hold it.
		await database.run(new Statement('PRAGMA ignore_check_constraints=ON'));
		await database.run(insert);
		expect((await rejection(Notebook.query().toArray())).message).toContain(
			'declared as a uuid but holds "not-one"',
		);
	});
});

describe('a uuid', () => {
	test('sorts after every one made before it, however many at once', () => {
		const made = Array.from({ length: 10_000 }, () => Uuid.create());
		expect(made.every(uuid => Uuid.is(uuid))).toBe(true);
		expect([...made].sort()).toEqual(made);
		expect(new Set(made).size).toBe(made.length);
	});

	test('says its version and variant where RFC 9562 has them', () => {
		const uuid = Uuid.create();
		expect(uuid[14]).toBe('7');
		expect('89ab').toContain(uuid[19]!);
		const time = Number.parseInt(uuid.replace('-', '').slice(0, 12), 16);
		expect(Math.abs(time - Date.now())).toBeLessThan(1000);
	});

	test('is made of text in capitals too, and of nothing else', () => {
		const uuid = Uuid.create();
		expect(Uuid.parse(uuid.toUpperCase())).toBe(uuid);
		for (const text of ['', 'one', `{${uuid}}`, uuid.replaceAll('-', '')])
			expect(() => Uuid.parse(text)).toThrow('is not a UUID');
	});
});

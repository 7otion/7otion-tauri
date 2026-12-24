import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import { OrmError } from '../../src/errors';
import type { ModelEvent } from '../../src/events/events';
import { Model } from '../../src/model/model';
import type { Collection } from '../../src/query/collection.svelte';
import type { OnDelete } from '../../src/relations/on-delete';
import { Column } from '../../src/schema/column';
import { TestBed } from '../../test-kit/database';
import { rejection } from '../../test-kit/rejection';

class Shelf extends Model<typeof Shelf.schema> {
	static readonly schema = this.define({
		table: 'shelves',
		columns: {
			id: Column.integer().primary().generated(),
			name: Column.text(),
		},
	});

	declare books: Collection<Book>;

	static readonly relations = {
		books: this.hasMany(() => Book, { foreignKey: 'shelf_id' }),
	};
}

/** A second model over the shelves, with less of their rows. */
class ShelfCard extends Model<typeof ShelfCard.schema> {
	static readonly schema = this.define({
		table: 'shelves',
		columns: { id: Column.integer().primary().generated() },
	});
}

class Book extends Model<typeof Book.schema> {
	static readonly schema = this.define({
		table: 'books',
		columns: {
			id: Column.integer().primary().generated(),
			shelf_id: Column.integer(),
			title: Column.text(),
		},
	});

	declare shelf: Shelf | null;

	static readonly relations = {
		shelf: this.belongsTo(() => Shelf, {
			foreignKey: 'shelf_id',
			onDelete: 'cascade',
		}),
	};
}

class Page extends Model<typeof Page.schema> {
	static readonly schema = this.define({
		table: 'pages',
		columns: {
			id: Column.integer().primary().generated(),
			book_id: Column.integer(),
			number: Column.integer(),
		},
	});

	static readonly relations = {
		book: this.belongsTo(() => Book, {
			foreignKey: 'book_id',
			onDelete: 'cascade',
		}),
	};
}

class Bookmark extends Model<typeof Bookmark.schema> {
	static readonly schema = this.define({
		table: 'bookmarks',
		columns: {
			id: Column.integer().primary().generated(),
			book_id: Column.integer().nullable(),
			note: Column.text(),
		},
	});

	static readonly relations = {
		book: this.belongsTo(() => Book, {
			foreignKey: 'book_id',
			onDelete: 'nullify',
		}),
	};
}

class Loan extends Model<typeof Loan.schema> {
	static readonly schema = this.define({
		table: 'loans',
		columns: {
			id: Column.integer().primary().generated(),
			book_id: Column.integer(),
			reader: Column.text(),
		},
	});

	static readonly relations = {
		book: this.belongsTo(() => Book, {
			foreignKey: 'book_id',
			onDelete: 'restrict',
		}),
	};
}

class Sticker extends Model<typeof Sticker.schema> {
	static readonly schema = this.define({
		table: 'stickers',
		columns: {
			id: Column.integer().primary().generated(),
			owner_kind: Column.text(),
			owner_id: Column.integer(),
			text: Column.text(),
		},
	});

	static readonly relations = {
		owner: this.morphTo<Shelf | Book>({
			typeColumn: 'owner_kind',
			keyColumn: 'owner_id',
			types: { shelf: () => Shelf, book: () => Book },
			onDelete: 'cascade',
		}),
	};
}

class Label extends Model<typeof Label.schema> {
	static readonly schema = this.define({
		table: 'labels',
		columns: {
			id: Column.integer().primary().generated(),
			owner_kind: Column.text().nullable(),
			owner_id: Column.integer().nullable(),
			text: Column.text(),
		},
	});

	static readonly relations = {
		owner: this.morphTo<Shelf>({
			typeColumn: 'owner_kind',
			keyColumn: 'owner_id',
			types: { shelf: () => Shelf },
			onDelete: 'nullify',
		}),
	};
}

class Rack extends Model<typeof Rack.schema> {
	static readonly schema = this.define({
		table: 'racks',
		columns: {
			tenant: Column.text().primary(),
			number: Column.integer().primary(),
		},
	});
}

class RackSlot extends Model<typeof RackSlot.schema> {
	static readonly schema = this.define({
		table: 'rack_slots',
		columns: {
			id: Column.integer().primary().generated(),
			tenant: Column.text(),
			rack_number: Column.integer(),
		},
	});

	static readonly relations = {
		rack: this.belongsTo(() => Rack, {
			foreignKey: ['tenant', 'rack_number'],
			onDelete: 'cascade',
		}),
	};
}

class Category extends Model<typeof Category.schema> {
	static readonly schema = this.define({
		table: 'categories',
		columns: {
			id: Column.integer().primary().generated(),
			parent_id: Column.integer().nullable(),
			name: Column.text(),
		},
	});

	static readonly relations = {
		parent: this.belongsTo(() => Category, {
			foreignKey: 'parent_id',
			onDelete: 'cascade',
		}),
	};
}

class Orphan extends Model<typeof Orphan.schema> {
	static readonly schema = this.define({
		table: 'orphans',
		columns: {
			id: Column.integer().primary().generated(),
			shelf_id: Column.integer(),
		},
	});

	static readonly relations = {
		shelf: this.belongsTo(() => Shelf, { foreignKey: 'shelf_id' }),
	};
}

class Ticket extends Model<typeof Ticket.schema> {
	static readonly schema = this.define({
		table: 'tickets',
		columns: {
			id: Column.integer().primary().generated(),
			shelf_id: Column.integer(),
		},
	});

	static readonly relations = {
		shelf: this.belongsTo(() => Shelf, {
			foreignKey: 'shelf_id',
			onDelete: 'nullify',
		}),
	};
}

const LIBRARY = [
	'CREATE TABLE shelves (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)',
	'CREATE TABLE books (id INTEGER PRIMARY KEY AUTOINCREMENT, shelf_id INTEGER NOT NULL REFERENCES shelves(id), title TEXT NOT NULL)',
	'CREATE TABLE pages (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER NOT NULL REFERENCES books, number INTEGER NOT NULL)',
	'CREATE TABLE bookmarks (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER REFERENCES books(id), note TEXT NOT NULL)',
	'CREATE TABLE loans (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER NOT NULL REFERENCES books(id), reader TEXT NOT NULL)',
	'CREATE TABLE stickers (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_kind TEXT NOT NULL, owner_id INTEGER NOT NULL, text TEXT NOT NULL)',
	'CREATE TABLE labels (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_kind TEXT, owner_id INTEGER, text TEXT NOT NULL)',
	'CREATE TABLE racks (tenant TEXT NOT NULL, number INTEGER NOT NULL, PRIMARY KEY (tenant, number))',
	'CREATE TABLE rack_slots (id INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT NOT NULL, rack_number INTEGER NOT NULL, FOREIGN KEY (tenant, rack_number) REFERENCES racks(tenant, number))',
	'CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER REFERENCES categories(id), name TEXT NOT NULL)',
];

const EVENTS = (['create', 'update', 'delete', 'save'] as const).flatMap(verb =>
	(['before', 'after', 'committed'] as const).map(
		moment => `${verb}:${moment}` as ModelEvent,
	),
);

describe('onDelete', () => {
	const bed = TestBed.use();

	afterEach(() => {
		for (const model of [
			Model,
			Shelf,
			Book,
			Page,
			Bookmark,
			Loan,
			Sticker,
			Label,
		]) {
			for (const event of EVENTS) model.registerEvent(event, null);
		}
		Model.$default = null;
	});

	async function open(
		schema: readonly string[] = LIBRARY,
	): Promise<Database> {
		const database = await bed.databaseWith(schema);
		Model.connect(database);
		await database.$ready();
		bed.crate.calls.length = 0;
		return database;
	}

	async function rows(table: string): Promise<number> {
		const counted = await Model.database.run(
			new Statement(`SELECT COUNT(*) AS n FROM ${table}`),
		);
		return Number(counted.rows[0]!['n']);
	}

	async function shelfWithBooks(): Promise<{ shelf: Shelf; books: Book[] }> {
		const shelf = await Shelf.create({ name: 'Fiction' });
		const books = await Book.createMany([
			{ shelf_id: shelf.id, title: 'Dune' },
			{ shelf_id: shelf.id, title: 'Emma' },
		]);
		await Page.createMany(
			books.flatMap(book => [
				{ book_id: book.id, number: 1 },
				{ book_id: book.id, number: 2 },
			]),
		);
		return { shelf, books };
	}

	test('cascade deletes the children, and theirs, with the parent', async () => {
		await open();
		const { shelf } = await shelfWithBooks();
		const other = await Shelf.create({ name: 'Poetry' });
		await Book.create({ shelf_id: other.id, title: 'Odes' });

		expect(await shelf.delete()).toBe(true);

		expect(await rows('shelves')).toBe(1);
		expect((await Book.all()).map(book => book.title)).toEqual(['Odes']);
		expect(await rows('pages')).toBe(0);
	});

	test('a list on screen drops the cascaded rows, and their models are gone', async () => {
		await open();
		const { shelf, books } = await shelfWithBooks();
		const listed = await Book.query().get();
		expect(listed.length).toBe(2);

		await shelf.delete();

		expect(listed.length).toBe(0);
		expect(books.map(book => book.exists)).toEqual([false, false]);
	});

	test('nullify empties the column and keeps the row', async () => {
		await open();
		const { shelf, books } = await shelfWithBooks();
		const mark = await Bookmark.create({
			book_id: books[0]!.id,
			note: 'chapter 3',
		});

		await shelf.delete();

		expect(mark.exists).toBe(true);
		expect(mark.book_id).toBeNull();
		expect(await rows('bookmarks')).toBe(1);
	});

	test('restrict refuses the delete, names what points at it, and nothing goes', async () => {
		await open();
		const { shelf, books } = await shelfWithBooks();
		await Loan.create({ book_id: books[1]!.id, reader: 'Ana' });

		const error = await rejection(shelf.delete());

		expect(error).toBeInstanceOf(OrmError);
		expect(error.message).toBe(
			"[orm] These 2 Book rows can't be deleted: 1 Loan row points at them through 'book', which says onDelete: 'restrict'.",
		);
		expect(shelf.exists).toBe(true);
		expect(books.map(book => book.exists)).toEqual([true, true]);
		expect(await rows('books')).toBe(2);
		expect(await rows('pages')).toBe(4);
	});

	test('restrict on one row names it as one', async () => {
		await open();
		const { books } = await shelfWithBooks();
		await Loan.createMany([
			{ book_id: books[0]!.id, reader: 'Ana' },
			{ book_id: books[0]!.id, reader: 'Ben' },
		]);

		const error = await rejection(books[0]!.delete());

		expect(error.message).toBe(
			"[orm] This Book can't be deleted: 2 Loan rows point at it through 'book', which says onDelete: 'restrict'.",
		);
	});

	test('restrict lets the delete through once nothing points at the row', async () => {
		await open();
		const { books } = await shelfWithBooks();
		const loan = await Loan.create({
			book_id: books[0]!.id,
			reader: 'Ana',
		});
		await loan.delete();

		expect(await books[0]!.delete()).toBe(true);
	});

	test('restrict counts the rows of every parent in one delete', async () => {
		await open();
		const { books } = await shelfWithBooks();
		await Loan.createMany([
			{ book_id: books[0]!.id, reader: 'Ana' },
			{ book_id: books[1]!.id, reader: 'Ben' },
		]);

		const error = await rejection(Book.deleteMany(books));

		expect(error.message).toBe(
			"[orm] These 2 Book rows can't be deleted: 2 Loan rows point at them through 'book', which says onDelete: 'restrict'.",
		);
	});

	test('a morph cascade takes only the rows of the deleted type', async () => {
		await open();
		const shelf = await Shelf.create({ name: 'Fiction' });
		const book = await Book.create({ shelf_id: shelf.id, title: 'Dune' });
		const lonely = await Shelf.create({ name: 'Empty' });
		await Sticker.createMany([
			{
				owner_kind: 'shelf',
				owner_id: lonely.id,
				text: 'on the empty shelf',
			},
			{
				owner_kind: 'book',
				owner_id: lonely.id,
				text: 'same id, a book',
			},
		]);
		expect(lonely.id).not.toBe(book.id);

		await lonely.delete();

		expect((await Sticker.all()).map(sticker => sticker.text)).toEqual([
			'same id, a book',
		]);
	});

	test('a morph cascade follows a cascaded parent', async () => {
		await open();
		const shelf = await Shelf.create({ name: 'Fiction' });
		const book = await Book.create({ shelf_id: shelf.id, title: 'Dune' });
		await Sticker.createMany([
			{ owner_kind: 'shelf', owner_id: shelf.id, text: 'shelf' },
			{ owner_kind: 'book', owner_id: book.id, text: 'book' },
		]);

		await shelf.delete();

		expect(await rows('stickers')).toBe(0);
	});

	test('a morph nullify empties both the type and the key', async () => {
		await open();
		const shelf = await Shelf.create({ name: 'Fiction' });
		const label = await Label.create({
			owner_kind: 'shelf',
			owner_id: shelf.id,
			text: 'new',
		});

		await shelf.delete();

		expect(label.exists).toBe(true);
		expect(label.owner_kind).toBeNull();
		expect(label.owner_id).toBeNull();
	});

	test("the parent's own delete:before runs first and still sees every child", async () => {
		await open();
		const { shelf } = await shelfWithBooks();
		const seen: number[] = [];
		Shelf.registerEvent('delete:before', async (_written, tx) => {
			seen.push(await Book.query().count(tx));
		});

		await shelf.delete();

		expect(seen).toEqual([2]);
		expect(await rows('books')).toBe(0);
	});

	test('the children fire their own events, once, with every row', async () => {
		await open();
		const { shelf } = await shelfWithBooks();
		const deleted: string[][] = [];
		const committed: string[][] = [];
		Book.registerEvent('delete:after', written => {
			deleted.push(written.map(([book]) => book.title));
		});
		Book.registerEvent('delete:committed', written => {
			committed.push(written.map(([book]) => book.title));
		});

		await shelf.delete();

		expect(deleted).toEqual([['Dune', 'Emma']]);
		expect(committed).toEqual([['Dune', 'Emma']]);
	});

	test('a nullified child fires its update events', async () => {
		await open();
		const { shelf, books } = await shelfWithBooks();
		await Bookmark.create({ book_id: books[0]!.id, note: 'a' });
		const changes: unknown[] = [];
		Bookmark.registerEvent('update:committed', written => {
			changes.push(...written.map(([, change]) => change.book_id));
		});

		await shelf.delete();

		expect(changes).toEqual([{ from: books[0]!.id, to: null }]);
	});

	test('deleteMany and a query delete follow the rules as delete does', async () => {
		await open();
		const first = await shelfWithBooks();
		const second = await shelfWithBooks();
		const third = await shelfWithBooks();

		await Shelf.deleteMany([first.shelf, second.shelf]);
		expect(await rows('books')).toBe(2);

		await Shelf.query().where('id', third.shelf.id).delete();
		expect(await rows('books')).toBe(0);
		expect(await rows('pages')).toBe(0);
	});

	test('a delete through a second model of the table follows them too', async () => {
		await open();
		const shelf = await Shelf.create({ name: 'a' });
		await Book.create({ shelf_id: shelf.id, title: 'x' });
		await Sticker.create({
			owner_kind: 'shelf',
			owner_id: shelf.id,
			text: 'x',
		});

		await (await ShelfCard.findOrFail(shelf.id)).delete();

		expect(await Shelf.query().count()).toBe(0);
		expect(await Book.query().count()).toBe(0);
		expect(await Sticker.query().count()).toBe(0);
	});

	test('a composite foreign key cascades on every column', async () => {
		await open();
		const acme = await Rack.create({ tenant: 'acme', number: 1 });
		await Rack.create({ tenant: 'beta', number: 1 });
		await RackSlot.createMany([
			{ tenant: 'acme', rack_number: 1 },
			{ tenant: 'beta', rack_number: 1 },
		]);

		await acme.delete();

		expect((await RackSlot.all()).map(slot => slot.tenant)).toEqual([
			'beta',
		]);
	});

	test('a model pointing at its own table cascades down the whole tree', async () => {
		await open();
		const root = await Category.create({ parent_id: null, name: 'root' });
		const child = await Category.create({
			parent_id: root.id,
			name: 'child',
		});
		const leaf = await Category.create({
			parent_id: child.id,
			name: 'leaf',
		});
		await Category.create({ parent_id: null, name: 'other' });

		await root.delete();

		expect((await Category.all()).map(category => category.name)).toEqual([
			'other',
		]);
		expect([child.exists, leaf.exists]).toEqual([false, false]);
	});

	test('a chain deeper than savepoints nest cascades to its end', async () => {
		await open();
		const chain = Array.from({ length: 50 }, (_, index) => ({
			id: index + 1,
			parent_id: index || null,
			name: `level ${index}`,
		}));
		const [root] = await Category.createMany(chain);

		await root!.delete();

		expect(await Category.query().count()).toBe(0);
	});

	test("inside the app's transaction, a rollback brings every cascaded row back", async () => {
		await open();
		const { shelf, books } = await shelfWithBooks();

		const error = await rejection(
			Model.database.transaction(async tx => {
				await shelf.delete(tx);
				throw new Error('changed my mind');
			}),
		);

		expect(error.message).toBe('changed my mind');
		expect(await rows('books')).toBe(2);
		expect(await rows('pages')).toBe(4);
		expect(shelf.exists).toBe(true);
		expect(books.map(book => book.exists)).toEqual([true, true]);
	});

	test('a delete read and run inside the app transaction empties the lists outside it', async () => {
		await open();
		const { shelf } = await shelfWithBooks();
		const listed = await Book.query().get();
		const loaded = await shelf.load('books');

		await Model.database.transaction(async tx => {
			const inside = await Shelf.findOrFail(shelf.id, tx);
			await inside.delete(tx);
		});

		expect(listed.length).toBe(0);
		expect(loaded.length).toBe(0);
		expect(await rows('pages')).toBe(0);
	});

	test('two deletes at once, each in its own transaction', async () => {
		await open();
		const first = await shelfWithBooks();
		const second = await shelfWithBooks();

		await Promise.all([first.shelf.delete(), second.shelf.delete()]);

		expect(await rows('books')).toBe(0);
		expect(await rows('pages')).toBe(0);
	});

	test('a handler that deletes the children itself leaves the rule nothing to do', async () => {
		await open();
		const { shelf } = await shelfWithBooks();
		Shelf.registerEvent('delete:before', async (written, tx) => {
			await Book.query()
				.whereIn(
					'shelf_id',
					written.map(([row]) => row.id),
				)
				.delete(tx);
		});

		expect(await shelf.delete()).toBe(true);
		expect(await rows('books')).toBe(0);
		expect(await rows('pages')).toBe(0);
	});

	test('a child with an unsaved edit goes with its parent, edit and all', async () => {
		await open();
		const { shelf, books } = await shelfWithBooks();
		books[0]!.draft().title = 'edited';

		await shelf.delete();

		expect(books[0]!.exists).toBe(false);
		expect(books[0]!.isDirty).toBe(false);
	});

	test("a child's handler that throws rolls the whole delete back", async () => {
		await open();
		const { shelf, books } = await shelfWithBooks();
		Page.registerEvent('delete:after', () => {
			throw new Error('pages are kept');
		});

		const error = await rejection(shelf.delete());

		Page.registerEvent('delete:after', null);
		expect(error.message).toBe('pages are kept');
		expect(await rows('shelves')).toBe(1);
		expect(await rows('books')).toBe(2);
		expect(await rows('pages')).toBe(4);
		expect([shelf.exists, ...books.map(book => book.exists)]).toEqual([
			true,
			true,
			true,
		]);
	});

	test('a parent with nothing pointing at it deletes as before', async () => {
		await open();
		const shelf = await Shelf.create({ name: 'Empty' });

		expect(await shelf.delete()).toBe(true);
		expect(await rows('shelves')).toBe(0);
	});

	test('a model whose table is not in this database adds no rule', async () => {
		await open();
		const shelf = await Shelf.create({ name: 'Fiction' });

		await shelf.delete();

		expect(bed.crate.statements.some(sql => sql.includes('tickets'))).toBe(
			false,
		);
		expect(bed.crate.statements.some(sql => sql.includes('orphans'))).toBe(
			false,
		);
	});

	test('a model with nothing pointing at it deletes in one statement', async () => {
		await open();
		const loan = await Loan.create({
			book_id: (await shelfWithBooks()).books[0]!.id,
			reader: 'Ana',
		});
		bed.crate.calls.length = 0;

		await loan.delete();

		expect(bed.crate.sql).toEqual([
			'DELETE FROM `loans` WHERE `loans`.`id` IN (?) RETURNING `id`',
		]);
	});
});

describe('the check on the first statement', () => {
	const bed = TestBed.use();

	afterEach(() => {
		Model.$default = null;
	});

	const SHELVES =
		'CREATE TABLE shelves (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)';

	test('runs once, before the first statement after connect', async () => {
		const database = await bed.databaseWith(LIBRARY);
		Model.connect(database);

		await Shelf.create({ name: 'a' });
		await Shelf.create({ name: 'b' });

		const checks = bed.crate.sql.filter(sql =>
			sql.includes('pragma_foreign_key_list'),
		);
		expect(checks.length).toBe(1);
		expect(bed.crate.sql[0]).toContain('pragma_foreign_key_list');
	});

	test('names every foreign key no model rules, and every statement fails with it', async () => {
		const database = await bed.databaseWith([
			SHELVES,
			'CREATE TABLE orphans (id INTEGER PRIMARY KEY AUTOINCREMENT, shelf_id INTEGER NOT NULL REFERENCES shelves(id))',
			'CREATE TABLE strays (id INTEGER PRIMARY KEY AUTOINCREMENT, shelf_id INTEGER REFERENCES shelves(id))',
		]);
		Model.connect(database);

		const first = await rejection(Shelf.all());
		const second = await rejection(Shelf.create({ name: 'a' }));

		expect(first).toBeInstanceOf(OrmError);
		expect(first.message).toBe(
			"[orm] The database's foreign keys and the models' delete rules don't fit, in 2 places:\n" +
				`  orphans.shelf_id points at shelves, and ${Orphan.name}'s relation 'shelf' has no onDelete.\n` +
				'  strays.shelf_id points at shelves, and no model of strays declares a belongsTo that follows it.\n' +
				"Each foreign key needs onDelete on the belongsTo that follows it: 'cascade', 'nullify' or 'restrict'.",
		);
		expect(second).toBe(first);
	});

	test('is asked again when the database did not answer it', async () => {
		const database = await bed.databaseWith(LIBRARY);
		Model.connect(database);
		bed.crate.failNext('run', {
			code: 'busy',
			message: 'database is locked',
			transactionEnded: false,
		});

		expect((await rejection(Shelf.all())).code).toBe('busy');
		expect((await Shelf.all()).length).toBe(0);
	});

	test('refuses nullify on a NOT NULL column', async () => {
		const database = await bed.databaseWith([
			SHELVES,
			'CREATE TABLE tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, shelf_id INTEGER NOT NULL REFERENCES shelves(id))',
		]);
		Model.connect(database);

		const error = await rejection(Shelf.all());

		expect(error.message).toContain(
			`${Ticket.name}'s relation 'shelf' says onDelete: 'nullify', but tickets.shelf_id is NOT NULL, so it can't be emptied.`,
		);
	});

	test('passes a database with no foreign keys', async () => {
		const database = await bed.databaseWith([SHELVES]);
		Model.connect(database);

		expect(await Shelf.create({ name: 'a' })).toBeInstanceOf(Shelf);
	});

	test('runs again after connecting to another database', async () => {
		const good = await bed.databaseWith([SHELVES]);
		Model.connect(good);
		await Shelf.all();
		const bad = bed.database({ path: 'other.sqlite' });
		await bad.run(new Statement(SHELVES));
		await bad.run(
			new Statement(
				'CREATE TABLE strays (id INTEGER PRIMARY KEY, shelf_id INTEGER REFERENCES shelves(id))',
			),
		);
		Model.connect(bad);

		const error = await rejection(Shelf.all());

		expect(error.message).toContain('strays.shelf_id points at shelves');
	});
});

describe('declaring onDelete', () => {
	test('refuses a value that is not a rule', () => {
		expect(() => {
			class Bad extends Model<typeof Bad.schema> {
				static readonly schema = this.define({
					table: 'bad_rules',
					columns: {
						id: Column.integer().primary(),
						shelf_id: Column.integer(),
					},
				});

				static readonly relations = {
					shelf: this.belongsTo(() => Shelf, {
						foreignKey: 'shelf_id',
						onDelete: 'erase' as OnDelete,
					}),
				};
			}
			return Bad;
		}).toThrow(
			"[orm] A relation of Bad says onDelete: \"erase\". It takes 'cascade', 'nullify' or 'restrict'.",
		);
	});
});

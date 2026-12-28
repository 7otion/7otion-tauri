/**
 * Written as a consumer writes, against the package name. Never run: the
 * compiler is the test, once against `src` and once against the built typings.
 */

import {
	Column,
	Database,
	Model,
	Statement,
	Uuid,
	type Codec,
	type Collection,
	type Draft,
	type Languages,
	type ModelEvents,
	type ModelQuery,
	type Shared,
	type Transaction,
	type TranslationProgress,
	type TranslationStatus,
} from '@7otion-tauri/orm';

class Money {
	constructor(readonly cents: number) {}
}

const MoneyCodec: Codec<Money, number> = {
	decode: cents => new Money(Number(cents)),
	encode: money => money.cents,
};

class Author extends Model<typeof Author.schema> {
	static readonly schema = this.define({
		table: 'authors',
		columns: {
			id: Column.integer().primary().generated(),
			name: Column.text(),
			born: Column.date('datetime').nullable(),
		},
	});

	declare books: Collection<Book>;

	static readonly relations = {
		books: this.hasMany(() => Book, { foreignKey: 'author_id' }),
	};
}

class Book extends Model<typeof Book.schema> {
	static readonly schema = this.define({
		table: 'books',
		columns: {
			id: Column.integer().primary().generated(),
			author_id: Column.integer(),
			title: Column.text(),
			price: Column.custom(MoneyCodec),
			in_print: Column.boolean(),
			meta: Column.json<{ pages: number }>().nullable(),
			state: Column.text<'draft' | 'final'>(),
			created_at: Column.date('unix'),
			updated_at: Column.date('unix'),
		},
		timestamps: true,
		fillable: ['author_id', 'title', 'price', 'in_print', 'meta'],
	});

	declare author: Author | null;
	declare chapters: Collection<Chapter>;

	static readonly relations = {
		author: this.belongsTo(() => Author, { foreignKey: 'author_id' }),
		chapters: this.hasMany(() => Chapter, { foreignKey: 'book_id' }),
	};

	static readonly mutators = this.mutate({
		title: value => value.trim(),
	});

	static readonly events: ModelEvents<Book> = {
		'delete:before': async (written, tx) => {
			await Chapter.query()
				.whereIn(
					'book_id',
					written.map(([book]) => book.id),
				)
				.delete(tx);
		},
	};

	get label(): string {
		return `${this.title} (${this.price.cents})`;
	}
}

class Loan extends Model<typeof Loan.schema> {
	static readonly schema = this.define({
		table: 'loans',
		columns: {
			id: Column.uuid().primary().generated(),
			follows: Column.uuid().nullable(),
		},
	});
}

class Edition extends Model<typeof Edition.schema> {
	static readonly schema = this.define({
		table: 'editions',
		columns: {
			id: Column.integer().primary().generated(),
			file: Column.text(),
			format: Column.text().oneOf(['paper', 'ebook']),
			pages: Column.integer().oneOf([100, 200]).nullable(),
		},
	});

	static readonly events: ModelEvents<Edition, { files: string[] }> = {
		'delete:before': (written, _tx, shared) => {
			shared.files = written.map(([edition]) => edition.file);
		},
		'delete:committed': (_written, shared) => {
			const files: string[] | undefined = shared.files;
			// @ts-expect-error only files was named to be shared
			void shared.covers;
			void files;
		},
	};
}

class Chapter extends Model<typeof Chapter.schema> {
	static readonly schema = this.define({
		table: 'chapters',
		columns: {
			book_id: Column.integer().primary(),
			number: Column.integer().primary(),
			heading: Column.text(),
		},
	});
}

class Editor extends Model<typeof Editor.schema> {
	static readonly schema = this.define({
		table: 'editors',
		columns: {
			id: Column.integer().primary().generated(),
			name: Column.text(),
			desk: Column.text(),
		},
	});
}

export class Misdeclared extends Model<typeof Misdeclared.schema> {
	static readonly schema = this.define({
		table: 'misdeclared',
		columns: { id: Column.integer().primary(), name: Column.text() },
		// @ts-expect-error fillable names a column that does not exist
		fillable: ['nmae'],
	});

	static readonly mutators = this.mutate({
		// @ts-expect-error a text column's mutator returns text
		name: value => value.length,
	});
}

export class Shelved extends Model<typeof Shelved.schema> {
	static readonly schema = this.define({
		table: 'shelved',
		columns: { title: Column.text().primary(), author: Column.text() },
		reads: () => [Author, Book.reading('title', 'author_id', 'in_print')],
	});
}

export class Misread extends Model<typeof Misread.schema> {
	static readonly schema = this.define({
		table: 'misread',
		columns: { title: Column.text().primary() },
		// @ts-expect-error a column read names one the model declares
		reads: () => [Book.reading('titel')],
	});
}

export class Untabled extends Model<typeof Untabled.schema> {
	// @ts-expect-error a schema names its table
	static readonly schema = this.define({
		columns: { id: Column.integer().primary() },
	});
}

export async function usage(): Promise<void> {
	const db = new Database({
		path: 'library.sqlite',
		pragmas: { synchronous: 'NORMAL' },
		mainLanguage: 'en',
		loggerEnabled: true,
	});
	Model.connect(db);

	const languages: Languages = Model.database.languages;
	const main: string | null = languages.main;
	const codes: readonly string[] = languages.all;
	await languages.add('fr');
	await db.transaction(tx => languages.remove('fr', tx));
	await languages.changeMain('fr');
	// @ts-expect-error it is a step of its own, in no transaction
	await db.transaction(tx => languages.changeMain('fr', tx));
	// @ts-expect-error a language is added, not put in the list
	languages.all.push('ar');
	// @ts-expect-error the main language is named as the file is opened
	languages.main = 'fr';
	void [main, codes];

	const shelf = await Author.query()
		.with({ books: query => query.withLanguages('fr') })
		.withLanguages('fr', 'ar')
		.toArray();
	const french: Author = shelf[0]!.in('fr');
	const frenchName: string = french.name;
	const spoken: string | null = french.language;
	await shelf[0]!.loadLanguages('fr', 'ar');
	await db.transaction(tx => shelf[0]!.loadLanguages(tx, 'fr'));
	french.draft().name = 'Anne';
	const translated: Author = await french.save();
	await french.save('name');
	await french.update({ name: '' });
	await db.transaction(tx => french.update({ name: 'Anne' }, tx));
	french.discard('name');
	const [moved] = await db.history.undo();
	const movedIn: string | null = moved!.model.language;
	const [changed] = await db.history.changes(db.history.current);
	const changedIn: string | null = changed!.language;
	void [translated, movedIn, changedIn];

	const status: TranslationStatus = french.translationStatus('name');
	const isDone: boolean = french.translationStatus('name') === 'current';
	const madeFrom: string | null = french.madeFrom('name');
	const confirmed: Author = await french.confirm('name');
	const cleared: Author = await french.clear('name');
	const confirmedAll: Author = await shelf[0]!.confirmTranslations('name');
	await db.transaction(async tx => {
		await french.confirm('name', tx);
		await french.clear('name', tx);
		await shelf[0]!.confirmTranslations('name', tx);
	});
	const outdated: Author[] = await Author.query()
		.where('id', '>', 1)
		.whereTranslation('fr', 'outdated')
		.where(group =>
			group
				.whereTranslation('fr', 'missing', 'name')
				.orWhereTranslation('ar', 'missing', 'name'),
		)
		.toArray();
	const progress: TranslationProgress = await languages.progress('fr');
	const left: number = progress.missing + progress.outdated;
	const frenchBooks: Collection<Book> = await Book.query()
		.where('title', 'Dune')
		.in('fr')
		.with('author.books', { chapters: query => query.orderBy('heading') })
		.whereHas('author', named => named.in('fr').where('name', 'Anne'))
		.orderBy('title')
		.get();
	const frenchAuthor: string | undefined = frenchBooks.first?.author?.name;
	const renamed: number = await Book.query()
		.in(languages.main ?? 'fr')
		.update({ title: 'Dune' });
	const lastTitle: string | null = await Book.query().in('fr').max('title');
	// @ts-expect-error a language is named by its code
	Book.query().in(1);
	// @ts-expect-error a query in a language still names the model's columns
	Book.query().in('fr').where('nope', 1);
	// @ts-expect-error a query reads in one language
	Book.query().in('fr', 'ar');
	void [frenchAuthor, renamed, lastTitle];
	// @ts-expect-error a status is one of three words
	Author.query().whereTranslation('fr', 'stale');
	// @ts-expect-error a column is one of the model's
	Author.query().whereTranslation('fr', 'missing', 'nope');
	// @ts-expect-error as in confirming one
	await french.confirm('nope');
	void [status, isDone, madeFrom, confirmed, cleared, confirmedAll];
	void [outdated, left];
	// @ts-expect-error a version shows the database, as the row does
	french.name = 'Anne';
	// @ts-expect-error the language of a row is not assigned
	french.language = 'ar';
	// @ts-expect-error a language is named by its code
	Author.query().withLanguages(1);
	void [frenchName, spoken];

	const book = await Book.create({
		author_id: 1,
		title: 'Dune',
		price: new Money(999),
		in_print: true,
	});
	const created: Date = book.created_at;
	const pages: number | undefined = book.meta?.pages;
	await Author.query().update({ born: 1_700_000_000 });
	const author1 = await Author.findOrFail(1);
	await author1.update({ born: new Date() });
	const born: Date | null = author1.born;
	const bornOnDraft: Date | null = author1.draft().born;
	void [born, bornOnDraft];

	// @ts-expect-error a model shows the database; the draft takes the edit
	book.title = 'Dune Messiah';
	const draft: Draft<Book> = book.draft();
	draft.title = 'Dune Messiah';
	const owner: Book = draft.model();
	await book.save('title');
	await book.save();
	await book.save(undefined, 'title');
	const saveName = (named: Author | Editor): Promise<Author | Editor> =>
		named.save('name');
	await saveName(await Editor.findOrFail(1));
	await book.update({ title: 'Dune' });
	book.discard('title');
	const release: () => void = book.hold();
	release();
	void owner;

	const found: Book | null = await Book.find(1);
	const chapter: Chapter = await Chapter.findOrFail([1, 2]);
	await Book.query().whereKey(1).first();
	void [found, chapter];

	const books: Collection<Book> = await Book.query()
		.where('in_print', true)
		.where('price', new Money(999))
		.where('created_at', '>', new Date(0))
		.with('author', 'chapters', {
			chapters: query => query.orderBy('number'),
		})
		.orderBy('title')
		.limit(10)
		.get();

	const author: Author | null = await book.load('author');
	const chapters: Collection<Chapter> = await book.load('chapters');
	await book.sync('chapters', [{ number: 1, heading: 'One' }]);
	await book.refresh(['author.books']);

	await db.transaction(async (tx: Transaction) => {
		await Book.createMany([{ author_id: 1, title: 'A' }], tx);
		await Book.query()
			.where('author_id', 1)
			.update({ in_print: false }, tx);
		await Book.firstOrCreate({ title: 'B' }, { author_id: 1 }, tx);
		await db.run(new Statement('DELETE FROM chapters'), tx);
		const total: number = await Book.query().count(tx);
		void total;
	});

	Book.registerEvent('save:committed', written => {
		for (const [saved, changes] of written) {
			const before: string | undefined = changes.title?.from;
			const after: string | undefined = changes.title?.to;
			// @ts-expect-error not a column
			void changes.nope;
			void [saved.id, before, after];
		}
	});
	Book.registerEvent('save:before', async (written, tx) => {
		await Chapter.query()
			.whereIn(
				'book_id',
				written.map(([b]) => b.id),
			)
			.count(tx);
	});
	const loan = new Loan();
	const loanId: Uuid = loan.id;
	const loanText: string = loan.id;
	await Loan.create({ follows: loanId });
	await Loan.create({ id: Uuid.parse(loanText), follows: null });
	await Loan.find(loanId);
	// @ts-expect-error text is no uuid until it was parsed
	await Loan.find(loanText);
	// @ts-expect-error nor is it as a foreign key
	loan.draft().follows = loanText;
	await Edition.query().delete();
	const edition = new Edition();
	const format: 'paper' | 'ebook' = edition.format;
	const editionPages: 100 | 200 | null = edition.pages;
	edition.draft().format = 'ebook';
	// @ts-expect-error not one of the listed values
	edition.draft().format = 'audio';
	// @ts-expect-error a column's list holds values of its type
	Column.text().oneOf([1]);
	void [format, editionPages];
	Book.registerEvent('delete:before', (_written, _tx, shared) => {
		// @ts-expect-error nothing was named to be shared
		shared.titles = [];
	});
	Book.registerEvent(
		'delete:before',
		(written, _tx, shared: Shared<{ titles: string[] }>) => {
			shared.titles = written.map(([b]) => b.title);
		},
	);
	Book.registerEvent(
		'delete:committed',
		(_written, shared: Shared<{ titles: string[] }>) => {
			const titles: string[] | undefined = shared.titles;
			void titles;
		},
	);
	Book.registerEvent('save:committed', null);
	Model.registerEvent('delete:committed', written => void written.length);
	Book.registerEvent(
		'save:committed',
		// @ts-expect-error a :committed handler runs after the transaction and gets no tx
		(_written, tx: Transaction) => void tx,
	);
	// @ts-expect-error not an event
	Book.registerEvent('saving', () => {});

	// @ts-expect-error not a column
	book.nope = 1;
	// @ts-expect-error title is text
	book.title = 1;
	// @ts-expect-error a timestamp is the ORM's to set
	book.created_at = new Date();
	// @ts-expect-error not a column
	await Book.create({ nope: 1 });
	// @ts-expect-error not a column
	Book.query().where('nope', 1);
	// @ts-expect-error price is Money
	Book.query().where('price', 999);
	// @ts-expect-error not a relation
	Book.query().with('nope');
	// @ts-expect-error not a relation
	await book.load('title');
	// @ts-expect-error a to-one relation has no set
	await book.sync('author', []);
	// @ts-expect-error the key is a number
	await Book.find('x');
	// @ts-expect-error a composite key is an array
	await Chapter.find(1);
	// @ts-expect-error the key is a number
	Book.query().whereKey('x');
	// @ts-expect-error a query update cannot reassign the key
	await Book.query().update({ id: 5 });

	const inPrint = (query: ModelQuery<Book>) => query.where('in_print', true);
	const annotated: Collection<Book> = await inPrint(Book.query()).get();
	// @ts-expect-error models read through an annotated query keep their column types
	annotated.at(0)!.title = 1;
	// @ts-expect-error price is Money, through the annotation as well
	void ((query: ModelQuery<Book>) => query.where('price', 999));
	// @ts-expect-error the model's columns are still checked through the annotation
	void ((query: ModelQuery<Book>) => query.where('nope', 1));
	const cheap = <R>(query: ModelQuery<Book, R>) =>
		query.where('in_print', true);
	// @ts-expect-error a helper generic over R keeps the relation paths checked
	cheap(Book.query()).with('nope');
	Book.query()
		.whereRaw('lower(title) = ?', ['x'], {
			reads: ['title', Author.reading('name'), Shelved],
		})
		.orderByRaw('length(title)', [], { reads: ['title'] });
	// @ts-expect-error a raw fragment names columns of the query's own model
	Book.query().whereRaw('lower(title) = ?', ['x'], { reads: ['titel'] });
	// @ts-expect-error a raw order names columns of the query's own model
	Book.query().orderByRaw('length(name)', [], { reads: ['name'] });
	Author.query().whereIn('id', Book.query().select('author_id'));
	Author.query().whereNotIn('id', Book.query().select('author_id'));
	Author.query().where(group =>
		group.orWhereIn('id', Book.query().select('author_id')),
	);
	// @ts-expect-error a whereIn over a query still names a column of the model
	Author.query().whereIn('nope', Book.query().select('author_id'));
	Book.query().where(group =>
		group
			.where('in_print', false)
			.orWhereHas('chapters', inner => inner.where('number', 1))
			.orWhere(inner => inner.whereDoesntHave('author.books')),
	);
	// @ts-expect-error a group's relation paths are the model's own
	Book.query().where(group => group.whereHas('nope'));
	Book.query().where(group =>
		// @ts-expect-error a group's related query is typed by the relation
		group.whereHas('author', a => a.where('title', 'x')),
	);
	// @ts-expect-error a query starts from Model.query(), never from a constructor
	void new ModelQuery();
	const read: string = Book.query().where('in_print', true).model.table.name;
	const made: Book = new (Book.query().model)();
	// @ts-expect-error a query's model is read, never replaced
	Book.query().model = Author;

	void [created, pages, books, author, chapters, read, made];
}

import {
	ConnectionStore,
	Store,
	type Query,
	type Stored,
} from '@7otion-tauri/orm';

class Shelf extends ConnectionStore {
	readonly books = this.query(() => Book.query().orderBy('title'));
	readonly view = this.stored<'grid' | 'list'>('view', 'grid');
	readonly sizes = this.loaded(async () => Book.query().count(), 0, {
		reads: () => [Book, Author],
	});
	readonly wrong = this.loaded(async () => 0, 0, {
		// @ts-expect-error reads names models, nothing else
		reads: () => [Money],
	});
	readonly priced = this.loaded(async () => Book.query().count(), 0, {
		reads: () => [Author, Book.reading('price', 'in_print'), Shelved],
	});
	readonly misspelt = this.loaded(async () => 0, 0, {
		// @ts-expect-error a column read names one the model declares
		reads: () => [Book.reading('prise')],
	});
	readonly crossed = this.loaded(async () => 0, 0, {
		// @ts-expect-error the columns are the named model's own
		reads: () => [Author.reading('title')],
	});
	rename(title: string): Promise<void> {
		return Promise.resolve(void title);
	}
}

class Preferences extends Store {
	readonly theme = this.stored('theme', 'dark');
}

async function stores() {
	const shelf: Shelf = Shelf.get();
	const preferences: Preferences = Preferences.get();
	const database: Database = shelf.database;
	const books: Query<Book> = shelf.books;
	const rows: readonly Book[] = shelf.books.rows;
	const list: Collection<Book> = shelf.books.collection;
	const first: Book | null = shelf.books.first;
	const titles: string[] = [...shelf.books].map(book => book.title);
	const view: Stored<'grid' | 'list'> = shelf.view;
	shelf.view.current = 'list';
	// @ts-expect-error a stored value keeps its type
	shelf.view.current = 'table';
	// @ts-expect-error a store of the app lives with no database
	void preferences.database;
	// @ts-expect-error a base class is no store to ask for
	Store.get();

	const draft = (await Book.query().firstOrFail()).draft();
	draft.title = 'Renamed';
	// @ts-expect-error a model shows the database; edits go on its draft
	draft.model().title = 'Renamed';

	void [database, books, rows, list, first, titles, view];
}

void stores;

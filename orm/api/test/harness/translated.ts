import { afterEach } from 'bun:test';

import type { Database, DatabaseOptions } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import { Model } from '../../src/model/model';
import { FILE, TestBed } from '../../test-kit/database';
import { Author, Chapter, Recipe } from './cookbook';

interface Soup {
	database: Database;
	soup: Recipe;
	french: Recipe;
}

/** A cookbook in English with French and Arabic, and translations written past the page or before its reads. */
export class TranslatedBed {
	private constructor(readonly bed: TestBed) {}

	static use(): TranslatedBed {
		const translated = new TranslatedBed(TestBed.use());
		afterEach(() => {
			Model.$default = null;
		});
		return translated;
	}

	get crate() {
		return this.bed.crate;
	}

	connect(options: Partial<DatabaseOptions> = {}): Database {
		const database = this.bed.database({
			migrations: 'cookbook',
			mainLanguage: 'en',
			...options,
		});
		Model.connect(database);
		return database;
	}

	async open(): Promise<Database> {
		const database = this.connect();
		await database.languages.add('fr');
		await database.languages.add('ar');
		return database;
	}

	/** Recipes with these titles in one chapter, by one author, and nothing of them held by the bed. */
	async recipes(...titles: string[]): Promise<Recipe[]> {
		const chapter = await Chapter.firstOrCreate({ title: 'Soups' });
		const author = await Author.firstOrCreate({ name: 'Ann' });
		return Recipe.createMany(
			titles.map(title => ({
				chapter_id: chapter.id,
				author_id: author.id,
				title,
				about: `About ${title}`,
				minutes: 40,
			})),
		);
	}

	/** The recipe 'Soup' with its French at hand, and `translation` as its French title. */
	async soup(translation?: string): Promise<Soup> {
		const database = await this.open();
		const [soup] = (await this.recipes('Soup')) as [Recipe];
		if (translation) await this.translate(soup, 'title', 'fr', translation);
		await soup.loadLanguages('fr');
		return { database, soup, french: soup.in('fr') };
	}

	/** By raw SQL of the page's own, which no model is told of. */
	async translate(
		row: Model & { id: string | number },
		column: string,
		language: string,
		text: string,
	): Promise<void> {
		await Model.database.run(
			new Statement(TranslatedBed.insert(row, column, language, text)),
		);
	}

	/** By Rust, which every page is told of. */
	async told(...statements: string[]): Promise<void> {
		await this.crate.invoke('write_from_rust', {
			path: this.crate.file(FILE),
			statements,
		});
	}

	/** The SQL that writes a translation of what `row` holds in `column`. */
	static insert(
		row: Model & { id: string | number },
		column: string,
		language: string,
		text: string,
	): string {
		const { table, columns } = TranslatedBed.texts(row, column);
		const from = row.$attributes.get(column);
		const values = [row.id, language, text, from].map(value =>
			typeof value === 'number'
				? String(value)
				: `'${String(value).replaceAll("'", "''")}'`,
		);
		return (
			`INSERT INTO "${table}" ("id", "${columns.language}", "${columns.text}", "${columns.from}") ` +
			`VALUES (${values.join(', ')}) ` +
			`ON CONFLICT DO UPDATE SET "${columns.text}" = excluded."${columns.text}"`
		);
	}

	/** The table of the texts of `column`, and its columns, as the file's layout names them. */
	static texts(row: Model, column: string) {
		const { table } = row.constructor as typeof Recipe;
		const layout = Model.database.languages.$requireLayout();
		return {
			table: layout.tables[table.name]!.columns[column]!.texts,
			columns: layout.columns,
		};
	}
}

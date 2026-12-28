import { afterEach, describe, expect, test } from 'bun:test';

import { Statement } from '../../src/database/statement';
import { OrmError } from '../../src/errors';
import { Model } from '../../src/model/model';
import { FILE, TestBed } from '../../test-kit/database';
import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';
import { Author, Chapter, Recipe, Step, Tip } from '../harness/cookbook';
import { until } from '../harness/until';

const SET = { migrations: 'cookbook' };

describe('opening a file that translates', () => {
	const bed = TestBed.use();
	afterEach(() => {
		Model.$default = null;
	});

	test('the crate tells the page every name, and the languages', async () => {
		const told = (await bed.crate.invoke('plugin:7otion-sqlite|load', {
			path: FILE,
			migrations: 'cookbook',
			mainLanguage: 'en',
			config: null,
		})) as object;

		const texts = (table: string, column: string) => ({
			texts: `_translation_texts_${table}$${column}`,
			shown: `${column}$shown`,
			text: `${column}$text`,
			from: `${column}$from`,
			status: `${column}$status`,
		});
		expect(told).toEqual({
			handle: expect.any(Number),
			path: expect.any(String),
			recorded: [
				'cookbook_authors',
				'cookbook_chapters',
				'cookbook_notes',
				'cookbook_recipes',
				'cookbook_steps',
				'cookbook_taggings',
				'cookbook_tags',
			],
			position: {
				order: expect.any(Number),
				current: 0,
				undoable: false,
				redoable: false,
			},
			translations: {
				languages: {
					table: '_translation_languages',
					id: 'id',
					code: 'code',
					isMain: 'is_main',
					main: 'en',
					all: ['en'],
				},
				columns: {
					language: '$language',
					text: '$text',
					from: '$from',
				},
				tables: {
					cookbook_chapters: {
						versions: '_translation_versions_cookbook_chapters',
						columns: { title: texts('cookbook_chapters', 'title') },
					},
					cookbook_notes: {
						versions: '_translation_versions_cookbook_notes',
						columns: { body: texts('cookbook_notes', 'body') },
					},
					cookbook_recipes: {
						versions: '_translation_versions_cookbook_recipes',
						columns: {
							about: texts('cookbook_recipes', 'about'),
							title: texts('cookbook_recipes', 'title'),
						},
					},
					cookbook_steps: {
						versions: '_translation_versions_cookbook_steps',
						columns: { text: texts('cookbook_steps', 'text') },
					},
					cookbook_tags: {
						versions: '_translation_versions_cookbook_tags',
						columns: { label: texts('cookbook_tags', 'label') },
					},
					cookbook_tips: {
						versions: '_translation_versions_cookbook_tips',
						columns: {
							level: texts('cookbook_tips', 'level'),
							text: texts('cookbook_tips', 'text'),
						},
					},
				},
			},
		});
	});

	test('the main language is null until the file is open, and shows as it opens', async () => {
		const database = bed.database({ ...SET, mainLanguage: 'en' });
		const { languages } = database;
		const shown = new Watch(() => [languages.main, languages.all]);
		expect(shown.last).toEqual([null, []]);

		await database.$ready();
		expect(shown.last).toEqual(['en', ['en']]);
		shown.stop();
		expect(database.history.undoable).toBe(false);
	});

	test('a file keeps the main language it has', async () => {
		const first = bed.database({ ...SET, mainLanguage: 'en' });
		await first.$ready();
		await first.close();

		for (const mainLanguage of ['fr', undefined]) {
			const database = bed.database({ ...SET, mainLanguage });
			await database.$ready();
			expect(database.languages.main).toBe('en');
			expect(database.languages.all).toEqual(['en']);
			await database.close();
		}
	});

	test('a file opened without a main language is given one by a later load, which every page shows', async () => {
		const without = bed.database(SET);
		await without.$ready();
		const shown = new Watch(() => without.languages.main);
		expect(shown.last).toBeNull();
		expect(without.languages.all).toEqual([]);

		await bed.database({ ...SET, mainLanguage: 'en' }).$ready();
		await until(() => shown.last !== null);
		expect(shown.last).toBe('en');
		shown.stop();
	});

	test('an empty main language is refused', () => {
		expect(() => bed.database({ ...SET, mainLanguage: '' })).toThrow(
			OrmError,
		);
	});

	test('a load whose main language SQLite refuses does not keep the file open', async () => {
		const refused = await rejection(
			bed.crate.invoke('plugin:7otion-sqlite|load', {
				path: FILE,
				migrations: 'cookbook',
				mainLanguage: '',
				config: null,
			}),
		);
		expect(refused).toMatchObject({ code: 'check' });

		// An open file refuses another config.
		const database = bed.database({
			...SET,
			mainLanguage: 'en',
			readers: 1,
		});
		await database.$ready();
		expect(database.languages.all).toEqual(['en']);
	});

	test('models of the translated tables connect, and write their base texts', async () => {
		const database = bed.database({ ...SET, mainLanguage: 'en' });
		Model.connect(database);
		await database.languages.add('fr');

		const chapter = await Chapter.create({ title: 'Soups' });
		const author = await Author.create({ name: 'Ann' });
		const recipe = await Recipe.create({
			chapter_id: chapter.id,
			author_id: author.id,
			title: 'Leek soup',
			minutes: 40,
		});
		await Step.create({ recipe_id: recipe.id, text: 'Chop' });
		await Tip.create({ text: 'Taste' });

		await author.load('recipes.steps');
		expect(author.recipes.rows[0]).toBe(recipe);
		expect(recipe.steps.pluck('text')).toEqual(['Chop']);
		expect((await recipe.load('chapter'))?.title).toBe('Soups');
		await chapter.delete();
		expect(await Step.query().count()).toBe(0);
		await database.history.undo();
		expect(await Step.query().pluck('text')).toEqual(['Chop']);
	});

	test('a file that translates nothing ignores the main language', async () => {
		const database = bed.database({
			migrations: 'notes',
			mainLanguage: 'en',
		});
		const { rows } = await database.run(
			new Statement(
				"SELECT name FROM sqlite_schema WHERE name LIKE '%translation%'",
			),
		);
		expect(rows).toEqual([]);
	});
});

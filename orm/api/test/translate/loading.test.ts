import { describe, expect, test } from 'bun:test';

import type { Row } from '../../src/database/statement';
import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { Uuid } from '../../src/schema/uuid';
import { Watch } from '../../test-kit/watch.svelte';
import { Author, Chapter, Recipe } from '../harness/cookbook';
import { refusal, refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';

/** The recipes through SQLite's own table of tables: any view does. */
class Listed extends Model<typeof Listed.schema> {
	static readonly schema = this.define({
		table: 'sqlite_schema',
		columns: { name: Column.text().primary() },
		reads: () => [Recipe],
	});
}

/** A second model of a translated table, extending the first. */
class ShortRecipe extends Recipe {
	get label(): string {
		return `${this.title} (${this.language})`;
	}
}

describe('loading rows in other languages', () => {
	const bed = TranslatedBed.use();

	/** What `run` sent. */
	async function sent(run: () => Promise<unknown>): Promise<string[]> {
		bed.crate.calls.length = 0;
		await run();
		return bed.crate.statements;
	}

	describe('withLanguages', () => {
		test('loads every language of every row, one statement each', async () => {
			await bed.open();
			const [soup, stew] = await bed.recipes('Soup', 'Stew');
			await bed.translate(soup!, 'title', 'fr', 'Soupe');
			await bed.translate(stew!, 'title', 'ar', 'يخنة');

			let recipes: Recipe[] = [];
			const statements = await sent(async () => {
				recipes = await Recipe.query()
					.withLanguages('fr', 'ar')
					.orderBy('id')
					.toArray();
			});

			expect(
				recipes.map(recipe => [
					recipe.title,
					recipe.in('fr').title,
					recipe.in('ar').title,
				]),
			).toEqual([
				['Soup', 'Soupe', 'Soup'],
				['Stew', 'Stew', 'يخنة'],
			]);
			const versions =
				'SELECT * FROM (SELECT * FROM `_translation_versions_cookbook_recipes` ' +
				'WHERE `$language` = ?) AS `cookbook_recipes` WHERE `cookbook_recipes`.`id` IN (?, ?)';
			expect(statements).toEqual([
				'SELECT * FROM `cookbook_recipes` ORDER BY `id` ASC',
				versions,
				versions,
			]);
			expect(bed.crate.calls.at(-1)!.params).toEqual([
				'ar',
				soup!.id,
				stew!.id,
			]);
		});

		test('holds for get, first and a page', async () => {
			await bed.open();
			const [soup, stew] = await bed.recipes('Soup', 'Stew');
			await bed.translate(soup!, 'title', 'fr', 'Soupe');
			await bed.translate(stew!, 'title', 'fr', 'Ragoût');
			const query = Recipe.query().withLanguages('fr').orderBy('id');

			const list = await query.get();
			expect(list.map(row => row.in('fr').title)).toEqual([
				'Soupe',
				'Ragoût',
			]);
			expect((await query.first())!.in('fr').title).toBe('Soupe');
			const { data, total } = await query.paginate(2, 1);
			expect(total).toBe(2);
			expect(data.map(row => row.in('fr').title)).toEqual(['Ragoût']);
		});

		test('goes on through what is added to the query after it, and adds up', async () => {
			await bed.open();
			await bed.recipes('Soup');
			const recipe = await Recipe.query()
				.withLanguages('fr')
				.with('author')
				.withLanguages('ar', 'fr')
				.where('minutes', 40)
				.firstOrFail();
			expect(recipe.author!.name).toBe('Ann');
			expect([
				recipe.in('fr').language,
				recipe.in('ar').language,
			]).toEqual(['fr', 'ar']);
		});

		test('asks nothing more for the main language, or where no row is found', async () => {
			await bed.open();
			const none = Recipe.query().withLanguages('fr');
			expect(await sent(() => none.toArray())).toHaveLength(1);
			await bed.recipes('Soup');
			const main = Recipe.query().withLanguages('en');
			expect(await sent(() => main.toArray())).toHaveLength(1);
		});

		test('opens the file it is first asked of', async () => {
			const database = await bed.open();
			const [soup] = await bed.recipes('Soup');
			await bed.translate(soup!, 'title', 'fr', 'Soupe');
			await database.close();

			bed.connect();
			const found = await Recipe.query().withLanguages('fr').first();
			expect(found!.in('fr').title).toBe('Soupe');
		});

		test('goes into the constraint of a relation', async () => {
			await bed.open();
			const [soup] = await bed.recipes('Soup', 'Stew');
			await bed.translate(soup!, 'title', 'fr', 'Soupe');
			const chapter = await Chapter.query()
				.with({ recipes: query => query.withLanguages('fr') })
				.firstOrFail();
			expect(chapter.recipes.map(row => row.in('fr').title)).toEqual([
				'Soupe',
				'Stew',
			]);
		});

		test('needs the key of the rows', async () => {
			await bed.open();
			await bed.recipes('Soup');
			const query = Recipe.query().select('title').withLanguages('fr');
			expect(await refused(query.toArray())).toContain(
				'selected without id',
			);
		});

		test('refuses a language the file has not, before a row is read', async () => {
			await bed.open();
			const query = Recipe.query().withLanguages('fr', 'de');
			const statements = await sent(async () => {
				for (const work of [
					query.toArray(),
					query.get(),
					query.first(),
				]) {
					const message = await refused(work);
					expect(message).toContain("no language 'de'");
					expect(message).toContain('languages.all');
				}
			});
			expect(statements).toEqual([]);
		});

		test('refuses a file that translates nothing', async () => {
			bed.connect({ migrations: 'notes' });
			expect(
				await refused(Recipe.query().withLanguages('fr').toArray()),
			).toContain('translated()');
		});
	});

	describe('in', () => {
		test('shows the translation, or the base text while there is none', async () => {
			await bed.open();
			const [soup] = await bed.recipes('Soup');
			await bed.translate(soup!, 'about', 'fr', 'À propos');
			await soup!.loadLanguages('fr', 'ar');
			const [french, arabic] = [soup!.in('fr'), soup!.in('ar')];

			expect([french.title, french.about]).toEqual(['Soup', 'À propos']);
			expect([arabic.title, arabic.about]).toEqual([
				'Soup',
				'About Soup',
			]);
			expect(french.toObject()).toEqual({
				...soup!.toObject(),
				about: 'À propos',
			});
			expect(JSON.parse(JSON.stringify(french))).toEqual(
				french.toObject(),
			);
		});

		test('shows null where the base text is', async () => {
			await bed.open();
			const [soup] = await bed.recipes('Soup');
			await soup!.update({ about: null });
			await soup!.loadLanguages('fr');
			expect(soup!.in('fr').about).toBeNull();
		});

		test('gives the row itself for the main language, loaded or not', async () => {
			await bed.open();
			const [soup] = await bed.recipes('Soup');
			expect(soup!.in('en')).toBe(soup!);
			await soup!.loadLanguages('en', 'fr');
			expect(soup!.in('en')).toBe(soup!);
			expect(soup!.in('fr').in('fr')).toBe(soup!.in('fr'));
			expect([soup!.language, soup!.in('fr').language]).toEqual([
				'en',
				'fr',
			]);
		});

		test('gives one object per row and language, whoever loads it', async () => {
			await bed.open();
			const [soup] = await bed.recipes('Soup');
			await soup!.loadLanguages('fr');
			const french = soup!.in('fr');
			await bed.translate(soup!, 'title', 'fr', 'Soupe');

			const [again] = await Recipe.query().withLanguages('fr').toArray();
			expect(again).toBe(soup!);
			expect(again!.in('fr')).toBe(french);
			expect(french.title).toBe('Soupe');
			await soup!.loadLanguages('fr');
			expect(soup!.in('fr')).toBe(french);
			expect(french).toBeInstanceOf(Recipe);
		});

		test('says how to load a language that was not', async () => {
			await bed.open();
			const [soup] = await bed.recipes('Soup');
			const message = refusal(() => soup!.in('fr'));
			expect(message).toContain("withLanguages('fr')");
			expect(message).toContain("loadLanguages('fr')");
			expect(refusal(() => soup!.in('de'))).toContain("no language 'de'");
			await soup!.loadLanguages('fr');
			expect(refusal(() => soup!.in('fr').in('ar'))).toContain(
				'Ask the row',
			);
		});

		test('is asked again by what read it, once the language is loaded', async () => {
			await bed.open();
			const [soup] = await bed.recipes('Soup');
			await bed.translate(soup!, 'title', 'fr', 'Soupe');
			const shown = new Watch(() => {
				try {
					return soup!.in('fr').title;
				} catch {
					return null;
				}
			});
			await soup!.loadLanguages('fr');
			expect(shown.seen).toEqual([null, 'Soupe']);
			shown.stop();
		});
	});

	describe('a model', () => {
		test('without translated columns has versions, read from its table', async () => {
			await bed.open();
			await bed.recipes('Soup');
			const author = await Author.query().firstOrFail();
			const statements = await sent(() => author.loadLanguages('fr'));

			const french = author.in('fr');
			expect(french).not.toBe(author);
			expect([french.name, french.language]).toEqual(['Ann', 'fr']);
			expect(statements).toEqual([
				'SELECT * FROM `cookbook_authors` WHERE `cookbook_authors`.`id` IN (?)',
			]);
			await author.update({ name: 'Bea' });
			expect(french.name).toBe('Bea');
		});

		test('over a view has none', async () => {
			await bed.open();
			expect(
				await refused(Listed.query().withLanguages('fr').toArray()),
			).toContain('read from a view');
			const row = await Listed.query().firstOrFail();
			expect(await refused(row.loadLanguages('fr'))).toContain(
				'read from a view',
			);
			expect(row.in('en')).toBe(row);
		});

		test('that extends another has its own, with what it adds', async () => {
			await bed.open();
			const [soup] = await bed.recipes('Soup');
			await bed.translate(soup!, 'title', 'fr', 'Soupe');
			const short = await ShortRecipe.findOrFail(soup!.id);
			await short.loadLanguages('fr');
			await soup!.loadLanguages('fr');

			expect(short.in('fr').label).toBe('Soupe (fr)');
			expect(short.in('fr')).toBeInstanceOf(ShortRecipe);
			expect(short.in('fr') === soup!.in('fr')).toBe(false);
		});

		test('that calls its table by another case is translated all the same', async () => {
			class Loud extends Model<typeof Loud.schema> {
				static readonly schema = this.define({
					table: 'COOKBOOK_STEPS',
					columns: {
						id: Column.integer().primary().generated(),
						recipe_id: Column.integer(),
						text: Column.text(),
					},
				});
			}
			await bed.open();
			const [soup] = await bed.recipes('Soup');
			await bed.told(
				`INSERT INTO cookbook_steps (id, recipe_id, text) VALUES (1, ${soup!.id}, 'Chop')`,
				"INSERT INTO \"_translation_texts_cookbook_steps$text\" VALUES (1, 'fr', 'Couper', 'Chop')",
			);
			const step = await Loud.query().withLanguages('fr').firstOrFail();
			expect(step.in('fr').text).toBe('Couper');
		});
	});

	describe('loadLanguages', () => {
		test('refuses a row that is not saved, and one that is gone', async () => {
			await bed.open();
			expect(await refused(new Recipe().loadLanguages('fr'))).toContain(
				'not in the database',
			);
			const [soup] = await bed.recipes('Soup');
			await bed.told(
				`DELETE FROM cookbook_recipes WHERE id = ${soup!.id}`,
			);
			soup!.$stands(true);
			expect(await refused(soup!.loadLanguages('fr'))).toContain(
				'no longer exists',
			);
		});

		test('of several rows at once gives each its own', async () => {
			await bed.open();
			const recipes = await bed.recipes('Soup', 'Stew', 'Broth');
			await Promise.all(
				recipes.map(recipe => recipe.loadLanguages('fr', 'ar')),
			);
			expect(recipes.map(recipe => recipe.in('fr').title)).toEqual([
				'Soup',
				'Stew',
				'Broth',
			]);
		});
	});

	describe('refresh', () => {
		test('reads the loaded versions again too', async () => {
			await bed.open();
			const [soup] = await bed.recipes('Soup');
			await soup!.loadLanguages('fr');
			const french = soup!.in('fr');
			await bed.translate(soup!, 'title', 'fr', 'Soupe');
			await soup!.refresh();
			expect(soup!.in('fr')).toBe(french);
			expect(french.title).toBe('Soupe');

			await bed.translate(soup!, 'title', 'fr', 'Potage');
			await french.refresh();
			expect(french.title).toBe('Potage');
		});
	});

	test('a version has no relations', async () => {
		const { french } = await bed.soup();
		for (const message of [
			refusal(() => french.steps),
			await refused(french.load('chapter')),
			await refused(french.sync('steps', [])),
		]) {
			expect(message).toContain('Recipe (fr)');
			expect(message).toContain('the row it is a version of');
		}
	});

	test('a file opened next has versions of its own', async () => {
		await bed.open();
		const [soup] = await bed.recipes('Soup');
		await soup!.loadLanguages('fr');
		const french = soup!.in('fr');

		const other = bed.connect({ path: 'other.sqlite' });
		await other.languages.add('fr');
		const [stew] = await bed.recipes('Stew');
		await stew!.loadLanguages('fr');
		expect(stew!.in('fr').title).toBe('Stew');
		expect(stew!.in('fr').constructor).not.toBe(french.constructor);
		expect(french.title).toBe('Soup');
		expect(await refused(french.refresh())).toContain(
			'no longer connected',
		);
	});

	test('a uuid key finds its version too', async () => {
		await bed.open();
		await bed.recipes('Soup');
		const chapter = await Chapter.query().withLanguages('fr').firstOrFail();
		expect(Uuid.is(chapter.in('fr').id)).toBe(true);
		const rows: Row[] = [chapter.in('fr').toObject() as Row];
		expect(rows).toEqual([{ id: chapter.id, title: 'Soups' }]);
	});
});

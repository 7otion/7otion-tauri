import { describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import { Model } from '../../src/model/model';
import type { ModelClass } from '../../src/model/types';
import { Query } from '../../src/store/query.svelte';
import { mounted, State, Watch } from '../../test-kit/watch.svelte';
import { Author, Chapter, Recipe } from '../harness/cookbook';
import { TranslatedBed } from '../harness/translated';
import { until } from '../harness/until';

const VERSIONS = '_translation_versions_cookbook_recipes';

describe('versions in what follows the database', () => {
	const bed = TranslatedBed.use();

	/** How many times recipes were read in another language since the calls were last cleared. */
	const reads = () =>
		bed.crate.statements.filter(sql => sql.includes(VERSIONS)).length;

	/** A recipe with its French at hand. */
	async function open(): Promise<{
		database: Database;
		soup: Recipe;
		french: Recipe;
	}> {
		const database = await bed.open();
		const [soup] = (await bed.recipes('Soup')) as [Recipe];
		await soup.loadLanguages('fr');
		return { database, soup, french: soup.in('fr') };
	}

	const versionClassOf = (version: Recipe) =>
		version.constructor as unknown as ModelClass<Recipe>;

	describe('with the live values of its class', () => {
		test('a new row under a deleted one’s key joins as itself', async () => {
			const { soup, french } = await open();
			const { id, chapter_id } = soup;
			const list = await versionClassOf(french).query().get();
			await soup.delete();
			expect(list.length).toBe(0);
			await Recipe.create({ id, chapter_id, title: 'Stew', minutes: 1 });
			expect(list.map(({ title }) => title)).toEqual(['Stew']);
			expect(list.first).not.toBe(french);
			expect(french.exists).toBe(false);
		});

		test('a row created and changed in one commit joins once', async () => {
			const { database, soup, french } = await open();
			const list = await versionClassOf(french).query().get();
			await database.transaction(async tx => {
				const stew = await Recipe.create(
					{ chapter_id: soup.chapter_id, title: 'Stew', minutes: 1 },
					tx,
				);
				await stew.update({ title: 'Ragout' }, tx);
			});
			expect(list.map(({ title }) => title)).toEqual(['Soup', 'Ragout']);
		});

		test('a list by title follows one read again for another column', async () => {
			const { soup, french } = await open();
			await bed.recipes('Sorbet');
			const list = await versionClassOf(french)
				.query()
				.orderBy('title')
				.get();
			await Model.database.run(
				new Statement(
					`UPDATE cookbook_recipes SET title = 'Broth' WHERE id = ${soup.id}`,
				),
			);
			await soup.update({ minutes: 5 });
			expect(list.map(({ title }) => title)).toEqual(['Broth', 'Sorbet']);
		});

		test('a condition compares the text shown, an empty one too', async () => {
			const { soup, french } = await open();
			await soup.update({ about: '' });
			const found = await versionClassOf(french)
				.query()
				.where('about', '')
				.get();
			expect(found.rows).toEqual([french]);
			await french.update({ about: 'Au sujet' });
			expect(found.length).toBe(0);
			await french.update({ about: null });
			expect(found.rows).toEqual([french]);
		});

		test('a list and a count follow the rows and their texts', async () => {
			const { soup, french } = await open();
			const query = versionClassOf(french)
				.query()
				.where('title', 'Soupe');
			const list = await query.get();
			const count = await query.liveCount();
			const all = await versionClassOf(french).query().get();
			expect([list.length, count.current, all.length]).toEqual([0, 0, 1]);

			await bed.told(TranslatedBed.insert(soup, 'title', 'fr', 'Soupe'));
			await until(() => count.current === 1 && list.length === 1);
			expect(list.rows).toEqual([french]);
			expect(count.current).toBe(1);

			const [stew] = await bed.recipes('Soupe');
			expect([list.length, count.current, all.length]).toEqual([2, 2, 2]);
			await stew!.delete();
			expect([list.length, count.current, all.length]).toEqual([1, 1, 1]);
			await soup.update({ title: 'Broth' });
			expect([list.length, count.current]).toEqual([1, 1]);
		});
	});

	describe('beside a list', () => {
		test('a row created later joins with its languages loaded', async () => {
			await bed.open();
			await bed.recipes('Soup');
			const list = await Recipe.query()
				.withLanguages('fr')
				.orderBy('title')
				.get();
			const shown = new Watch(() => list.map(row => row.in('fr').title));
			bed.crate.calls.length = 0;
			await bed.recipes('Broth');
			expect(shown.seen).toEqual([['Soup'], ['Broth', 'Soup']]);
			expect(reads()).toBe(1);

			await list.first!.update({ title: 'Stock' });
			expect(shown.last).toEqual(['Soup', 'Stock']);
			shown.stop();
		});

		test('with a limit too, where it is read again whole', async () => {
			await bed.open();
			await bed.recipes('Soup', 'Stew');
			const list = await Recipe.query()
				.withLanguages('fr')
				.orderBy('title')
				.limit(2)
				.get();
			const [broth] = await bed.recipes('Broth');
			// Of the rows it holds, those with their French keep it.
			const asked = bed.crate.calls.filter(call =>
				call.sql?.includes(VERSIONS),
			);
			expect(asked.at(-1)!.params).toEqual(['fr', broth!.id]);
			expect(list.map(row => row.in('fr').title)).toEqual([
				'Broth',
				'Soup',
			]);
		});

		test('a relation loaded with languages has them for a row that joins it', async () => {
			await bed.open();
			await bed.recipes('Soup');
			const chapter = await Chapter.query()
				.with({ recipes: query => query.withLanguages('fr') })
				.firstOrFail();
			await Recipe.create({
				chapter_id: chapter.id,
				title: 'Stew',
				minutes: 1,
			});
			expect(chapter.recipes.map(row => row.in('fr').title)).toEqual([
				'Soup',
				'Stew',
			]);
		});

		test('a row undo brings back is in it with the version it had', async () => {
			const database = await bed.open();
			const [soup] = (await bed.recipes('Soup')) as [Recipe];
			await bed.translate(soup, 'title', 'fr', 'Soupe');
			const list = await Recipe.query().withLanguages('fr').get();
			const french = soup.in('fr');
			await soup.delete();
			await database.history.undo();
			expect(list.map(row => row.in('fr'))).toEqual([french]);
			expect([french.title, french.exists]).toEqual(['Soupe', true]);
		});

		test('one whose language was removed goes on without it', async () => {
			const database = await bed.open();
			await bed.recipes('Soup');
			const list = await Recipe.query().withLanguages('fr').get();
			const chapter = await Chapter.query()
				.with({ recipes: query => query.withLanguages('fr') })
				.firstOrFail();
			const authors = await Author.query().withLanguages('fr').get();
			await database.languages.remove('fr');
			await Recipe.create({
				chapter_id: chapter.id,
				title: 'Stew',
				minutes: 1,
			});
			expect([list.length, chapter.recipes.length]).toEqual([2, 2]);
			const bea = await Author.create({ name: 'Bea' });
			expect(authors.last).toBe(bea);
			expect(() => bea.in('fr')).toThrow("no language 'fr'");
		});
	});

	test('a query of the page reads again when it asks for another language', async () => {
		await bed.open();
		await bed.recipes('Soup');
		const language = new State('fr');
		const { made: query, unmount } = mounted(
			() => new Query(() => Recipe.query().withLanguages(language.value)),
		);
		await query.settled();
		expect(query.collection.first!.in('fr').language).toBe('fr');
		language.value = 'ar';
		flushSync();
		await query.settled();
		expect(query.collection.first!.in('ar').language).toBe('ar');
		unmount();
	});
});

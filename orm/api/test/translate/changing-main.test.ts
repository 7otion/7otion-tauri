import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Model } from '../../src/model/model';
import { Query } from '../../src/store/query.svelte';
import { rejection } from '../../test-kit/rejection';
import { mounted, Watch } from '../../test-kit/watch.svelte';
import { Author, Chapter, Recipe } from '../harness/cookbook';
import { refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';
import { until } from '../harness/until';

describe('changing the main language', () => {
	const bed = TranslatedBed.use();
	const watches: Watch<unknown>[] = [];
	afterEach(() => {
		for (const made of watches.splice(0)) made.stop();
	});

	function watch<T>(read: () => T): Watch<T> {
		const watching = new Watch(read);
		watches.push(watching);
		return watching;
	}

	interface Opened {
		database: Database;
		soup: Recipe;
		stew: Recipe;
		french: Recipe;
		arabic: Recipe;
	}

	/** Two recipes and their chapter, wholly in French, and the soup's title in Arabic too. */
	async function open(): Promise<Opened> {
		const database = await bed.open();
		const [soup, stew] = (await bed.recipes('Soup', 'Stew')) as [
			Recipe,
			Recipe,
		];
		const chapter = await Chapter.query().withLanguages('fr').firstOrFail();
		await chapter.in('fr').update({ title: 'Soupes' });
		await soup.loadLanguages('fr', 'ar');
		await stew.loadLanguages('fr');
		const [french, arabic] = [soup.in('fr'), soup.in('ar')];
		await french.update({ title: 'Soupe', about: 'De la soupe' });
		await stew.in('fr').update({ title: 'Ragoût', about: 'Du ragoût' });
		await arabic.update({ title: 'حساء' });
		return { database, soup, stew, french, arabic };
	}

	test('is refused for a language that lacks a text, naming it', async () => {
		const { database, soup, french } = await open();
		await french.clear('about');
		const error = await rejection(database.languages.changeMain('fr'));
		expect(error.message).toContain(
			`1 have none: cookbook_recipes ${soup.id} about`,
		);
		expect(database.languages.main).toBe('en');
		expect(soup.title).toBe('Soup');
	});

	test('is refused for the main language and one the file has not', async () => {
		const { database } = await open();
		const { languages } = database;
		expect(await refused(languages.changeMain('en'))).toContain(
			"'en' is the main language",
		);
		expect(await refused(languages.changeMain('de'))).toContain(
			"no language 'de'",
		);
	});

	test('is refused while a translated row or a version has an unsaved edit', async () => {
		const { database, soup, french } = await open();
		const { languages } = database;
		soup.draft().minutes = 5;
		expect(await refused(languages.changeMain('fr'))).toContain(
			'1 of Recipe have',
		);
		soup.discard();
		french.draft().title = 'Potage';
		expect(await refused(languages.changeMain('fr'))).toContain(
			'Recipe (fr)',
		);
		french.discard();
		const author = await Author.query().firstOrFail();
		author.draft().name = 'Bea';
		await languages.changeMain('fr');
		expect(languages.main).toBe('fr');
	});

	test('shows on the rows held, and undo brings it back', async () => {
		const { database, soup, french, arabic } = await open();
		const { languages, history } = database;
		const list = await Recipe.query().orderBy('title').get();
		const shown = watch(() => [
			languages.main,
			soup.language,
			soup.title,
			arabic.madeFrom('title'),
			list.map(({ title }) => title).join(),
		]);
		const before = shown.last;
		await languages.changeMain('fr');
		const after = ['fr', 'fr', 'Soupe', 'Soupe', 'Ragoût,Soupe'];
		expect(shown.last).toEqual(after);
		expect(languages.all).toEqual(['fr', 'en', 'ar']);
		expect(soup.in('fr')).toBe(soup);
		expect(french.exists).toBe(false);
		expect(arabic.translationStatus('title')).toBe('current');
		await soup.loadLanguages('en');
		const english = soup.in('en');
		expect([
			english.title,
			english.madeFrom('title'),
			english.translationStatus('title'),
		]).toEqual(['Soup', 'Soupe', 'current']);

		await soup.update({ title: 'Potage' });
		expect(english.translationStatus('title')).toBe('outdated');
		await history.undo();
		await history.undo();
		expect(shown.last).toEqual(before);
		expect([soup.in('en'), soup.in('fr')]).toEqual([soup, french]);
		expect([french.exists, english.exists]).toEqual([true, false]);
		expect(french.title).toBe('Soupe');
		await history.redo();
		expect(shown.last).toEqual(after);
	});

	test('a query built before it reads the right rows after', async () => {
		const { database, soup, french } = await open();
		const inFrench = Recipe.query().in('fr').orderBy('title');
		const inEnglish = Recipe.query().in('en').orderBy('title');
		expect((await inFrench.toArray())[1]).toBe(french);
		await database.languages.changeMain('fr');
		expect((await inFrench.toArray())[1]).toBe(soup);
		const [english] = await inEnglish.toArray();
		expect([english!.title, english!.language]).toEqual(['Soup', 'en']);
	});

	test('a query of a store runs again by itself', async () => {
		const { database, soup, french } = await open();
		const { languages } = database;
		const { made, unmount } = mounted(() => ({
			french: new Query(() =>
				Recipe.query().in('fr').where('title', 'Soupe'),
			),
			own: new Query(() =>
				Recipe.query()
					.in(languages.main ?? 'en')
					.orderBy('title'),
			),
			english: new Query(() =>
				Recipe.query().in('en').where('title', 'Soup'),
			),
		}));
		const settle = async () => {
			for (const query of Object.values(made)) await query.settled();
			return [
				made.french.first,
				made.own.rows.at(-1)!.title,
				made.english.first!.language,
			];
		};
		expect(await settle()).toEqual([french, 'Stew', 'en']);
		await languages.changeMain('fr');
		expect(await settle()).toEqual([soup, 'Soupe', 'en']);
		expect(made.english.first).not.toBe(soup);
		await made.french.first!.update({ title: 'Potage' });
		expect(made.french.rows).toEqual([]);
		await database.history.undo();
		await database.history.undo();
		expect(await settle()).toEqual([french, 'Stew', 'en']);
		expect(made.english.first).toBe(soup);
		unmount();
	});

	test('another page is told, and shows it', async () => {
		const { soup, french } = await open();
		const other = bed.bed.database({ migrations: 'cookbook' });
		await other.languages.changeMain('fr');
		const { languages } = Model.database;
		await until(() => languages.main === 'fr' && soup.title === 'Soupe');
		expect([languages.main, soup.title]).toEqual(['fr', 'Soupe']);
		expect(soup.in('fr')).toBe(soup);
		expect(french.exists).toBe(false);
	});
});

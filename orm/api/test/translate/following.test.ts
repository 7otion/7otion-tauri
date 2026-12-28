import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { AfterCommitError } from '../../src/errors';
import { Model } from '../../src/model/model';
import { VersionClasses } from '../../src/translate/version-classes';
import { rejection } from '../../test-kit/rejection';
import { reported } from '../../test-kit/unawaited';
import { Watch } from '../../test-kit/watch.svelte';
import { Author, Chapter, Recipe, Tip } from '../harness/cookbook';
import { COLLECTING_MS, collected } from '../harness/collected';
import { LateAnswers } from '../harness/late-answers';
import { TranslatedBed } from '../harness/translated';
import { until } from '../harness/until';

const VERSIONS = '_translation_versions_cookbook_recipes';

describe('a version of a row', () => {
	const bed = TranslatedBed.use();
	const late = LateAnswers.use(() => bed.crate);
	const errors = reported();
	const watches: Watch<unknown>[] = [];
	afterEach(() => {
		for (const made of watches.splice(0)) made.stop();
		expect(errors).toEqual([]);
	});

	function watch<T>(read: () => T): Watch<T> {
		const made = new Watch(read);
		watches.push(made);
		return made;
	}

	/** How many times recipes were read in another language since the calls were last cleared. */
	const reads = () =>
		bed.crate.statements.filter(sql => sql.includes(VERSIONS)).length;

	/** The titles an effect showed, each once until the next: the first write of a column runs what reads another again. */
	const titlesOf = (shown: Watch<[title: string, exists: boolean]>) =>
		shown.seen
			.map(([title]) => title)
			.filter((title, at, titles) => title !== titles[at - 1]);

	/** A recipe with its French at hand, and what an effect shows of that. */
	async function open(translation?: string): Promise<{
		database: Database;
		soup: Recipe;
		french: Recipe;
		shown: Watch<[title: string, exists: boolean]>;
	}> {
		const database = await bed.open();
		const [soup] = (await bed.recipes('Soup')) as [Recipe];
		if (translation) await bed.translate(soup, 'title', 'fr', translation);
		await soup.loadLanguages('fr');
		return {
			database,
			soup,
			french: soup.in('fr'),
			shown: watch(() => [soup.in('fr').title, soup.in('fr').exists]),
		};
	}

	describe('follows a write of the page', () => {
		test('to the base text, where it has none of its own', async () => {
			const { soup, french, shown } = await open();
			bed.crate.calls.length = 0;
			await soup.update({ title: 'Broth' });
			expect(soup.in('fr')).toBe(french);
			expect(shown.seen).toEqual([
				['Soup', true],
				['Broth', true],
			]);
			expect(reads()).toBe(1);
		});

		test('and stays as it is where it is translated', async () => {
			const { soup, french, shown } = await open('Soupe');
			await soup.update({ title: 'Broth' });
			expect(french.title).toBe('Soupe');
			expect(titlesOf(shown)).toEqual(['Soupe']);
			expect(french.$attributes.get('title$status')).toBe('outdated');
		});

		test('to a column that is not translated', async () => {
			const { soup, french } = await open('Soupe');
			const minutes = watch(() => soup.in('fr').minutes);
			await soup.update({ minutes: 50 });
			expect(french.minutes).toBe(50);
			expect(minutes.seen).toEqual([40, 50]);
		});

		test('at once with the row itself', async () => {
			const { soup } = await open();
			const both = watch(() => [soup.title, soup.in('fr').title]);
			await soup.update({ title: 'Broth' });
			expect(both.seen).toEqual([
				['Soup', 'Soup'],
				['Broth', 'Broth'],
			]);
		});

		test('of many rows, in one statement', async () => {
			await bed.open();
			await bed.recipes('Soup', 'Stew', 'Broth');
			const recipes = await Recipe.query().withLanguages('fr').toArray();
			bed.crate.calls.length = 0;
			await Recipe.query().update({ title: 'Same' });
			expect(recipes.map(row => row.in('fr').title)).toEqual([
				'Same',
				'Same',
				'Same',
			]);
			expect(reads()).toBe(1);
		});

		test('that another model of the table makes', async () => {
			class Plain extends Recipe {}
			const { soup, french } = await open();
			const plain = await Plain.findOrFail(soup.id);
			await plain.update({ title: 'Broth' });
			expect(french.title).toBe('Broth');
		});

		test('that deletes the row, and one that saves it again', async () => {
			const { soup, french, shown } = await open('Soupe');
			await soup.delete();
			expect(soup.in('fr')).toBe(french);
			expect(shown.last).toEqual(['Soupe', false]);

			await soup.save();
			expect(soup.in('fr')).toBe(french);
			expect(shown.last).toEqual(['Soup', true]);
		});

		test('that gives the row another key', async () => {
			const { soup, french } = await open('Soupe');
			await soup.update({ id: 50, title: 'Broth' });
			expect([french.id, french.title]).toEqual([50, 'Soupe']);
			const found = await Recipe.query().withLanguages('fr').first();
			expect(found!.in('fr')).toBe(french);
			await soup.update({ minutes: 1 });
			expect(french.minutes).toBe(1);
		});

		test('and is another object for a new row that takes a deleted one’s key', async () => {
			const { soup, french } = await open('Soupe');
			const { id, chapter_id } = soup;
			await soup.delete();
			const stew = await Recipe.create({
				id,
				chapter_id,
				title: 'Stew',
				minutes: 1,
			});
			await stew.loadLanguages('fr');
			expect(stew.in('fr')).not.toBe(french);
			expect([stew.in('fr').title, french.exists]).toEqual([
				'Stew',
				false,
			]);
		});
	});

	describe('beside a transaction', () => {
		test('shows nothing of it before the commit, and all of it after', async () => {
			const { database, soup, french, shown } = await open();
			bed.crate.calls.length = 0;
			await database.transaction(async tx => {
				await soup.update({ title: 'Broth' }, tx);
				await soup.update({ title: 'Stock', minutes: 5 }, tx);
				expect(french.title).toBe('Soup');
				expect(shown.seen).toHaveLength(1);
			});
			expect(french.minutes).toBe(5);
			expect(shown.seen).toEqual([
				['Soup', true],
				['Stock', true],
			]);
			expect(reads()).toBe(1);
		});

		test('follows what it wrote through instances of its own', async () => {
			const { database, soup, shown } = await open();
			await database.transaction(async tx => {
				const own = await Recipe.findOrFail(soup.id, tx);
				await own.update({ title: 'Broth' }, tx);
			});
			expect(shown.last).toEqual(['Broth', true]);
		});

		test('shows nothing of one that rolls back', async () => {
			const { database, soup, shown } = await open();
			bed.crate.calls.length = 0;
			await rejection(
				database.transaction(async tx => {
					await soup.update({ title: 'Broth' }, tx);
					await soup.delete(tx);
					throw new Error('stop');
				}),
			);
			expect(shown.seen).toEqual([['Soup', true]]);
			expect(reads()).toBe(0);
		});

		test('goes by what came last to a row deleted and saved again in one', async () => {
			const { database, soup, french, shown } = await open('Soupe');
			await database.transaction(async tx => {
				await soup.delete(tx);
				soup.draft().title = 'Broth';
				await soup.save(tx);
			});
			expect(soup.in('fr')).toBe(french);
			expect(shown.last).toEqual(['Broth', true]);
		});

		test('two rows that swap keys in one keep their versions', async () => {
			const database = await bed.open();
			const [soup, stew] = (await bed.recipes('Soup', 'Stew')) as [
				Recipe,
				Recipe,
			];
			await soup.loadLanguages('fr');
			await stew.loadLanguages('fr');
			const versions = [soup.in('fr'), stew.in('fr')];
			const [first, second] = [soup.id, stew.id];
			await database.transaction(async tx => {
				await soup.update({ id: 99 }, tx);
				await stew.update({ id: first }, tx);
				await soup.update({ id: second }, tx);
			});
			expect([soup.in('fr'), stew.in('fr')]).toEqual(versions);
			expect(versions.map(({ id, title }) => [id, title])).toEqual([
				[second, 'Soup'],
				[first, 'Stew'],
			]);
			await stew.update({ title: 'Ragout' });
			expect(versions.map(({ title }) => title)).toEqual([
				'Soup',
				'Ragout',
			]);
		});
	});

	describe('follows the history', () => {
		test('of the base text', async () => {
			const { database, soup, shown } = await open();
			await soup.update({ title: 'Broth' });
			await database.history.undo();
			expect(shown.last).toEqual(['Soup', true]);
			await database.history.redo();
			expect(shown.last).toEqual(['Broth', true]);
			expect(shown.seen).toHaveLength(4);
		});

		test('of the row, which brings back the object it was', async () => {
			const { database, soup, french, shown } = await open('Soupe');
			await soup.delete();
			expect(shown.last).toEqual(['Soupe', false]);
			await database.history.undo();
			expect(soup.in('fr')).toBe(french);
			expect(shown.last).toEqual(['Soupe', true]);
			expect(
				(await Recipe.query().withLanguages('fr').first())!.in('fr'),
			).toBe(french);

			await database.history.redo();
			expect(shown.last).toEqual(['Soupe', false]);
		});

		test('of a language that is removed, as of the row', async () => {
			const { database, soup, french, shown } = await open('Soupe');
			const author = await Author.query()
				.withLanguages('fr')
				.firstOrFail();
			await database.languages.remove('fr');
			expect(shown.last).toEqual(['Soupe', false]);
			expect(author.in('fr').exists).toBe(false);
			await soup.update({ title: 'Broth' });
			await author.update({ name: 'Bea' });
			expect([french.exists, author.in('fr').exists]).toEqual([
				false,
				false,
			]);

			await database.history.undo();
			await database.history.undo();
			await database.history.undo();
			expect(database.languages.all).toEqual(['en', 'fr', 'ar']);
			expect(soup.in('fr')).toBe(french);
			expect(shown.last).toEqual(['Soupe', true]);
			expect(author.in('fr').exists).toBe(true);
			await database.history.redo();
			expect(shown.last).toEqual(['Soupe', false]);
		});

		test('and comes back untranslated with a language that is added again', async () => {
			const { database, soup, shown } = await open('Soupe');
			await database.languages.remove('fr');
			await soup.update({ title: 'Broth' });
			await database.languages.add('fr');
			expect(shown.last).toEqual(['Broth', true]);
		});
	});

	describe('follows a write made elsewhere', () => {
		test('of its translation, and the undo of that', async () => {
			const { database, soup, french, shown } = await open();
			await soup.loadLanguages('ar');
			bed.crate.calls.length = 0;
			await bed.told(TranslatedBed.insert(soup, 'title', 'fr', 'Soupe'));
			await until(() => shown.last[0] === 'Soupe');
			expect(french.$attributes.get('title$status')).toBe('current');
			// The Arabic shows what it did.
			expect(reads()).toBe(1);

			await database.history.undo();
			await database.history.redo();
			expect(titlesOf(shown)).toEqual(['Soup', 'Soupe', 'Soup', 'Soupe']);
		});

		test('of a translation in a table that is not recorded', async () => {
			await bed.open();
			const tip = await Tip.create({ text: 'Taste' });
			await tip.loadLanguages('fr');
			await bed.told(TranslatedBed.insert(tip, 'text', 'fr', 'Goûter'));
			await until(() => tip.in('fr').text === 'Goûter');
			expect(tip.in('fr').text).toBe('Goûter');
		});

		test('of the row, its translations with it', async () => {
			const { soup, shown } = await open('Soupe');
			const minutes = watch(() => soup.in('fr').minutes);
			await bed.told(
				`UPDATE cookbook_recipes SET title = 'Broth', minutes = 7 WHERE id = ${soup.id}`,
			);
			await until(() => minutes.last === 7);
			expect(titlesOf(shown)).toEqual(['Soupe']);
			await bed.told(
				`DELETE FROM cookbook_recipes WHERE id = ${soup.id}`,
			);
			await until(() => !shown.last[1]);
			expect(shown.last).toEqual(['Soupe', false]);
		});
	});

	describe('is read only while someone has a use for it', () => {
		test('a row whose French was not loaded asks for none', async () => {
			await bed.open();
			const [soup, stew] = (await bed.recipes('Soup', 'Stew')) as [
				Recipe,
				Recipe,
			];
			await soup.loadLanguages('fr');
			bed.crate.calls.length = 0;
			await stew.update({ title: 'Ragout' });
			await stew.delete();
			expect(reads()).toBe(0);
			await soup.update({ title: 'Broth' });
			expect(reads()).toBe(1);
		});

		test(
			'one nobody holds any more asks for none',
			async () => {
				await bed.open();
				const gone = await (async () => {
					const [soup] = (await bed.recipes('Soup')) as [Recipe];
					await soup.loadLanguages('fr');
					await soup.update({ title: 'Broth' });
					return [new WeakRef(soup), new WeakRef(soup.in('fr'))];
				})();
				expect(reads()).toBe(2);
				await collected(gone);
				bed.crate.calls.length = 0;
				const soup = await Recipe.query().firstOrFail();
				await soup.update({ title: 'Stock' });
				expect(reads()).toBe(0);
			},
			COLLECTING_MS,
		);

		test(
			'a version lives as long as its row is held',
			async () => {
				await bed.open();
				const [soup] = (await bed.recipes('Soup')) as [Recipe];
				await soup.loadLanguages('fr');
				// Another row's French, held by nobody, goes in the same collections.
				const gone = await (async () => {
					const [stew] = (await bed.recipes('Stew')) as [Recipe];
					await stew.loadLanguages('fr');
					return [new WeakRef(stew.in('fr'))];
				})();
				await collected(gone);
				await soup.update({ title: 'Broth' });
				expect(soup.in('fr').title).toBe('Broth');
			},
			COLLECTING_MS,
		);
	});

	describe('read while the row changes', () => {
		test('a load from before a write shows what the write made', async () => {
			await bed.open();
			const [soup] = (await bed.recipes('Soup')) as [Recipe];
			const answer = late.keep('SELECT * FROM (SELECT');
			const loading = soup.loadLanguages('fr');
			await answer.given;
			await soup.update({ title: 'Broth' });
			answer.release();
			await loading;
			expect(soup.in('fr').title).toBe('Broth');
		});

		test('nor does one put back what the version was shown since', async () => {
			const { soup, french, shown } = await open();
			const answer = late.keep('SELECT * FROM (SELECT');
			const loading = soup.loadLanguages('fr');
			await answer.given;
			await soup.update({ title: 'Broth' });
			answer.release();
			await loading;
			expect(french.title).toBe('Broth');
			expect(titlesOf(shown)).toEqual(['Soup', 'Broth']);
		});

		test('a load from before a translation Rust writes shows it', async () => {
			await bed.open();
			const [soup] = (await bed.recipes('Soup')) as [Recipe];
			const answer = late.keep('SELECT * FROM (SELECT');
			const loading = soup.loadLanguages('fr');
			await answer.given;
			const classes = VersionClasses.of(Model.database);
			const before = classes.changesOf('cookbook_recipes');
			await bed.told(TranslatedBed.insert(soup, 'title', 'fr', 'Soupe'));
			await until(() => classes.changesOf('cookbook_recipes') > before);
			answer.release();
			await loading;
			expect(soup.in('fr').title).toBe('Soupe');
		});

		test('a load answered before the commit is put right follows it', async () => {
			await bed.open();
			const [soup] = (await bed.recipes('Soup')) as [Recipe];
			const answer = late.keep('UPDATE');
			const saving = soup.update({ title: 'Broth' });
			await answer.given;
			await soup.loadLanguages('fr');
			expect(soup.title).toBe('Soup');
			answer.release();
			await saving;
			expect([soup.title, soup.in('fr').title]).toEqual([
				'Broth',
				'Broth',
			]);
		});

		test('a list read while a write lands has the row’s French as it is', async () => {
			await bed.open();
			const [soup] = (await bed.recipes('Soup')) as [Recipe];
			const answer = late.keep('SELECT * FROM (SELECT');
			const reading = Recipe.query().withLanguages('fr').get();
			await answer.given;
			const saving = soup.update({ title: 'Broth' });
			await until(() => soup.title === 'Broth');
			answer.release();
			const [list] = await Promise.all([reading, saving]);
			expect(list.map(row => row.in('fr').title)).toEqual(['Broth']);
		});

		test('a row read beside its own INSERT keeps the French loaded with it', async () => {
			await bed.open();
			const chapter = await Chapter.create({ title: 'Soups' });
			const answer = late.keep('INSERT INTO `cookbook_recipes`');
			const creating = Recipe.create({
				chapter_id: chapter.id,
				title: 'Soup',
				minutes: 1,
			});
			await answer.given;
			const second = await Recipe.query()
				.withLanguages('fr')
				.firstOrFail();
			answer.release();
			const soup = await creating;
			const french = soup.in('fr');
			expect(second.in('fr')).toBe(french);
			await soup.update({ title: 'Broth' });
			expect([french.title, second.in('fr').title]).toEqual([
				'Broth',
				'Broth',
			]);
		});
	});

	test('a write after which a version cannot be read stands, and says so', async () => {
		const { soup, french } = await open();
		const answer = late.keep('UPDATE');
		const saving = rejection(soup.update({ title: 'Broth' }));
		await answer.given;
		bed.crate.failNext('run', {
			code: 'unknown',
			message: 'disk I/O error',
			transactionEnded: false,
		});
		answer.release();
		const error = await saving;
		expect(error).toBeInstanceOf(AfterCommitError);
		expect(error.message).toContain('Recipe (fr): disk I/O error');
		expect(soup.title).toBe('Broth');
		await soup.update({ minutes: 1 });
		expect(french.title).toBe('Broth');
	});
});

import { describe, expect, test } from 'bun:test';

import type { TranslationStatus } from '../../src/translate/layout';
import { Author, Chapter, Recipe, Step, Tip } from '../harness/cookbook';
import { refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';

describe('how far a file is translated', () => {
	const bed = TranslatedBed.use();

	test('counts the texts of every table by their status', async () => {
		const database = await bed.open();
		const { languages } = database;
		expect(await languages.progress('fr')).toEqual({
			texts: 0,
			missing: 0,
			outdated: 0,
		});

		// A chapter, two titles, two abouts, and an author, who has no text to translate.
		const [soup, stew] = (await bed.recipes('Soup', 'Stew')) as [
			Recipe,
			Recipe,
		];
		// No text for the null one, nor for the empty one.
		const plain = await Recipe.create({
			chapter_id: soup.chapter_id,
			title: 'Plain',
			minutes: 1,
		});
		await plain.update({ about: '' });
		await Step.create({ recipe_id: soup.id, text: 'Chop' });
		await Step.create({ recipe_id: soup.id, text: '' });
		await Tip.create({ text: 'Taste' });
		await Tip.create({ text: 'Salt', level: 'easy' });
		expect(await languages.progress('fr')).toEqual({
			texts: 10,
			missing: 10,
			outdated: 0,
		});

		await soup.loadLanguages('fr');
		await stew.loadLanguages('fr');
		await soup.in('fr').update({ title: 'Soupe', about: 'Au sujet' });
		await stew.in('fr').confirm('title');
		await soup.update({ title: 'Broth', about: 'Hot' });
		expect(await languages.progress('fr')).toEqual({
			texts: 10,
			missing: 7,
			outdated: 2,
		});
		expect(await languages.progress('ar')).toEqual({
			texts: 10,
			missing: 10,
			outdated: 0,
		});

		expect(await Author.query().count()).toBe(1);
	});

	test('counts an emptied text while it has a translation', async () => {
		const { database, soup, french } = await bed.soup('Soupe');
		const { languages } = database;
		// The chapter's title is missing throughout.
		const progress = async () => {
			const { texts, missing, outdated } = await languages.progress('fr');
			return [texts, missing, outdated];
		};
		expect(await progress()).toEqual([3, 2, 0]);
		await soup.update({ title: '', about: '' });
		expect(await progress()).toEqual([2, 1, 1]);
		await french.confirm('title');
		expect(await progress()).toEqual([2, 1, 0]);
		await french.confirm('about');
		expect(await progress()).toEqual([2, 1, 0]);
		await french.clear('title');
		expect(await progress()).toEqual([1, 1, 0]);
	});

	test('agrees with whereTranslation in each status', async () => {
		const { database, soup, french } = await bed.soup('Soupe');
		const [stew, plain] = (await bed.recipes('Stew', 'Plain')) as [
			Recipe,
			Recipe,
		];
		await french.update({ about: 'Au sujet' });
		await soup.update({ about: '' });
		await stew.loadLanguages('fr');
		await stew.in('fr').update({ title: 'Ragoût' });
		await stew.update({ title: 'Goulash', about: null });
		await plain.update({ about: '' });
		await Step.create({ recipe_id: soup.id, text: 'Chop' });
		await Step.create({ recipe_id: soup.id, text: '' });
		await Tip.create({ text: 'Taste', level: 'easy' });

		const found = async (status: TranslationStatus) => {
			const counts = await Promise.all([
				Chapter.query().whereTranslation('fr', status, 'title').count(),
				Recipe.query().whereTranslation('fr', status, 'title').count(),
				Recipe.query().whereTranslation('fr', status, 'about').count(),
				Step.query().whereTranslation('fr', status, 'text').count(),
				Tip.query().whereTranslation('fr', status, 'text').count(),
				Tip.query().whereTranslation('fr', status, 'level').count(),
			]);
			return counts.reduce((sum, count) => sum + count, 0);
		};
		const { texts, missing, outdated } =
			await database.languages.progress('fr');
		expect([missing, outdated]).toEqual([5, 2]);
		expect([await found('missing'), await found('outdated')]).toEqual([
			missing,
			outdated,
		]);
		// Two abouts and a step have neither a base text nor a translation.
		expect(await found('current')).toBe(texts - missing - outdated + 3);
	});

	test('takes one statement', async () => {
		const database = await bed.open();
		bed.crate.calls.length = 0;
		await database.languages.progress('fr');
		const statuses = (table: string, column: string) =>
			`SELECT \`${column}$status\` AS \`status\` ` +
			`FROM \`_translation_versions_${table}\` WHERE \`$language\` = ? ` +
			`AND (\`${column}$status\` <> ? OR \`${column}$text\` IS NOT NULL)`;
		expect(bed.crate.statements).toEqual([
			'SELECT count(*) AS `texts`, ' +
				'count(*) FILTER (WHERE `status` = ?) AS `missing`, ' +
				'count(*) FILTER (WHERE `status` = ?) AS `outdated` FROM (' +
				[
					statuses('cookbook_chapters', 'title'),
					statuses('cookbook_notes', 'body'),
					statuses('cookbook_recipes', 'about'),
					statuses('cookbook_recipes', 'title'),
					statuses('cookbook_steps', 'text'),
					statuses('cookbook_tags', 'label'),
					statuses('cookbook_tips', 'level'),
					statuses('cookbook_tips', 'text'),
				].join(' UNION ALL ') +
				')',
		]);
	});

	test('counts what a transaction wrote, with its handle', async () => {
		const database = await bed.open();
		const { languages } = database;
		await database.transaction(async tx => {
			await Chapter.create({ title: 'Soups' }, tx);
			await languages.add('de', tx);
			const one = { texts: 1, missing: 1, outdated: 0 };
			expect(await languages.progress('fr', tx)).toEqual(one);
			expect(await languages.progress('de', tx)).toEqual(one);
			expect((await languages.progress('fr')).texts).toBe(0);
		});
	});

	test('opens the file, and refuses the main language and one it has not', async () => {
		const database = bed.connect();
		const { languages } = database;
		expect(await refused(languages.progress('en'))).toContain(
			"'en' is the main language",
		);
		expect(await refused(languages.progress('fr'))).toContain(
			"no language 'fr'",
		);
		const plain = bed.connect({
			path: 'plain.sqlite',
			migrations: 'notes',
		});
		expect(await refused(plain.languages.progress('fr'))).toContain(
			'translates nothing',
		);
	});
});

import { describe, expect, test } from 'bun:test';

import { Model } from '../../src/model/model';
import { Count } from '../../src/store/count.svelte';
import { mounted } from '../../test-kit/watch.svelte';
import { Author, Chapter, Recipe, Tip } from '../harness/cookbook';
import { LateAnswers } from '../harness/late-answers';
import { refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';
import { until } from '../harness/until';

const VERSIONS = '_translation_versions_cookbook_recipes';

describe('finding rows by their translations', () => {
	const bed = TranslatedBed.use();
	const late = LateAnswers.use(() => bed.crate);

	/** Soup in French, Stew outdated there, Broth without any; the abouts all missing but that of Broth, which is empty. */
	async function open() {
		const database = await bed.open();
		const [soup, stew, broth] = (await bed.recipes(
			'Soup',
			'Stew',
			'Broth',
		)) as [Recipe, Recipe, Recipe];
		for (const recipe of [soup, stew, broth])
			await recipe.loadLanguages('fr');
		await soup.in('fr').update({ title: 'Soupe' });
		await stew.in('fr').update({ title: 'Ragoût' });
		await stew.update({ title: 'Goulash' });
		await broth.update({ about: null });
		return { database, soup, stew, broth };
	}

	const titles = (rows: Iterable<Recipe>) =>
		[...rows].map(({ title }) => title).sort();

	test('in each status, of one column', async () => {
		await open();
		const find = async (status: 'missing' | 'current' | 'outdated') =>
			titles(
				await Recipe.query()
					.whereTranslation('fr', status, 'title')
					.toArray(),
			);
		expect(await find('current')).toEqual(['Soup']);
		expect(await find('outdated')).toEqual(['Goulash']);
		expect(await find('missing')).toEqual(['Broth']);
		expect(
			await Recipe.query()
				.whereTranslation('ar', 'missing', 'title')
				.count(),
		).toBe(3);
	});

	test('without a column, where any translated one is so', async () => {
		await open();
		const find = async (status: 'missing' | 'current' | 'outdated') =>
			titles(
				await Recipe.query().whereTranslation('fr', status).toArray(),
			);
		expect(await find('missing')).toEqual(['Broth', 'Goulash', 'Soup']);
		expect(await find('current')).toEqual(['Broth', 'Soup']);
		expect(await find('outdated')).toEqual(['Goulash']);
	});

	test('asks the crate’s view for the status of the row', async () => {
		await open();
		bed.crate.calls.length = 0;
		await Recipe.query()
			.where('minutes', 40)
			.whereTranslation('fr', 'outdated')
			.toArray();
		await Recipe.query().whereTranslation('fr', 'missing', 'title').count();
		expect(bed.crate.statements).toEqual([
			`SELECT * FROM \`cookbook_recipes\` WHERE \`minutes\` = ? AND EXISTS (SELECT 1 FROM \`${VERSIONS}\` ` +
				`WHERE \`${VERSIONS}\`.\`id\` = \`cookbook_recipes\`.\`id\` AND \`${VERSIONS}\`.\`$language\` = ? ` +
				`AND ? IN (\`${VERSIONS}\`.\`about$status\`, \`${VERSIONS}\`.\`title$status\`))`,
			`SELECT COUNT(*) AS \`aggregate\` FROM \`cookbook_recipes\` WHERE EXISTS (SELECT 1 FROM \`${VERSIONS}\` ` +
				`WHERE \`${VERSIONS}\`.\`id\` = \`cookbook_recipes\`.\`id\` AND \`${VERSIONS}\`.\`$language\` = ? ` +
				`AND ? IN (\`${VERSIONS}\`.\`title$status\`))`,
		]);
	});

	test('goes with every other condition', async () => {
		const { broth } = await open();
		await broth.update({ minutes: 5 });
		const missing = Recipe.query().whereTranslation(
			'fr',
			'missing',
			'title',
		);
		expect(titles(await missing.where('minutes', 40).toArray())).toEqual(
			[],
		);
		expect(
			titles(await missing.orWhere('title', 'Soup').toArray()),
		).toEqual(['Broth', 'Soup']);
		expect(
			titles(
				await Recipe.query()
					.where('title', 'Soup')
					.orWhereTranslation('fr', 'outdated')
					.toArray(),
			),
		).toEqual(['Goulash', 'Soup']);
		expect(
			titles(
				await Recipe.query()
					.where('minutes', 40)
					.where(group =>
						group
							.whereTranslation('fr', 'missing', 'title')
							.orWhereTranslation('fr', 'current', 'title'),
					)
					.toArray(),
			),
		).toEqual(['Soup']);
		expect(
			titles(
				await Recipe.query()
					.whereNot(group => group.whereTranslation('fr', 'current'))
					.toArray(),
			),
		).toEqual(['Goulash']);
	});

	test('goes with whereHas and whereIn, on either side', async () => {
		await open();
		const chapters = Chapter.query();
		expect(
			await chapters
				.whereHas('recipes', recipes =>
					recipes.whereTranslation('fr', 'outdated'),
				)
				.whereTranslation('fr', 'missing')
				.count(),
		).toBe(1);
		expect(
			await chapters
				.whereHas('recipes', recipes =>
					recipes.whereTranslation('ar', 'outdated'),
				)
				.count(),
		).toBe(0);
		expect(
			await Recipe.query()
				.whereHas('chapter', chapter =>
					chapter.whereTranslation('fr', 'missing', 'title'),
				)
				.whereTranslation('fr', 'outdated')
				.count(),
		).toBe(1);
		expect(
			await Author.query()
				.whereIn(
					'id',
					Recipe.query()
						.select('author_id')
						.whereTranslation('fr', 'outdated'),
				)
				.count(),
		).toBe(1);
	});

	test('goes for every read of a query, and its writes', async () => {
		const { soup, stew, broth } = await open();
		const outdated = Recipe.query().whereTranslation('fr', 'outdated');
		expect(await outdated.first()).toBe(stew);
		expect(await outdated.exists()).toBe(true);
		expect(await outdated.pluck('title')).toEqual(['Goulash']);
		expect(await outdated.value('id')).toBe(stew.id);
		expect(await outdated.sum('minutes')).toBe(40);
		expect(await outdated.rows()).toHaveLength(1);
		const page = await Recipe.query()
			.whereTranslation('fr', 'missing')
			.orderBy('id')
			.paginate(2, 2);
		expect([page.total, page.data.rows]).toEqual([3, [broth]]);
		const chapter = await Chapter.query()
			.with({
				recipes: recipes => recipes.whereTranslation('fr', 'outdated'),
			})
			.firstOrFail();
		expect(chapter.recipes.rows).toEqual([stew]);

		expect(await outdated.update({ minutes: 5 })).toBe(1);
		expect([soup.minutes, stew.minutes]).toEqual([40, 5]);
		expect(await outdated.update({ title: 'Stew' })).toBe(1);
		expect(stew.in('fr').translationStatus('title')).toBe('current');
		expect(
			await Recipe.query().whereTranslation('fr', 'missing').delete(),
		).toBe(3);
		expect([soup.exists, broth.exists]).toEqual([false, false]);
	});

	test('waits for the file to be open', async () => {
		await open();
		await Model.database.close();
		const database = bed.connect();
		const outdated = Recipe.query().whereTranslation('fr', 'outdated');
		const [rows, list, count, within, total] = await Promise.all([
			outdated.toArray(),
			outdated.get(),
			outdated.liveCount(),
			Chapter.query()
				.whereHas('recipes', recipes =>
					recipes.whereTranslation('fr', 'outdated'),
				)
				.get(),
			outdated.count(),
		]);
		expect(titles(rows)).toEqual(['Goulash']);
		expect([list.length, count.current, within.length, total]).toEqual([
			1, 1, 1, 1,
		]);
		expect(database.languages.all).toEqual(['en', 'fr', 'ar']);
		await rows[0]!.update({ title: 'Stew' });
		expect([list.length, count.current, within.length]).toEqual([0, 0, 0]);
	});

	test('waits for it in a grouped query too', async () => {
		await open();
		await Model.database.close();
		bed.connect();
		const rows = await Recipe.query()
			.select('title')
			.groupBy('title')
			.having(group => group.whereTranslation('fr', 'outdated'))
			.rows();
		expect(rows).toEqual([{ title: 'Goulash' }]);
	});

	test('a count of a store asked for before the file is open', async () => {
		await open();
		await Model.database.close();
		bed.connect();
		const { made: count, unmount } = mounted(
			() =>
				new Count(() =>
					Recipe.query().whereTranslation('fr', 'outdated'),
				),
		);
		expect(await count.settled()).toBe(1);
		await Recipe.query().update({ title: 'Stew' });
		expect(count.current).toBe(1);
		unmount();
	});

	describe('live', () => {
		async function follow() {
			const opened = await open();
			const outdated = Recipe.query().whereTranslation('fr', 'outdated');
			const list = await outdated.get();
			const count = await outdated.liveCount();
			const missing = await Recipe.query()
				.whereTranslation('fr', 'missing', 'title')
				.orderBy('title')
				.get();
			const shown = () => {
				expect(count.current).toBe(list.length);
				return [titles(list), titles(missing)];
			};
			expect(shown()).toEqual([['Goulash'], ['Broth']]);
			return { ...opened, list, count, missing, shown };
		}

		test('follows a base text that changes', async () => {
			const { soup, stew, shown } = await follow();
			await soup.update({ title: 'Stock' });
			expect(shown()).toEqual([['Goulash', 'Stock'], ['Broth']]);
			await stew.update({ title: 'Stew' });
			expect(shown()).toEqual([['Stock'], ['Broth']]);
			await soup.update({ title: 'Soup' });
			expect(shown()).toEqual([[], ['Broth']]);
		});

		test('follows a translation saved, confirmed and cleared', async () => {
			const { stew, broth, shown } = await follow();
			await broth.in('fr').update({ title: 'Bouillon' });
			expect(shown()).toEqual([['Goulash'], []]);
			await stew.in('fr').confirm('title');
			expect(shown()).toEqual([[], []]);
			await stew.in('fr').clear('title');
			expect(shown()).toEqual([[], ['Goulash']]);
			await broth.update({ title: 'Stock' });
			expect(shown()).toEqual([['Stock'], ['Goulash']]);
			await broth.confirmTranslations('title');
			expect(shown()).toEqual([[], ['Goulash']]);
		});

		test('follows undo and redo', async () => {
			const { database, stew, shown } = await follow();
			await stew.in('fr').confirm('title');
			await stew.in('fr').clear('title');
			await database.history.undo();
			expect(shown()).toEqual([[], ['Broth']]);
			await database.history.undo();
			expect(shown()).toEqual([['Goulash'], ['Broth']]);
			await database.history.redo();
			expect(shown()).toEqual([[], ['Broth']]);
		});

		test('follows a write of Rust, of the row and of a text', async () => {
			const { soup, broth, list, count, missing, shown } = await follow();
			await bed.told(
				`UPDATE cookbook_recipes SET title = 'Stock' WHERE id = ${soup.id}`,
			);
			await until(() => count.current === 2 && list.length === 2);
			expect(shown()).toEqual([['Goulash', 'Stock'], ['Broth']]);
			await bed.told(
				TranslatedBed.insert(broth, 'title', 'fr', 'Bouillon'),
			);
			await until(() => missing.length === 0);
			expect(shown()).toEqual([['Goulash', 'Stock'], []]);
		});

		test('follows rows nobody holds, and versions nobody loaded', async () => {
			const database = await bed.open();
			const [soup] = (await bed.recipes('Soup')) as [Recipe];
			await bed.translate(soup, 'title', 'fr', 'Soupe');
			const outdated = await Recipe.query()
				.whereTranslation('fr', 'outdated')
				.get();
			const missing = await Recipe.query()
				.whereTranslation('fr', 'missing', 'title')
				.liveCount();
			await soup.update({ title: 'Broth' });
			expect(outdated.rows).toEqual([soup]);
			const [stew] = (await bed.recipes('Stew')) as [Recipe];
			expect(missing.current).toBe(1);
			await stew.delete();
			expect(missing.current).toBe(0);
			await database.history.undo();
			expect(missing.current).toBe(1);
			await Recipe.query().delete();
			expect([outdated.length, missing.current]).toEqual([0, 0]);
		});

		test('follows a base text whose version was read before its answer came', async () => {
			const { soup, shown } = await follow();
			const answer = late.keep('UPDATE');
			const saving = soup.update({ title: 'Stock' });
			await answer.given;
			await soup.loadLanguages('fr');
			expect(soup.in('fr').translationStatus('title')).toBe('outdated');
			answer.release();
			await saving;
			expect(shown()).toEqual([['Goulash', 'Stock'], ['Broth']]);
		});

		test('follows a language that is removed, and brought back', async () => {
			const { database, shown } = await follow();
			await database.languages.remove('fr');
			expect(shown()).toEqual([[], []]);
			await database.history.undo();
			expect(shown()).toEqual([['Goulash'], ['Broth']]);
		});

		test('shows nothing of a transaction before it commits', async () => {
			const { database, soup, shown } = await follow();
			await database.transaction(async tx => {
				await soup.update({ title: 'Stock' }, tx);
				await soup.in('fr').confirm('title', tx);
				await soup.update({ title: 'Fond' }, tx);
				expect(shown()).toEqual([['Goulash'], ['Broth']]);
			});
			expect(shown()).toEqual([['Fond', 'Goulash'], ['Broth']]);
		});

		test('in the constraint of a relation, and within whereHas', async () => {
			const { soup, stew } = await follow();
			const chapter = await Chapter.query()
				.with({
					recipes: recipes =>
						recipes.whereTranslation('fr', 'outdated'),
				})
				.firstOrFail();
			const chapters = await Chapter.query()
				.whereHas('recipes', recipes =>
					recipes.whereTranslation('fr', 'outdated'),
				)
				.get();
			await soup.update({ title: 'Stock' });
			expect(titles(chapter.recipes)).toEqual(['Goulash', 'Stock']);
			await soup.in('fr').confirm('title');
			await stew.in('fr').confirm('title');
			expect([chapter.recipes.length, chapters.length]).toEqual([0, 0]);
		});

		test('asks nothing for a write that changes no status', async () => {
			const { soup, stew, broth, list, count } = await follow();
			bed.crate.calls.length = 0;
			await soup.update({ minutes: 5 });
			await stew.update({ author_id: null });
			await broth.update({ minutes: 6 });
			const asked = bed.crate.statements.filter(sql =>
				sql.includes('EXISTS'),
			);
			expect(asked.length).toBe(0);
			expect([list.length, count.current]).toEqual([1, 1]);
		});
	});

	describe('is refused', () => {
		test('in the main language, and one the file has not', async () => {
			const { database } = await open();
			const asked = (language: string) =>
				Recipe.query().whereTranslation(language, 'missing');
			for (const reading of [
				asked('en').toArray(),
				asked('en').get(),
				asked('en').liveCount(),
				asked('en').update({ minutes: 1 }),
				Chapter.query()
					.whereHas('recipes', recipes =>
						recipes.whereTranslation('en', 'missing'),
					)
					.count(),
			])
				expect(await refused(reading)).toContain(
					"'en' is the main language",
				);
			for (const reading of [
				asked('de').toArray(),
				asked('de').first(),
				asked('de').count(),
				asked('de').rows(),
				asked('de').delete(),
				asked('de').paginate(),
			])
				expect(await refused(reading)).toContain("no language 'de'");

			await database.transaction(async tx => {
				await database.languages.add('de', tx);
				expect(await asked('de').count(tx)).toBe(3);
			});
			await database.languages.remove('de');
			expect(await refused(asked('de').count())).toContain(
				"no language 'de'",
			);
		});

		test('of a model or a column that is not translated', async () => {
			await open();
			expect(
				await refused(
					Author.query().whereTranslation('fr', 'missing').get(),
				),
			).toContain('Author has no translated column');
			const message = await refused(
				Recipe.query()
					.whereTranslation('fr', 'missing', 'minutes')
					.toArray(),
			);
			expect(message).toContain('Recipe.minutes is not translated');
			expect(message).toContain('about, title');
		});

		test('in a file that translates nothing', async () => {
			bed.connect({ migrations: 'notes' });
			expect(
				await refused(
					Tip.query().whereTranslation('fr', 'missing').count(),
				),
			).toContain('translates nothing');
		});
	});
});

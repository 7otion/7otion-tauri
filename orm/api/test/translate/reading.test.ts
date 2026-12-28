import { describe, expect, test } from 'bun:test';

import { ModelNotFoundError } from '../../src/errors';
import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { rejection } from '../../test-kit/rejection';
import { Author, Chapter, Recipe, Step } from '../harness/cookbook';
import { refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';
import { shelved, versionOf } from '../harness/translated-shelf';

const FRENCH_RECIPES =
	'(SELECT * FROM `_translation_versions_cookbook_recipes` WHERE `$language` = ?) AS `cookbook_recipes`';
const FRENCH_CHAPTERS =
	'(SELECT * FROM `_translation_versions_cookbook_chapters` WHERE `$language` = ?) AS `cookbook_chapters`';

/** The recipes through SQLite's own table of tables: any view does. */
class Listed extends Model<typeof Listed.schema> {
	static readonly schema = this.define({
		table: 'sqlite_schema',
		columns: { name: Column.text().primary() },
		reads: () => [Recipe],
	});
}

describe('a query in a language', () => {
	const bed = TranslatedBed.use();
	const french = () => Recipe.query().in('fr');
	const titles = (rows: Iterable<Recipe>) =>
		[...rows].map(({ title }) => title);

	describe('reads', () => {
		test('an array, a collection, the first, one by its key, and a page', async () => {
			const { pie } = await shelved(bed);
			const query = french().orderBy('id');
			const all = ['Potage', 'Tarte', 'Bread'];
			expect(titles(await query.toArray())).toEqual(all);
			expect(titles(await query.get())).toEqual(all);
			expect((await query.first())!.title).toBe('Potage');
			const found = await query.whereKey(pie.id).firstOrFail();
			expect(found.title).toBe('Tarte');
			const { data, total } = await query.paginate(2, 2);
			expect([total, titles(data)]).toEqual([3, ['Bread']]);

			const error = await rejection(query.whereKey(99).firstOrFail());
			expect(error).toBeInstanceOf(ModelNotFoundError);
			expect(error.message).toContain('No Recipe (fr) matches');
		});

		test('columns, counts and aggregates', async () => {
			await shelved(bed);
			const query = french().orderBy('id');
			expect(await query.pluck('title')).toEqual([
				'Potage',
				'Tarte',
				'Bread',
			]);
			expect(await query.value('about')).toBe('Zeste');
			expect(await query.count()).toBe(3);
			expect(await query.where('title', 'Tarte').count()).toBe(1);
			expect(await query.where('title', 'Tarte').exists()).toBe(true);
			expect(await query.where('title', 'Apple pie').exists()).toBe(
				false,
			);
			expect(await query.min('title')).toBe('Bread');
			expect(await query.max('title')).toBe('Tarte');
			expect(await query.max('about')).toBe('Zeste');
			expect(await query.sum('minutes')).toBe(310);
			expect(await query.avg('minutes')).toBeCloseTo(103.33);
		});

		test('rows, grouped ones too', async () => {
			const { soup } = await shelved(bed);
			expect(
				await french()
					.select('title', 'about')
					.where('minutes', 40)
					.rows(),
			).toEqual([{ title: 'Potage', about: 'Zeste' }]);
			expect((await french().whereKey(soup.id).rows())[0]).toMatchObject({
				title: 'Potage',
				title$text: 'Potage',
				title$from: 'Soup',
				title$status: 'current',
			});
			expect(
				await french()
					.select('title')
					.selectRaw('COUNT(*) AS recipes')
					.groupBy('title')
					.having(group => group.where('title', '>', 'P'))
					.orderBy('title')
					.rows(),
			).toEqual([
				{ title: 'Potage', recipes: 1 },
				{ title: 'Tarte', recipes: 1 },
			]);
		});

		test('in a transaction, what it wrote', async () => {
			const { soup } = await shelved(bed);
			const version = await versionOf(soup);
			await Model.database.transaction(async tx => {
				await version.update({ title: 'Velouté' }, tx);
				const found = await french().where('title', 'Velouté').get(tx);
				expect(found.map(({ id }) => id)).toEqual([soup.id]);
				expect(await french().where('title', 'Velouté').count()).toBe(
					0,
				);
				await Model.database.languages.add('de', tx);
				const german = await Recipe.query()
					.in('de')
					.orderBy('id')
					.first(tx);
				expect([german!.title, german!.language]).toEqual([
					'Soup',
					'de',
				]);
			});
		});

		test('in a transaction that added the language, asking for it once a query', async () => {
			await shelved(bed);
			await Model.database.transaction(async tx => {
				await Model.database.languages.add('de', tx);
				bed.crate.calls.length = 0;
				const german = await Recipe.query()
					.in('de')
					.with('steps', 'chapter')
					.firstOrFail(tx);
				await german.update({ title: 'Suppe' }, tx);
				expect(german.title).toBe('Suppe');
				expect(
					bed.crate.statements.filter(sql =>
						sql.includes('FROM `_translation_languages`'),
					),
				).toHaveLength(1);
			});
		});

		test('a text it selects with its translation', async () => {
			const { soup, pie, bread } = await shelved(bed);
			const rows = await french()
				.select('id', 'title')
				.orderBy('id')
				.toArray();
			expect(rows.map(row => row.translationStatus('title'))).toEqual([
				'current',
				'outdated',
				'missing',
			]);
			expect(rows.map(row => row.draft().title as unknown)).toEqual([
				'Potage',
				'Tarte',
				null,
			]);
			expect(rows.map(({ id }) => id)).toEqual([
				soup.id,
				pie.id,
				bread.id,
			]);
			expect(() => rows[0]!.about).toThrow('was read without');
		});

		test('distinct texts, one translated and one not told together', async () => {
			const { chapter } = await shelved(bed);
			await Recipe.create({
				chapter_id: chapter.id,
				title: 'Potage',
				minutes: 1,
			});
			expect(
				titles(
					await french()
						.select('title')
						.distinct()
						.orderBy('title')
						.toArray(),
				),
			).toEqual(['Bread', 'Potage', 'Tarte']);
		});
	});

	test('its rows are the objects a row gives in it, and the other way round', async () => {
		const { soup, pie } = await shelved(bed);
		const version = await versionOf(soup);
		const read = await french().orderBy('id').toArray();
		expect(read[0]).toBe(version);
		expect(read[1]!.in('fr')).toBe(read[1]!);
		expect(await versionOf(pie)).toBe(read[1]!);
		expect(read[1]!.madeFrom('title')).toBe('Pie');
		expect(read[0]!.language).toBe('fr');

		await read[1]!.update({ title: 'Tarte aux pommes' });
		expect(pie.in('fr').title).toBe('Tarte aux pommes');
	});

	describe('goes by the texts shown', () => {
		test('of an indexed column, with one missing and one outdated', async () => {
			await shelved(bed);
			expect(titles(await french().orderBy('title').toArray())).toEqual([
				'Bread',
				'Potage',
				'Tarte',
			]);
			expect(
				titles(
					await french()
						.where('title', '>=', 'P')
						.orderBy('title', 'desc')
						.toArray(),
				),
			).toEqual(['Tarte', 'Potage']);
			expect(await french().where('title', 'Bread').count()).toBe(1);
			expect(await french().where('title', 'Soup').count()).toBe(0);
			expect(
				await french().whereIn('title', ['Tarte', 'Pie']).count(),
			).toBe(1);
			expect(await french().where('title', 'LIKE', '%ota%').count()).toBe(
				1,
			);
		});

		test('of a nullable one', async () => {
			await shelved(bed);
			expect(
				await french().orderBy('about').orderBy('id').pluck('about'),
			).toEqual([null, 'Sweet', 'Zeste']);
			expect(titles(await french().whereNull('about').toArray())).toEqual(
				['Bread'],
			);
			expect(
				titles(await french().where('about', 'Sweet').toArray()),
			).toEqual(['Tarte']);
		});

		test('of a plain one', async () => {
			await shelved(bed);
			const steps = Step.query().in('fr');
			expect(await steps.orderBy('text').pluck('text')).toEqual([
				'Boil',
				'Couper',
				'Cuire',
			]);
			expect(await steps.where('text', 'Cuire').count()).toBe(1);
		});

		test('of one that ignores case', async () => {
			await shelved(bed);
			await Chapter.create({ title: 'aside' });
			const chapters = Chapter.query().in('fr');
			expect(await chapters.where('title', 'REPAS').count()).toBe(1);
			expect(await chapters.orderBy('title').pluck('title')).toEqual([
				'aside',
				'Repas',
			]);
		});

		test('in raw fragments', async () => {
			await shelved(bed);
			expect(
				titles(
					await french()
						.whereRaw('length(title) <= ?', [5])
						.orderByRaw('lower(title) DESC')
						.toArray(),
				),
			).toEqual(['Tarte', 'Bread']);
			expect(
				await french()
					.selectRaw('upper(title) AS loud')
					.where('minutes', 40)
					.rows(),
			).toEqual([{ loud: 'POTAGE' }]);
		});

		test('of a table joined by its name', async () => {
			await shelved(bed);
			const joined = french().join(
				'cookbook_chapters',
				'cookbook_chapters.id',
				'=',
				'cookbook_recipes.chapter_id',
			);
			const inFrench = joined
				.where('cookbook_chapters.title', 'Repas')
				.orderBy('cookbook_recipes.title');
			expect(titles(await inFrench.toArray())).toEqual([
				'Bread',
				'Potage',
				'Tarte',
			]);
			expect(
				await joined.where('cookbook_chapters.title', 'Meals').count(),
			).toBe(0);
			expect(
				await inFrench
					.limit(1)
					.select('cookbook_recipes.title')
					.selectRaw('cookbook_chapters.title AS chapter')
					.rows(),
			).toEqual([{ title: 'Bread', chapter: 'Repas' }]);
		});

		test('of the rows another query selects, unless that names a language itself', async () => {
			await shelved(bed);
			const chapters = Chapter.query()
				.select('id')
				.where('title', 'Repas');
			const count = (among: typeof chapters) =>
				french().whereIn('chapter_id', among).count();
			expect(await count(chapters)).toBe(3);
			expect(await count(chapters.in('en'))).toBe(0);
			expect(await count(chapters.in('ar'))).toBe(0);
			expect(
				await Recipe.query()
					.whereIn('chapter_id', chapters.in('fr'))
					.count(),
			).toBe(3);
			expect(
				await Recipe.query().whereIn('chapter_id', chapters).count(),
			).toBe(0);
		});

		test('whether they were asked for before the language or after', async () => {
			await shelved(bed);
			const before = Recipe.query()
				.where('title', 'Potage')
				.whereHas('steps', steps => steps.where('text', 'Couper'))
				.in('fr');
			expect(titles(await before.toArray())).toEqual(['Potage']);
		});
	});

	test('finds rows by their translations in every other language', async () => {
		const { soup } = await shelved(bed);
		await bed.translate(soup, 'title', 'ar', 'حساء');
		const missing = (language: string) =>
			french()
				.whereTranslation(language, 'missing', 'title')
				.orderBy('title')
				.toArray();
		expect(titles(await missing('ar'))).toEqual(['Bread', 'Tarte']);
		expect(titles(await missing('fr'))).toEqual(['Bread']);
		expect(await refused(missing('en'))).toContain(
			"'en' is the main language",
		);
	});

	describe('for the main language', () => {
		test('is the app’s own, with its very statements and rows', async () => {
			const { soup } = await shelved(bed);
			const shaped = Recipe.query()
				.where('title', 'Soup')
				.whereHas('steps', steps => steps.where('text', 'Chop'))
				.with('chapter')
				.orderBy('title');
			const sent = async (query: typeof shaped) => {
				bed.crate.calls.length = 0;
				const rows = await query.toArray();
				expect(rows).toEqual([soup]);
				expect(rows[0]).toBe(soup);
				await query.count();
				await query.exists();
				return bed.crate.calls.map(({ sql, params }) => [sql, params]);
			};
			expect(await sent(shaped.in('en'))).toEqual(await sent(shaped));
		});

		test('takes languages to load beside it, a write, and a view', async () => {
			const { soup } = await shelved(bed);
			const own = Recipe.query().in('en').where('title', 'Soup');
			expect(
				(await own.withLanguages('fr').firstOrFail()).in('fr').title,
			).toBe('Potage');
			expect(await own.update({ title: 'Broth' })).toBe(1);
			expect(soup.title).toBe('Broth');
			expect(
				await Recipe.query().in('en').where('title', 'Bread').delete(),
			).toBe(1);
			expect(await Listed.query().in('en').count()).toBeGreaterThan(0);
		});
	});

	test('reads a table that translates nothing as it is, in versions of its rows', async () => {
		const { author } = await shelved(bed);
		bed.crate.calls.length = 0;
		const found = await Author.query()
			.in('fr')
			.where('name', 'Ann')
			.first();
		expect(bed.crate.statements).toEqual([
			'SELECT * FROM `cookbook_authors` WHERE `name` = ? LIMIT 1',
		]);
		expect(found!.language).toBe('fr');
		expect(found).not.toBe(author);
		expect(await versionOf(author)).toBe(found!);
	});

	test('names the language once per table it reads, each time bound', async () => {
		const { chapter } = await shelved(bed);
		bed.crate.calls.length = 0;
		await french()
			.where('title', '>', 'P')
			.whereHas('chapter', chapters => chapters.where('title', 'Repas'))
			.orderBy('title')
			.toArray();
		await french()
			.join(
				'cookbook_chapters',
				'cookbook_chapters.id',
				'=',
				'cookbook_recipes.chapter_id',
			)
			.whereKey(chapter.id as never)
			.count();
		expect(bed.crate.calls.map(({ sql, params }) => [sql, params])).toEqual(
			[
				[
					`SELECT * FROM ${FRENCH_RECIPES} WHERE \`title\` > ? AND EXISTS (SELECT 1 FROM ` +
						`${FRENCH_CHAPTERS} WHERE (\`title\` = ?) AND (\`cookbook_chapters\`.\`id\` = ` +
						'`cookbook_recipes`.`chapter_id`)) ORDER BY `title` ASC',
					['fr', 'P', 'fr', 'Repas'],
				],
				[
					`SELECT COUNT(*) AS \`aggregate\` FROM ${FRENCH_RECIPES} INNER JOIN ${FRENCH_CHAPTERS} ` +
						'ON `cookbook_chapters`.`id` = `cookbook_recipes`.`chapter_id` ' +
						'WHERE `cookbook_recipes`.`id` = ?',
					['fr', 'fr', chapter.id],
				],
			],
		);
	});

	test('takes the language named last', async () => {
		await shelved(bed);
		const query = Recipe.query().in('ar').where('minutes', 40).in('fr');
		expect((await query.first())!.title).toBe('Potage');
		expect((await query.in('en').first())!.title).toBe('Soup');
	});

	test('built before the file is open waits for it', async () => {
		await shelved(bed);
		await Model.database.close();
		const database = bed.connect();
		const query = french()
			.where('title', 'Tarte')
			.whereHas('chapter', chapters => chapters.where('title', 'Repas'))
			.with('chapter');
		const own = Recipe.query().in('en').where('title', 'Apple pie');
		const [rows, list, count, live, total, within, main] =
			await Promise.all([
				query.toArray(),
				query.get(),
				query.count(),
				query.liveCount(),
				query.max('title'),
				Chapter.query()
					.whereHas('recipes', recipes =>
						recipes.in('fr').where('title', 'Tarte'),
					)
					.count(),
				own.toArray(),
			]);
		expect(rows.map(row => [row.title, row.chapter!.title])).toEqual([
			['Tarte', 'Repas'],
		]);
		expect(list.first).toBe(rows[0]!);
		expect([count, live.current, total, within]).toEqual([
			1,
			1,
			'Tarte',
			1,
		]);
		expect(main[0]!.constructor).toBe(Recipe);
		expect(database.languages.all).toEqual(['en', 'fr', 'ar']);
	});

	describe('is refused', () => {
		test('in a language the file has not, by whatever runs it', async () => {
			await shelved(bed);
			const german = Recipe.query().in('de');
			bed.crate.calls.length = 0;
			for (const work of [
				german.toArray(),
				german.get(),
				german.first(),
				german.count(),
				german.rows(),
				german.pluck('title'),
				german.exists(),
				german.liveCount(),
				german.update({ title: 'Suppe' }),
				Recipe.query()
					.whereHas('steps', steps => steps.in('de'))
					.toArray(),
				Recipe.query()
					.whereIn(
						'chapter_id',
						Chapter.query().in('de').select('id'),
					)
					.get(),
			])
				expect(await refused(work)).toContain("no language 'de'");
			expect(bed.crate.calls).toEqual([]);
		});

		test('in a file that translates nothing', async () => {
			bed.connect({ migrations: 'notes' });
			expect(await refused(french().toArray())).toContain(
				'translates nothing',
			);
		});

		test('of a model over a view', async () => {
			await shelved(bed);
			expect(await refused(Listed.query().in('fr').toArray())).toContain(
				'read from a view',
			);
		});

		test('with other languages to load beside it', async () => {
			await shelved(bed);
			for (const work of [
				french().withLanguages('ar').toArray(),
				french().withLanguages('ar').get(),
				french()
					.with({ steps: steps => steps.withLanguages('ar') })
					.toArray(),
			])
				expect(await refused(work)).toContain(
					'is a row in one language already',
				);
		});
	});
});

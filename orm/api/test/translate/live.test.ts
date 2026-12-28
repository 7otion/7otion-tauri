import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import { Model } from '../../src/model/model';
import type { Collection } from '../../src/query/collection.svelte';
import { Count } from '../../src/store/count.svelte';
import { Query } from '../../src/store/query.svelte';
import { rejection } from '../../test-kit/rejection';
import { reported } from '../../test-kit/unawaited';
import { mounted, State, Watch } from '../../test-kit/watch.svelte';
import {
	Author,
	Chapter,
	Note,
	Recipe,
	Step,
	Tag,
	Tagging,
} from '../harness/cookbook';
import { LateAnswers } from '../harness/late-answers';
import { TranslatedBed } from '../harness/translated';
import { shelved, versionOf, type Shelf } from '../harness/translated-shelf';
import { until } from '../harness/until';

/** What the page shows of the recipes in French. */
type Shown = [
	byTitle: string[],
	fromP: string[],
	count: number,
	last: string | null,
	ofChapter: string[],
];

interface Followed extends Shelf {
	database: Database;
	byTitle: Collection<Recipe>;
	/** What an effect shows. */
	watch: Watch<Shown>;
	/** The same, which is what they hold. */
	shown(): Shown;
}

describe('what is read in a language and follows', () => {
	const bed = TranslatedBed.use();
	const late = LateAnswers.use(() => bed.crate);
	const errors = reported();
	const watches: Watch<unknown>[] = [];
	afterEach(() => {
		for (const watch of watches.splice(0)) watch.stop();
		expect(errors).toEqual([]);
	});

	const titles = (rows: Iterable<Recipe>) =>
		[...rows].map(({ title }) => title);

	/** Lists, a count and an aggregate of French recipes, and those of a French chapter. */
	async function follow(): Promise<Followed> {
		const shelf = await shelved(bed);
		const french = Recipe.query().in('fr').orderBy('title');
		const fromP = french.where('title', '>=', 'P');
		const lists = {
			byTitle: await french.get(),
			fromP: await fromP.get(),
			count: await fromP.liveCount(),
			last: await french.liveMax('title'),
			chapter: await Chapter.query()
				.in('fr')
				.with({ recipes: recipes => recipes.orderBy('title') })
				.whereKey(shelf.chapter.id)
				.firstOrFail(),
		};
		const read = (): Shown => [
			titles(lists.byTitle),
			titles(lists.fromP),
			lists.count.current,
			lists.last.current,
			titles(lists.chapter.recipes),
		];
		const watch = new Watch(read);
		watches.push(watch);
		return {
			...shelf,
			database: Model.database,
			byTitle: lists.byTitle,
			watch,
			shown: () => {
				expect(watch.last).toEqual(read());
				return watch.last;
			},
		};
	}

	const START: Shown = [
		['Bread', 'Potage', 'Tarte'],
		['Potage', 'Tarte'],
		2,
		'Tarte',
		['Bread', 'Potage', 'Tarte'],
	];

	test('shows the rows as they are read', async () => {
		const { shown } = await follow();
		expect(shown()).toEqual(START);
	});

	describe('goes on with a write of the page', () => {
		test('that creates rows, and deletes them', async () => {
			const { chapter, shown } = await follow();
			const values = { chapter_id: chapter.id, minutes: 1 };
			const quiche = await Recipe.create({ ...values, title: 'Quiche' });
			await Recipe.create({ ...values, title: 'Aioli' });
			const all = ['Aioli', 'Bread', 'Potage', 'Quiche', 'Tarte'];
			expect(shown()).toEqual([
				all,
				['Potage', 'Quiche', 'Tarte'],
				3,
				'Tarte',
				all,
			]);
			await quiche.delete();
			await Recipe.query().where('title', 'Aioli').delete();
			expect(shown()).toEqual(START);
		});

		test('to a base text that shows, in and out of a condition', async () => {
			const { bread, soup, shown } = await follow();
			await bread.update({ title: 'Quiche' });
			const all = ['Potage', 'Quiche', 'Tarte'];
			expect(shown()).toEqual([all, all, 3, 'Tarte', all]);
			await bread.update({ title: 'Bread' });
			expect(shown()).toEqual(START);
			await soup.update({ title: 'Zuppa' });
			expect(shown()).toEqual(START);
		});

		test('of a translation saved, confirmed and cleared', async () => {
			const { bread, pie, shown } = await follow();
			const french = await versionOf(bread);
			await french.update({ title: 'Yaourt' });
			const all = ['Potage', 'Tarte', 'Yaourt'];
			expect(shown()).toEqual([all, all, 3, 'Yaourt', all]);
			await french.clear('title');
			expect(shown()).toEqual(START);
			await french.confirm('title');
			expect(shown()).toEqual(START);
			await bread.update({ title: 'Zopf' });
			expect(shown()).toEqual(START);

			await (await versionOf(pie)).clear('title');
			expect(shown()[0]).toEqual(['Apple pie', 'Bread', 'Potage']);
			expect(shown()[3]).toBe('Potage');
		});

		test('that takes a row to another chapter', async () => {
			const { soup, byTitle, shown } = await follow();
			const other = await Chapter.create({ title: 'Other' });
			await soup.update({ chapter_id: other.id });
			expect(shown()[4]).toEqual(['Bread', 'Tarte']);
			expect(byTitle.length).toBe(3);
			await soup.update({ chapter_id: byTitle.first!.chapter_id });
			expect(shown()).toEqual(START);
		});

		test('once it is committed, and not when it is rolled back', async () => {
			const { database, bread, pie, watch, shown } = await follow();
			const french = await versionOf(pie);
			const write = async (fails: boolean) =>
				database.transaction(async tx => {
					await bread.update({ title: 'Quiche' }, tx);
					await french.update({ title: 'Flan' }, tx);
					await bread.update({ title: 'Rye' }, tx);
					expect(watch.last).toEqual(START);
					if (fails) throw new Error('stop');
				});
			await rejection(write(true));
			expect(shown()).toEqual(START);
			await write(false);
			expect(shown()[0]).toEqual(['Flan', 'Potage', 'Rye']);
		});

		test('through the query in a language itself', async () => {
			const { shown } = await follow();
			await Recipe.query()
				.in('fr')
				.where('title', 'Bread')
				.update({ title: 'Pain' });
			expect(shown()[0]).toEqual(['Pain', 'Potage', 'Tarte']);
			expect(shown()[2]).toBe(3);
		});
	});

	test('goes on with undo and redo', async () => {
		const { database, bread, soup, shown } = await follow();
		await soup.delete();
		await bread.update({ title: 'Quiche' });
		await (await versionOf(bread)).update({ title: 'Pain' });
		const steps: Shown[] = [shown()];
		for (let step = 0; step < 3; step++) {
			await database.history.undo();
			steps.push(shown());
		}
		expect(steps.map(([byTitle]) => byTitle)).toEqual([
			['Pain', 'Tarte'],
			['Quiche', 'Tarte'],
			['Bread', 'Tarte'],
			['Bread', 'Potage', 'Tarte'],
		]);
		expect(steps.at(-1)).toEqual(START);
		for (const step of [steps[2]!, steps[1]!, steps[0]!]) {
			await database.history.redo();
			expect(shown()).toEqual(step);
		}
	});

	test('goes on with what Rust writes', async () => {
		const { chapter, bread, byTitle, watch, shown } = await follow();
		await bed.told(
			`UPDATE cookbook_recipes SET title = 'Quiche' WHERE id = ${bread.id}`,
		);
		await until(() => watch.last[2] === 3);
		expect(shown()[1]).toEqual(['Potage', 'Quiche', 'Tarte']);
		await bed.told(TranslatedBed.insert(bread, 'title', 'fr', 'Pain'));
		await until(() => watch.last[0][0] === 'Pain');
		expect(shown()[0]).toEqual(['Pain', 'Potage', 'Tarte']);
		await bed.told(
			`DELETE FROM cookbook_recipes WHERE id = ${bread.id}`,
			`INSERT INTO cookbook_recipes (chapter_id, title, minutes) SELECT id, 'Zopf', 1 FROM cookbook_chapters`,
		);
		await until(() => watch.last[3] === 'Zopf');
		expect(shown()).toEqual([
			['Potage', 'Tarte', 'Zopf'],
			['Potage', 'Tarte', 'Zopf'],
			3,
			'Zopf',
			['Potage', 'Tarte', 'Zopf'],
		]);
		expect(byTitle.last!.chapter_id).toBe(chapter.id);
	});

	describe('goes on with a language that is removed', () => {
		const NONE: Shown = [[], [], 0, null, []];

		test('and brought back, whatever its rows did meanwhile', async () => {
			const { database, chapter, soup, bread, byTitle, shown } =
				await follow();
			const [first] = byTitle;
			await database.languages.remove('fr');
			expect(shown()).toEqual(NONE);

			await soup.delete();
			await bread.update({ title: 'Quiche' });
			await Recipe.create({
				chapter_id: chapter.id,
				title: 'Rice',
				minutes: 1,
			});
			expect(shown()).toEqual(NONE);
			await database.languages.add('fr');
			const all = ['Apple pie', 'Quiche', 'Rice'];
			expect(shown()).toEqual([all, ['Quiche', 'Rice'], 2, 'Rice', all]);
			expect(byTitle.at(1)).toBe(first!);
		});

		test('and brought back by undo, with its texts', async () => {
			const { database, shown } = await follow();
			await database.languages.remove('fr');
			await database.history.undo();
			expect(shown()).toEqual(START);
		});

		test('for a table that translates nothing as well', async () => {
			const { author, bread, chop } = await shelved(bed);
			const { languages } = Model.database;
			const authors = await Author.query().in('fr').get();
			const count = await Author.query().in('fr').liveCount();
			const recipe = (await Recipe.query()
				.in('fr')
				.with('author')
				.whereKey(bread.id)
				.first())!;
			const step = (await Step.query()
				.in('fr')
				.with('recipe.author')
				.whereKey(chop.id)
				.first())!;
			await languages.remove('fr');
			await Author.create({ name: 'Bea' });
			expect([authors.length, count.current]).toEqual([0, 0]);
			expect([recipe.author, step.recipe]).toEqual([null, null]);

			await languages.add('fr');
			expect(authors.map(({ name }) => name)).toEqual(['Ann', 'Bea']);
			expect(count.current).toBe(2);
			expect(recipe.author).toBe(await versionOf(author));
			expect(step.recipe!.author).toBe(recipe.author);
		});

		test('which the constraint of a relation names', async () => {
			const { soup, bread } = await shelved(bed);
			const { languages } = Model.database;
			const chapter = await Chapter.query()
				.with({
					recipes: recipes =>
						recipes
							.whereTranslation('ar', 'missing', 'title')
							.with({
								steps: steps => steps.withLanguages('ar'),
							}),
				})
				.firstOrFail();
			expect(chapter.recipes.length).toBe(3);
			await languages.remove('ar');
			expect(chapter.recipes.length).toBe(0);
			await soup.update({ title: 'Broth' });
			await languages.add('ar');
			expect(new Set(titles(chapter.recipes))).toEqual(
				new Set(['Broth', 'Apple pie', 'Bread']),
			);
			await bread.delete();
			expect(chapter.recipes.length).toBe(2);
		});
	});

	test('a relation read again goes on without a language named further down', async () => {
		const { chapter, soup } = await shelved(bed);
		const meals = await Chapter.query()
			.with({
				recipes: recipes =>
					recipes.with({ steps: steps => steps.withLanguages('ar') }),
			})
			.firstOrFail();
		expect(meals).toBe(chapter);
		await Model.database.languages.remove('ar');
		await Recipe.create({
			chapter_id: chapter.id,
			title: 'Rice',
			minutes: 1,
		});
		expect(meals.recipes.length).toBe(4);
		expect(meals.recipes.find(row => row === soup)!.steps.length).toBe(2);
	});

	describe('goes by the rows it reads beside its own', () => {
		test('in their French texts', async () => {
			const { boil, bread } = await shelved(bed);
			const query = Recipe.query()
				.in('fr')
				.whereHas('steps', steps => steps.where('text', 'Bouillir'));
			const list = await query.get();
			const count = await query.liveCount();
			const among = await Recipe.query()
				.in('fr')
				.whereIn(
					'id',
					Step.query().select('recipe_id').where('text', 'Bouillir'),
				)
				.get();
			const shown = () => {
				expect(titles(among)).toEqual(titles(list));
				expect(count.current).toBe(list.length);
				return titles(list);
			};
			expect(shown()).toEqual([]);
			await (await versionOf(boil)).update({ text: 'Bouillir' });
			expect(shown()).toEqual(['Potage']);
			await boil.update({ text: 'Simmer' });
			expect(shown()).toEqual(['Potage']);
			await boil.update({ recipe_id: bread.id });
			expect(shown()).toEqual(['Bread']);
			await (await versionOf(boil)).clear('text');
			expect(shown()).toEqual([]);
			await boil.update({ text: 'Bouillir' });
			expect(shown()).toEqual(['Bread']);
		});

		test('in the language named, for rows in the main one', async () => {
			const { soup, boil } = await shelved(bed);
			const list = await Recipe.query()
				.whereHas('steps', steps =>
					steps.in('fr').where('text', 'Bouillir'),
				)
				.get();
			await (await versionOf(boil)).update({ text: 'Bouillir' });
			expect(list.rows).toEqual([soup]);
			await Model.database.languages.remove('fr');
			expect(list.length).toBe(0);
			await Model.database.history.undo();
			expect(list.rows).toEqual([soup]);
		});

		test('in the language named within one in another', async () => {
			const { boil } = await shelved(bed);
			const list = await Recipe.query()
				.in('fr')
				.whereHas('steps', steps =>
					steps.in('ar').where('text', 'يغلي'),
				)
				.get();
			await (await versionOf(boil, 'ar')).update({ text: 'يغلي' });
			expect(titles(list)).toEqual(['Potage']);
			await boil.in('ar').clear('text');
			expect(titles(list)).toEqual([]);
		});

		test('by a text that is found changed with another column', async () => {
			const { chapter, bread } = await shelved(bed);
			const list = await Chapter.query()
				.in('fr')
				.whereHas('recipes', recipes => recipes.where('title', 'Rye'))
				.get();
			await versionOf(bread);
			await Model.database.run(
				new Statement(
					`UPDATE cookbook_recipes SET title = 'Rye' WHERE id = ${bread.id}`,
				),
			);
			await bread.update({ minutes: 5 });
			expect(list.rows).toEqual([await versionOf(chapter)]);
		});

		test('through a pivot', async () => {
			const { bread, winter, soup } = await shelved(bed);
			const wintry = await Recipe.query()
				.in('fr')
				.whereHas('tags', tags => tags.where('label', 'Hiver'))
				.orderBy('title')
				.get();
			const tag = await Tag.query()
				.in('fr')
				.with({ recipes: recipes => recipes.orderBy('title') })
				.whereKey(winter.id)
				.firstOrFail();
			expect(titles(tag.recipes)).toEqual(['Potage', 'Tarte']);
			await Tagging.create({ recipe_id: bread.id, tag_id: winter.id });
			expect(titles(wintry)).toEqual(['Bread', 'Potage', 'Tarte']);
			expect(titles(tag.recipes)).toEqual(['Bread', 'Potage', 'Tarte']);
			await Tagging.query().where('recipe_id', soup.id).delete();
			await (await versionOf(bread)).update({ title: 'Pain' });
			expect(titles(wintry)).toEqual(['Pain', 'Tarte']);
			expect(titles(tag.recipes)).toEqual(['Pain', 'Tarte']);
			await tag.update({ label: 'Froid' });
			expect(titles(wintry)).toEqual([]);
			expect(titles(tag.recipes)).toEqual(['Pain', 'Tarte']);
		});

		test('through a type and a key', async () => {
			const { soup, chop, salty } = await shelved(bed);
			const recipe = await versionOf(soup);
			await recipe.load('notes');
			const note = await Note.query()
				.in('fr')
				.with('target')
				.whereKey(salty.id)
				.firstOrFail();
			expect(note.target).toBe(recipe);
			await salty.update({ target_kind: 'step', target_id: chop.id });
			expect(recipe.notes.length).toBe(0);
			expect(note.target).toBe(await versionOf(chop));
			const cold = await Note.create({
				target_kind: 'recipe',
				target_id: soup.id,
				body: 'Cold',
			});
			expect(recipe.notes.rows).toEqual([await versionOf(cold)]);
		});

		test('named by what a raw fragment reads', async () => {
			const { soup, bread } = await shelved(bed);
			const loud = await Recipe.query()
				.in('fr')
				.whereRaw("title LIKE '%!'", [], { reads: ['title'] })
				.get();
			await (await versionOf(soup)).update({ title: 'Potage!' });
			await bread.update({ title: 'Bread!' });
			expect(new Set(titles(loud))).toEqual(
				new Set(['Potage!', 'Bread!']),
			);
			bed.crate.calls.length = 0;
			await soup.update({ minutes: 1 });
			expect(
				bed.crate.statements.filter(sql => sql.includes('LIKE')),
			).toEqual([]);
		});
	});

	test('judges a row by the text it shows, without asking', async () => {
		const { chapter, bread, soup } = await shelved(bed);
		const query = Recipe.query().in('fr').where('title', '>=', 'P');
		const list = await query.orderBy('title').get();
		const count = await query.liveCount();
		const french = await versionOf(soup);
		bed.crate.calls.length = 0;
		await bread.update({ title: 'Quiche' });
		await french.update({ title: 'Velouté' });
		expect(titles(list)).toEqual(['Quiche', 'Tarte', 'Velouté']);
		const rice = { chapter_id: chapter.id, title: 'Rice', minutes: 1 };
		await (await Recipe.create(rice)).delete();
		expect(titles(list)).toEqual(['Quiche', 'Tarte', 'Velouté']);
		expect(count.current).toBe(3);
		expect(
			bed.crate.statements.filter(sql => sql.includes('ORDER BY')),
		).toEqual([]);
	});

	test('a row that joins has its relations loaded in the language', async () => {
		const { chapter } = await shelved(bed);
		const list = await Recipe.query()
			.in('fr')
			.with('chapter', 'steps')
			.orderBy('id')
			.get();
		const rice = await Recipe.create({
			chapter_id: chapter.id,
			title: 'Rice',
			minutes: 1,
		});
		expect(list.last!.chapter!.title).toBe('Repas');
		await Step.create({ recipe_id: rice.id, text: 'Wash' });
		expect(list.last!.steps.map(({ text }) => text)).toEqual(['Wash']);
	});

	test('under a limit, a row that leaves lets another in', async () => {
		const { soup } = await shelved(bed);
		const page = await Recipe.query()
			.in('fr')
			.orderBy('title')
			.limit(2)
			.get();
		expect(titles(page)).toEqual(['Bread', 'Potage']);
		await (await versionOf(soup)).update({ title: 'Velouté' });
		expect(titles(page)).toEqual(['Bread', 'Tarte']);
		await soup.delete();
		expect(titles(page)).toEqual(['Bread', 'Tarte']);
	});

	test('a list read while a write lands holds what that made', async () => {
		const { bread } = await shelved(bed);
		const answer = late.keep('SELECT * FROM (SELECT');
		const reading = Recipe.query().in('fr').orderBy('title').get();
		await answer.given;
		const saving = bread.update({ title: 'Quiche' });
		await until(() => bread.title === 'Quiche');
		answer.release();
		const [list] = await Promise.all([reading, saving]);
		expect(titles(list)).toEqual(['Potage', 'Quiche', 'Tarte']);
	});

	describe('in a store', () => {
		test('reads again for the language it is given next', async () => {
			const { soup } = await shelved(bed);
			const language = new State('fr');
			const { made, unmount } = mounted(() => ({
				recipes: new Query(() =>
					Recipe.query()
						.in(language.value)
						.with('author')
						.orderBy('title'),
				),
				authors: new Query(() => Author.query().in(language.value)),
				found: new Count(() =>
					Recipe.query()
						.in(language.value)
						.where('title', 'LIKE', 'P%'),
				),
			}));
			const settle = async () => {
				flushSync();
				await made.recipes.settled();
				await made.authors.settled();
				return [titles(made.recipes), await made.found.settled()];
			};
			expect(await settle()).toEqual([['Bread', 'Potage', 'Tarte'], 1]);
			expect(made.authors.first!.language).toBe('fr');

			language.value = 'en';
			expect(await settle()).toEqual([['Apple pie', 'Bread', 'Soup'], 0]);
			expect(made.recipes.rows.at(-1)).toBe(soup);
			expect(made.recipes.first!.author!.language).toBe('en');
			expect(made.authors.first!.language).toBe('en');

			language.value = 'ar';
			await settle();
			expect(made.authors.first!.language).toBe('ar');
			await soup.update({ title: 'Pottage' });
			expect(titles(made.recipes)).toEqual([
				'Apple pie',
				'Bread',
				'Pottage',
			]);
			expect(made.found.current).toBe(1);
			unmount();
		});

		test('built again the same, keeps its list', async () => {
			await shelved(bed);
			const least = new State(1);
			const { made: query, unmount } = mounted(
				() =>
					new Query(() =>
						Recipe.query()
							.in('fr')
							.where('minutes', '>', Math.min(least.value, 2)),
					),
			);
			const list = await query.settled();
			least.value = 2;
			flushSync();
			expect(await query.settled()).not.toBe(list);
			const second = query.collection;
			bed.crate.calls.length = 0;
			least.value = 3;
			flushSync();
			expect(await query.settled()).toBe(second);
			expect(bed.crate.calls).toEqual([]);
			unmount();
		});
	});
});

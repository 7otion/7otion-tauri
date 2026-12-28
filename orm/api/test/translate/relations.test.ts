import { describe, expect, test } from 'bun:test';

import { Model } from '../../src/model/model';
import type { ModelQuery } from '../../src/query/model-query';
import { Column } from '../../src/schema/column';
import { Watch } from '../../test-kit/watch.svelte';
import { Author, Chapter, Note, Recipe, Step } from '../harness/cookbook';
import { refusal, refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';
import { shelved, versionOf } from '../harness/translated-shelf';

/** A recipe that also points at a model over a view: SQLite's own table of tables is one to any model. */
class Viewed extends Model<typeof Viewed.schema> {
	static readonly schema = this.define({
		table: 'sqlite_schema',
		columns: { rootpage: Column.integer().primary() },
		reads: () => [Recipe],
	});
}

class Viewing extends Recipe {
	declare viewed: Viewed | null;

	static override readonly relations = {
		...Recipe.relations,
		viewed: this.belongsTo(() => Viewed, { foreignKey: 'id' }),
	};
}

describe('the relations of a version', () => {
	const bed = TranslatedBed.use();
	const textsOf = (steps: Iterable<Step>) =>
		[...steps].map(({ text }) => text);

	describe('are of the versions of what the row points at', () => {
		test('one to one row, and one to many', async () => {
			const { soup, chop } = await shelved(bed);
			const recipe = await Recipe.query()
				.in('fr')
				.with('chapter', 'author', 'steps', 'opening')
				.whereKey(soup.id)
				.firstOrFail();
			expect(recipe.chapter!.title).toBe('Repas');
			expect(textsOf(recipe.steps)).toEqual(['Couper', 'Boil']);
			expect(recipe.opening!.text).toBe('Couper');
			expect(recipe.author!.name).toBe('Ann');
			const rows = [recipe.chapter!, recipe.author!, ...recipe.steps];
			expect(rows.map(({ language }) => language)).toEqual([
				'fr',
				'fr',
				'fr',
				'fr',
			]);
			expect(recipe.steps.first).toBe(await versionOf(chop));
			expect(recipe.opening).toBe(recipe.steps.first!);
		});

		test('many to many, from both sides', async () => {
			const { winter } = await shelved(bed);
			const recipes = await Recipe.query()
				.in('fr')
				.with('tags.recipes')
				.orderBy('id')
				.toArray();
			const [soup, pie, bread] = recipes as [Recipe, Recipe, Recipe];
			expect(soup.tags.map(({ label }) => label)).toEqual(['Hiver']);
			expect(soup.tags.first).toBe(await versionOf(winter));
			expect(pie.tags.first).toBe(soup.tags.first!);
			expect(bread.tags.length).toBe(0);
			expect(new Set(soup.tags.first!.recipes)).toEqual(
				new Set([soup, pie]),
			);
		});

		test('to rows of more than one model, and back', async () => {
			const { soup } = await shelved(bed);
			const notes = await Note.query()
				.in('fr')
				.with('target')
				.orderBy('id')
				.toArray();
			expect(notes.map(({ body }) => body)).toEqual([
				'Trop salé',
				'Finement',
			]);
			const [recipe, step] = notes.map(({ target }) => target);
			expect((recipe as Recipe).title).toBe('Potage');
			expect((step as Step).text).toBe('Couper');
			const french = await versionOf(soup);
			expect(recipe).toBe(french);
			const loaded = await french.load('notes');
			expect(loaded.rows).toEqual([notes[0]!]);
		});

		test('three deep, through a model that translates nothing', async () => {
			const { soup } = await shelved(bed);
			const step = await Step.query()
				.in('fr')
				.with('recipe.author.recipes.chapter')
				.where('text', 'Couper')
				.firstOrFail();
			const { author } = step.recipe!;
			expect(author!.language).toBe('fr');
			const titles = author!.recipes.map(({ title }) => title);
			expect(titles.sort()).toEqual(['Bread', 'Potage', 'Tarte']);
			expect(author!.recipes.includes(step.recipe!)).toBe(true);
			for (const recipe of author!.recipes)
				expect(recipe.chapter!.title).toBe('Repas');
			expect(await versionOf(soup)).toBe(step.recipe!);
		});
	});

	test('leave those of the row as they are', async () => {
		const { soup } = await shelved(bed);
		await soup.load('steps');
		const french = await versionOf(soup);
		expect(refusal(() => french.steps)).toContain(
			'Recipe (fr).steps is not loaded',
		);
		await french.load('steps');
		expect(textsOf(soup.steps)).toEqual(['Chop', 'Boil']);
		expect(textsOf(french.steps)).toEqual(['Couper', 'Boil']);
	});

	test('take one statement each, read in the language', async () => {
		const { chapter } = await shelved(bed);
		bed.crate.calls.length = 0;
		await Step.query().in('fr').with('recipe.chapter').toArray();
		const french = (table: string) =>
			`SELECT * FROM (SELECT * FROM \`_translation_versions_${table}\` ` +
			`WHERE \`$language\` = ?) AS \`${table}\``;
		expect(bed.crate.statements).toEqual([
			french('cookbook_steps'),
			`${french('cookbook_recipes')} WHERE \`cookbook_recipes\`.\`id\` IN (?, ?)`,
			`${french('cookbook_chapters')} WHERE \`cookbook_chapters\`.\`id\` IN (?)`,
		]);
		expect(bed.crate.calls.at(-1)!.params).toEqual(['fr', chapter.id]);
	});

	describe('under a constraint', () => {
		test('go by the texts shown', async () => {
			await shelved(bed);
			const chapter = await Chapter.query()
				.in('fr')
				.with({
					recipes: recipes =>
						recipes
							.where('title', '>', 'P')
							.orderBy('title', 'desc')
							.with({
								steps: steps => steps.where('text', 'Couper'),
							}),
				})
				.firstOrFail();
			expect(
				chapter.recipes.map(({ title, steps }) => [
					title,
					textsOf(steps),
				]),
			).toEqual([
				['Tarte', []],
				['Potage', ['Couper']],
			]);
		});

		test('may find rows by the related ones, and by a translation', async () => {
			await shelved(bed);
			const chapter = await Chapter.query()
				.in('fr')
				.with({
					recipes: recipes =>
						recipes
							.whereHas('steps', steps =>
								steps.where('text', 'Cuire'),
							)
							.whereTranslation('ar', 'missing', 'title'),
				})
				.firstOrFail();
			expect(chapter.recipes.map(({ title }) => title)).toEqual([
				'Tarte',
			]);
		});

		test('are read again under it', async () => {
			const { soup, chop } = await shelved(bed);
			const recipe = await Recipe.query()
				.in('fr')
				.with({ steps: steps => steps.where('text', 'Couper') })
				.whereKey(soup.id)
				.firstOrFail();
			await bed.translate(chop, 'text', 'fr', 'Hacher');
			await recipe.refresh();
			expect(recipe.steps.length).toBe(0);
		});
	});

	describe('loaded on a version', () => {
		test('give its rows, by a path too', async () => {
			const { soup } = await shelved(bed);
			const french = await versionOf(soup);
			const steps = await french.load('steps');
			expect(textsOf(steps)).toEqual(['Couper', 'Boil']);
			await french.load('author.recipes');
			expect(french.author!.recipes.includes(french)).toBe(true);
			expect(await french.load('steps')).toBe(steps);
		});

		test('in a transaction, show what that wrote until it ends', async () => {
			const { soup, chop } = await shelved(bed);
			const french = await versionOf(soup);
			await (await versionOf(chop)).load('recipe');
			await french.load('steps');
			await Model.database.transaction(async tx => {
				await chop.in('fr').update({ text: 'Hacher' }, tx);
				const own = await Recipe.query()
					.in('fr')
					.with('steps')
					.whereKey(soup.id)
					.firstOrFail(tx);
				expect(textsOf(own.steps)).toEqual(['Hacher', 'Boil']);
			});
			expect(textsOf(french.steps)).toEqual(['Hacher', 'Boil']);
		});
	});

	test('are read from a draft as well', async () => {
		const { soup } = await shelved(bed);
		const french = await versionOf(soup);
		await french.load('chapter');
		expect(french.draft().chapter!.title).toBe('Repas');
	});

	describe('ask about related rows by their French texts', () => {
		const titles = (query: ModelQuery<Recipe>) =>
			query.orderBy('title').pluck('title');

		test('of each kind of relation', async () => {
			await shelved(bed);
			const french = () => Recipe.query().in('fr');
			expect(
				await titles(
					french().whereHas('steps', q => q.where('text', 'Couper')),
				),
			).toEqual(['Potage']);
			expect(
				await titles(
					french().whereHas('steps', q => q.where('text', 'Chop')),
				),
			).toEqual([]);
			expect(
				await titles(
					french().whereHas('chapter', q =>
						q.where('title', 'Repas'),
					),
				),
			).toEqual(['Bread', 'Potage', 'Tarte']);
			expect(
				await titles(
					french().whereHas('tags', q => q.where('label', 'Hiver')),
				),
			).toEqual(['Potage', 'Tarte']);
			expect(
				await titles(
					french().whereHas('notes', q =>
						q.where('body', 'Trop salé'),
					),
				),
			).toEqual(['Potage']);
			expect(await titles(french().whereDoesntHave('steps'))).toEqual([
				'Bread',
			]);
		});

		test('beside another condition, within a group, and further down', async () => {
			await shelved(bed);
			const french = () => Recipe.query().in('fr');
			expect(
				await titles(
					french()
						.where('title', 'Bread')
						.orWhereHas('steps', q => q.where('text', 'Cuire')),
				),
			).toEqual(['Bread', 'Tarte']);
			expect(
				await titles(
					french().where(group =>
						group
							.whereHas('tags', q => q.where('label', 'Hiver'))
							.whereNot('title', 'Tarte'),
					),
				),
			).toEqual(['Potage']);
			expect(
				await Author.query()
					.in('fr')
					.whereHas('recipes.steps', q => q.where('text', 'Cuire'))
					.count(),
			).toBe(1);
			expect(
				await Author.query()
					.in('fr')
					.whereHas('recipes.steps', q => q.where('text', 'Bake'))
					.count(),
			).toBe(0);
		});

		test('from the rows themselves, in the language named', async () => {
			const { soup } = await shelved(bed);
			const found = await Recipe.query()
				.whereHas('steps', q => q.in('fr').where('text', 'Couper'))
				.whereHas('tags', q => q.where('label', 'Winter'))
				.toArray();
			expect(found).toEqual([soup]);
		});
	});

	test('read in markup, follow', async () => {
		const { soup, pie, chop, boil } = await shelved(bed);
		const french = await Recipe.query()
			.in('fr')
			.with('steps', 'chapter')
			.whereKey(soup.id)
			.firstOrFail();
		const shown = new Watch(() => [
			french.chapter?.title,
			...textsOf(french.steps),
		]);
		await (await versionOf(boil)).update({ text: 'Bouillir' });
		await chop.update({ recipe_id: pie.id });
		const drinks = await Chapter.create({ title: 'Drinks' });
		await soup.update({ chapter_id: drinks.id });
		await soup.delete();
		expect(shown.seen.filter((_, at) => at > 0).at(0)).toEqual([
			'Repas',
			'Couper',
			'Bouillir',
		]);
		expect(shown.seen).toContainEqual(['Repas', 'Bouillir']);
		expect(shown.seen).toContainEqual(['Drinks', 'Bouillir']);
		expect(shown.last.slice(1)).toEqual([]);
		shown.stop();
	});

	describe('refuse', () => {
		test('rows in another language than the row', async () => {
			await shelved(bed);
			const steps = (language: string) => ({
				steps: (query: ModelQuery<Step>) => query.in(language),
			});
			const own = Recipe.query();
			for (const work of [
				own.with(steps('fr')).toArray(),
				own.in('fr').with(steps('en')).toArray(),
				own.in('fr').with(steps('ar')).get(),
			])
				expect(await refused(work)).toContain(
					"The constraint on 'steps' reads Step",
				);
			for (const query of [
				own.with(steps('en')),
				own.in('fr').with(steps('fr')),
			])
				expect(await query.toArray()).toHaveLength(3);
		});

		test('a language the file has not, and the main one for a translation', async () => {
			await shelved(bed);
			const load = (
				constraint: (query: ModelQuery<Recipe>) => ModelQuery<Recipe>,
			) => refused(Chapter.query().with({ recipes: constraint }).get());
			expect(await load(q => q.withLanguages('de'))).toContain(
				"no language 'de'",
			);
			expect(
				await load(q => q.whereTranslation('de', 'missing')),
			).toContain("no language 'de'");
			expect(
				await load(q => q.whereTranslation('en', 'missing')),
			).toContain("'en' is the main language");
			expect(
				await load(q =>
					q.with({ steps: steps => steps.withLanguages('de') }),
				),
			).toContain("no language 'de'");
			expect(
				await refused(
					Note.query()
						.with({ target: q => q.withLanguages('de') })
						.toArray(),
				),
			).toContain("no language 'de'");
		});

		test('a model over a view, which has no versions', async () => {
			const { soup } = await shelved(bed);
			await Viewing.query().with('viewed').toArray();
			const viewing = Viewing.query().in('fr').whereKey(soup.id);
			const french = await viewing.firstOrFail();
			for (const work of [
				() => viewing.with('viewed').toArray(),
				() => viewing.whereHas('viewed').toArray(),
				() => french.load('viewed'),
			])
				expect(await refused(work())).toContain(
					'Viewed is read from a view',
				);
		});
	});

	test('of a subclass are its own, and those it adds', async () => {
		const { soup } = await shelved(bed);
		const french = await Viewing.query()
			.in('fr')
			.with('steps')
			.whereKey(soup.id)
			.firstOrFail();
		expect(french).toBeInstanceOf(Viewing);
		expect(textsOf(french.steps)).toEqual(['Couper', 'Boil']);
	});
});

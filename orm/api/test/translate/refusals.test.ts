import { describe, expect, test } from 'bun:test';

import { Statement } from '../../src/database/statement';
import { Model } from '../../src/model/model';
import type { ModelClass } from '../../src/model/types';
import { Column } from '../../src/schema/column';
import { rejection } from '../../test-kit/rejection';
import { Author, Chapter, Recipe, Tip } from '../harness/cookbook';
import { refusal, refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';
import { until } from '../harness/until';

describe('what a version of a row refuses', () => {
	const bed = TranslatedBed.use();

	test('a column that is not translated', async () => {
		const { french } = await bed.soup();
		bed.crate.calls.length = 0;
		for (const message of [
			refusal(() => (french.draft().minutes = 5)),
			refusal(() => french.fill({ minutes: 5 })),
			await refused(french.update({ title: 'Soupe', minutes: 5 })),
			await refused(french.update({ id: 5 })),
		]) {
			expect(message).toContain('Recipe (fr).');
			expect(message).toContain('Change it on the row itself');
		}
		expect(bed.crate.calls).toEqual([]);
		expect(french.isDirty).toBe(false);
	});

	test('an edit in place of one', async () => {
		await bed.open();
		const tip = await Tip.create({ text: 'Taste', tags: ['quick'] });
		await tip.loadLanguages('fr');
		const draft = tip.in('fr').draft();
		expect(() => draft.tags!.push('new')).toThrow(TypeError);
		expect(draft.tags).toEqual(['quick']);
		expect(tip.in('fr').isDirty).toBe(false);
	});

	test('every column of a table that translates nothing', async () => {
		await bed.open();
		const ann = await Author.create({ name: 'Ann' });
		await ann.loadLanguages('fr');
		expect(await refused(ann.in('fr').update({ name: 'Anne' }))).toContain(
			'Author (fr).name is not translated',
		);
	});

	test('to be created or deleted', async () => {
		const { french } = await bed.soup();
		const versions = french.constructor as unknown as typeof Recipe;
		bed.crate.calls.length = 0;
		for (const making of [
			versions.create({ title: 'Soupe' }),
			versions.createMany([{ title: 'Soupe' }]),
			new versions().save(),
		]) {
			expect(await refused(making)).toContain('Create the row itself');
		}
		for (const removing of [
			french.delete(),
			Recipe.deleteMany([french]),
			versions.query().delete(),
		]) {
			expect(await refused(removing)).toContain('Delete the row itself');
		}
		expect(bed.crate.statements.join()).not.toMatch(/INSERT|DELETE/);
		expect(french.exists).toBe(true);
	});

	test('to be written as the row it is of', async () => {
		const { soup, french } = await bed.soup();
		french.draft().title = 'Soupe';
		expect(await refused(Recipe.updateMany([soup, french]))).toContain(
			'Save it on its own',
		);
		const chapter = await Chapter.query().firstOrFail();
		expect(await refused(chapter.sync('recipes', [french]))).toContain(
			"no member of 'recipes'",
		);
		await soup.refresh();
		expect(soup.title).toBe('Soup');
		expect(french.isDirty).toBe(true);
	});

	test('to be given the members of a relation, which the row has', async () => {
		const { french } = await bed.soup();
		bed.crate.calls.length = 0;
		expect(await refused(french.sync('steps', []))).toContain(
			'Sync it on the row it is a version of',
		);
		expect(bed.crate.calls).toEqual([]);
	});

	test('a save once its row was deleted, and takes one when it is back', async () => {
		const { database, soup, french } = await bed.soup();
		await soup.delete();
		french.draft().title = 'Soupe';
		expect(await refused(french.save())).toContain('Create the row itself');
		await database.history.undo();
		await french.update({ title: 'Soupe' });
		expect(french.title).toBe('Soupe');
	});

	test('a save once its row was deleted past the page', async () => {
		const { soup, french } = await bed.soup();
		await bed.told(`DELETE FROM cookbook_recipes WHERE id = ${soup.id}`);
		await until(() => !french.exists);
		french.$stands(true);
		const saving = french.update({ title: 'Soupe' });
		expect((await rejection(saving)).message).toContain(
			'1 of 1 cookbook_recipes rows no longer exist',
		);
		expect(french.title).toBe('Soup');
	});

	test('a save once its language was removed', async () => {
		const { database, french } = await bed.soup();
		await database.languages.remove('fr');
		expect(await refused(french.update({ title: 'Soupe' }))).toContain(
			"languages.add('fr')",
		);
	});

	test('a save in a transaction that removed its language', async () => {
		const { database, french } = await bed.soup();
		const removing = database.transaction(async tx => {
			await database.languages.remove('fr', tx);
			await french.update({ title: 'Soupe' }, tx);
		});
		expect((await rejection(removing)).message).toContain(
			'no longer exist',
		);
		expect([french.title, french.exists]).toEqual(['Soup', true]);
	});

	test('a class of versions keeps its column rules in a query’s update', async () => {
		const { french } = await bed.soup();
		const versions = french.constructor as unknown as ModelClass<Recipe>;
		expect(
			await refused(versions.query().update({ minutes: 5 })),
		).toContain('not translated');
	});

	test('what is asked of a translation, where the row itself is asked', async () => {
		const { soup } = await bed.soup();
		bed.crate.calls.length = 0;
		for (const message of [
			refusal(() => soup.translationStatus('title')),
			refusal(() => soup.madeFrom('title')),
			await refused(soup.confirm('title')),
			await refused(soup.clear('title')),
		])
			expect(message).toContain(
				"Ask the row in another language: row.in('fr')",
			);
		expect(bed.crate.calls).toEqual([]);
	});

	test('what is asked of the translation of a column that has none', async () => {
		const { soup, french } = await bed.soup();
		const ann = await Author.query().withLanguages('fr').firstOrFail();
		french.draft().title = 'Soupe';
		bed.crate.calls.length = 0;
		for (const message of [
			refusal(() => french.translationStatus('minutes')),
			refusal(() => french.madeFrom('id')),
			await refused(french.confirm('minutes')),
			await refused(french.clear('minutes')),
			await refused(soup.confirmTranslations('minutes')),
		])
			expect(message).toContain('is not translated');
		expect(refusal(() => ann.in('fr').translationStatus('name'))).toContain(
			'Author (fr) has no translated column',
		);
		expect(bed.crate.calls).toEqual([]);
		expect(french.isDirty).toBe(true);
	});

	test('to confirm the translations of every language', async () => {
		const { french } = await bed.soup();
		expect(await refused(french.confirmTranslations('title'))).toContain(
			"say confirm('title') here",
		);
	});

	test('a confirmation or a clearing once its row was deleted', async () => {
		const { database, soup, french } = await bed.soup('Soupe');
		const writings = [
			() => french.confirm('title'),
			() => french.clear('title'),
		];
		await soup.delete();
		for (const writing of writings)
			expect(await refused(writing())).toContain('not in the database');

		await database.history.undo();
		await database.run(new Statement('DELETE FROM cookbook_recipes'));
		for (const writing of writings)
			expect(await refused(writing())).toContain('no longer exist');
	});

	test('a column or relation named as a member of translations is', () => {
		for (const name of [
			'translationStatus',
			'madeFrom',
			'confirm',
			'clear',
			'confirmTranslations',
		]) {
			const columns = {
				id: Column.integer().primary(),
				[name]: Column.text(),
			};
			expect(
				refusal(() => Model.define({ table: 'taken', columns })),
			).toContain(`'${name}' cannot name a column or relation`);
		}
	});
});

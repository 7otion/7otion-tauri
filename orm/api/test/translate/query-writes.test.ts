import { describe, expect, test } from 'bun:test';

import { DatabaseError } from '../../src/errors';
import { Model } from '../../src/model/model';
import { rejection } from '../../test-kit/rejection';
import { Author, Chapter, Recipe } from '../harness/cookbook';
import { refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';
import { shelved, versionOf } from '../harness/translated-shelf';

describe('writing through a query in a language', () => {
	const bed = TranslatedBed.use();
	const french = () => Recipe.query().in('fr');

	test('gives the rows it matches a translation, and no other', async () => {
		const { soup, pie, bread } = await shelved(bed);
		bed.crate.calls.length = 0;
		expect(
			await french()
				.where('title', 'Potage')
				.orWhereHas('steps', steps => steps.where('text', 'Cuire'))
				.update({ title: 'Plat', about: 'Bon' }),
		).toBe(2);
		expect(bed.crate.statements.join('\n')).not.toMatch(
			/(UPDATE|INTO|FROM) `cookbook_recipes` (SET|WHERE)/,
		);

		const rows = await Recipe.query()
			.withLanguages('fr')
			.orderBy('id')
			.toArray();
		expect(rows.map(({ title }) => title)).toEqual([
			'Soup',
			'Apple pie',
			'Bread',
		]);
		expect(rows.map(row => row.in('fr').title)).toEqual([
			'Plat',
			'Plat',
			'Bread',
		]);
		expect(
			rows.map(row => row.in('fr').translationStatus('title')),
		).toEqual(['current', 'current', 'missing']);
		expect([soup, pie, bread].map(({ about }) => about)).toEqual([
			'Warm',
			'Sweet',
			null,
		]);
	});

	test('is one step of the history, and one write to its events', async () => {
		const { soup, pie } = await shelved(bed);
		const told: string[][] = [];
		Recipe.registerEvent('update:after', written => {
			told.push(written.map(([recipe]) => String(recipe.language)));
		});
		await french()
			.where('minutes', '<', 100)
			.update({ title: ' Plat ' as never });
		Recipe.registerEvent('update:after', null);
		expect(told).toEqual([['fr', 'fr']]);
		expect((await versionOf(soup)).title).toBe(' Plat ');
		await Model.database.history.undo();
		expect(soup.in('fr').title).toBe('Potage');
		expect((await versionOf(pie)).title).toBe('Tarte');
	});

	test('takes translations away with nothing', async () => {
		const { soup } = await shelved(bed);
		await french().where('title', 'Potage').update({ about: '' });
		await french()
			.where('about', 'Warm')
			.update({ title: null as never });
		const version = await versionOf(soup);
		expect([version.title, version.translationStatus('about')]).toEqual([
			'Soup',
			'missing',
		]);
	});

	test('keeps nothing of one that breaks a rule', async () => {
		const { chapter } = await shelved(bed);
		await Chapter.create({ title: 'Snacks' });
		const error = await rejection(
			Chapter.query().in('fr').update({ title: 'Encas' }),
		);
		expect(error).toBeInstanceOf(DatabaseError);
		expect((error as DatabaseError).columns).toEqual(['title']);
		expect((await versionOf(chapter)).title).toBe('Repas');
	});

	test('refuses a column that is not translated, and to delete', async () => {
		await shelved(bed);
		const writing = async (work: Promise<unknown>) => {
			const message = await refused(work);
			expect(bed.crate.statements.join()).not.toMatch(
				/INSERT|UPDATE|DELETE/,
			);
			return message;
		};
		bed.crate.calls.length = 0;
		expect(await writing(french().update({ minutes: 5 }))).toContain(
			'Recipe (fr).minutes is not translated',
		);
		expect(
			await writing(Author.query().in('fr').update({ name: 'Anne' })),
		).toContain('Author (fr).name is not translated');
		expect(await writing(french().delete())).toContain(
			'Delete the row itself',
		);
		expect(
			await writing(french().where('title', 'nothing').delete()),
		).toContain('Delete the row itself');
		expect(await french().count()).toBe(3);
	});
});

import { describe, expect, test } from 'bun:test';

import type { MovedRow } from '../../src/history/types';
import { Chapter, Recipe } from '../harness/cookbook';
import { TranslatedBed } from '../harness/translated';

describe('the history of a translation', () => {
	const bed = TranslatedBed.use();

	const told = (rows: readonly MovedRow[]) =>
		rows.map(({ kind, model }) => [
			kind,
			model.language,
			(model as Recipe).title,
		]);

	test('undoes and redoes a save, and says which version it was', async () => {
		const { database, french } = await bed.soup();
		await french.update({ title: 'Soupe', about: 'Au sujet' });
		const undone = await database.history.undo();
		expect(told(undone)).toEqual([['updated', 'fr', 'Soup']]);
		expect(undone[0]!.model).toBe(french);
		expect(french.draft().title).toBeNull();

		const redone = await database.history.redo();
		expect(told(redone)).toEqual([['updated', 'fr', 'Soupe']]);
		expect(french.draft().title).toBe('Soupe');
	});

	test('undoes an emptying', async () => {
		const { database, french } = await bed.soup();
		await french.update({ title: 'Soupe' });
		await french.update({ title: '' });
		expect(told(await database.history.undo())).toEqual([
			['updated', 'fr', 'Soupe'],
		]);
		expect(french.draft().title).toBe('Soupe');
	});

	test('reads the version where nobody held it', async () => {
		const database = await bed.open();
		const [soup] = (await bed.recipes('Soup')) as [Recipe];
		await bed.translate(soup, 'title', 'fr', 'Soupe');
		const moved = await database.history.undo();
		expect(told(moved)).toEqual([['updated', 'fr', 'Soup']]);
		await soup.loadLanguages('fr');
		expect(soup.in('fr')).toBe(moved[0]!.model as Recipe);
	});

	test('names a row and its texts apart', async () => {
		const { database, soup, french } = await bed.soup();
		await database.transaction(async tx => {
			await soup.update({ title: 'Broth' }, tx);
			await french.update({ title: 'Bouillon' }, tx);
		});
		const { history } = database;
		const row = {
			table: 'cookbook_recipes',
			model: Recipe,
			key: { id: soup.id },
			kind: 'updated',
		};
		const byLanguage = (rows: { language: string | null }[]) =>
			[...rows].sort((a, b) => a.language!.localeCompare(b.language!));
		const changes = await history.changes(history.current);
		expect(byLanguage(changes)).toEqual([
			{
				...row,
				language: 'en',
				before: { title: 'Soup' },
				after: { title: 'Broth' },
			},
			{
				...row,
				language: 'fr',
				before: { title: null, title$from: null },
				after: { title: 'Bouillon', title$from: 'Broth' },
			},
		] as never);

		const made = history.current;
		await french.update({ title: 'Potage' });
		expect(await history.compare(history.current, made)).toEqual([
			{
				...row,
				language: 'fr',
				before: { title: 'Potage' },
				after: { title: 'Bouillon' },
			},
		] as never);
		expect(told(await history.goTo(made - 1))).toEqual([
			['updated', 'en', 'Soup'],
			['updated', 'fr', 'Soup'],
		]);
	});

	test('a row that comes back with its texts is told as both', async () => {
		const { database, soup } = await bed.soup('Soupe');
		await soup.delete();
		expect(told(await database.history.undo())).toEqual([
			['created', 'en', 'Soup'],
			['updated', 'fr', 'Soupe'],
		]);
		expect(told(await database.history.redo())).toEqual([
			['deleted', 'en', 'Soup'],
		]);
	});

	test('taking back a save that was saved over is a clash on the text', async () => {
		const { database, soup, french } = await bed.soup();
		const { history } = database;
		await french.update({ title: 'Soupe' });
		const first = history.current;
		await french.update({ title: 'Potage' });
		const second = history.current;
		await french.update({ title: 'Velouté' });

		const row = {
			table: 'cookbook_recipes',
			model: Recipe,
			key: { id: soup.id },
			language: 'fr',
			reason: 'changed',
			others: [],
		};
		const { rows, clashes } = await history.takeBack(second);
		expect(rows).toEqual([]);
		expect(clashes).toEqual([
			{
				...row,
				id: expect.any(String),
				column: 'title',
				now: 'Velouté',
				step: 'Soupe',
			},
		] as never);
		expect(french.title).toBe('Velouté');
		const kept = await history.takeBack(second, {
			choices: clashes.map(({ id }) => ({ id, keep: 'step' })),
		});
		expect(told(kept.rows)).toEqual([['updated', 'fr', 'Soupe']]);
		await french.update({ title: 'Velouté' });

		const whole = await history.takeBack(first);
		expect(whole.clashes).toEqual([
			{
				...row,
				id: expect.any(String),
				column: null,
				now: { title: 'Velouté', title$from: 'Soup' },
				step: { title: null, title$from: null },
			},
		] as never);
		const left = await history.takeBack(first, {
			choices: whole.clashes.map(({ id }) => ({ id, keep: 'now' })),
		});
		expect([left.rows, french.title]).toEqual([[], 'Velouté']);
		await history.takeBack(first, {
			choices: whole.clashes.map(({ id }) => ({ id, keep: 'step' })),
		});
		expect(french.title).toBe('Soup');
	});

	test('a unique text another row has by now names that row', async () => {
		const database = await bed.open();
		const { history } = database;
		await Chapter.createMany([{ title: 'Soups' }, { title: 'Stews' }]);
		const [soups, stews] = (await Chapter.query()
			.withLanguages('fr')
			.orderBy('title')
			.toArray()) as [Chapter, Chapter];
		await soups.in('fr').update({ title: 'Plats' });
		const made = history.current;
		await history.takeBack(made);
		await stews.in('fr').update({ title: 'Plats' });

		const { clashes } = await history.bringBack(made);
		expect(clashes).toMatchObject([
			{
				reason: 'taken',
				table: 'cookbook_chapters',
				key: { id: soups.id },
				language: 'fr',
				others: [
					{
						table: 'cookbook_chapters',
						model: Chapter,
						key: { id: stews.id },
						language: 'fr',
					},
				],
			},
		]);
	});
});

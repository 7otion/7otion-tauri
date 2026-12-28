import { afterEach, describe, expect, test } from 'bun:test';

import { DatabaseError } from '../../src/errors';
import { ANY_MOMENT, type ModelEvent } from '../../src/events/events';
import type { Written } from '../../src/model/types';
import { rejection } from '../../test-kit/rejection';
import { Chapter, Note, Recipe, Tip } from '../harness/cookbook';
import { refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';

const EVENTS = (['save', 'update', 'create', 'delete'] as const).flatMap(verb =>
	ANY_MOMENT.map(moment => `${verb}:${moment}` as ModelEvent),
);

describe('the rules of a column hold for its translations', () => {
	const bed = TranslatedBed.use();
	afterEach(() => {
		for (const event of EVENTS) Recipe.registerEvent(event, null);
	});

	test('its mutator', async () => {
		const { french } = await bed.soup();
		french.draft().title = '  Soupe ';
		expect(french.draft().title).toBe('Soupe');
		await french.update({ title: ' Potage' });
		expect(french.title).toBe('Potage');
		french.draft().title = '  ';
		await french.save();
		expect(french.title).toBe('Soup');
	});

	test('the values it takes', async () => {
		await bed.open();
		const tip = await Tip.create({ text: 'Taste', level: 'easy' });
		await tip.loadLanguages('fr');
		const saving = tip.in('fr').update({ level: 'moyen' as never });
		expect(await refused(saving)).toContain(
			'Tip (fr).level cannot be written as "moyen"',
		);
		expect(tip.in('fr').level).toBe('easy');
	});

	test('a handler that refuses a long text', async () => {
		const { french } = await bed.soup();
		Recipe.registerEvent('save:before', written => {
			for (const [, changes] of written)
				if ((changes.title?.to ?? '').length > 10)
					throw new Error('too long');
		});
		french.draft().title = 'Une soupe bien trop longue';
		expect((await rejection(french.save())).message).toBe('too long');
		expect(french.title).toBe('Soup');
		expect(french.isDirty).toBe(true);
		french.draft().title = 'Soupe';
		await french.save();
		expect(french.title).toBe('Soupe');
	});

	test('its events are those of an update, told of the version and its texts', async () => {
		const { french } = await bed.soup();
		const heard: unknown[] = [];
		for (const event of EVENTS) {
			Recipe.registerEvent(event, (written: Written<Recipe>) => {
				for (const [model, changes] of written)
					heard.push([event, model === french, changes]);
			});
		}
		const events = [
			'save:before',
			'update:before',
			'update:after',
			'save:after',
			'update:committed',
			'save:committed',
		];

		await french.update({ title: 'Soupe' });
		const made = { title: { from: null, to: 'Soupe' } };
		expect(heard.splice(0)).toEqual(
			events.map(event => [event, true, made]),
		);
		french.draft().title = '';
		await french.save();
		expect(heard.splice(0)).toEqual(
			events.map(event => [
				event,
				true,
				// Before it is sent, it is what the draft holds.
				{
					title: {
						from: 'Soupe',
						to: event.endsWith(':before') ? '' : null,
					},
				},
			]),
		);
	});

	test('a handler hears of the commit after it, by language', async () => {
		const { database, soup, french } = await bed.soup();
		const heard: unknown[] = [];
		Recipe.registerEvent('save:committed', written => {
			for (const [{ language, title }] of written)
				heard.push([language, title]);
		});
		await database.transaction(async tx => {
			await french.update({ title: 'Soupe' }, tx);
			await soup.update({ title: 'Broth' }, tx);
			expect(heard).toEqual([]);
		});
		expect(heard).toEqual([
			['fr', 'Soupe'],
			['en', 'Broth'],
		]);
	});

	test('what a handler sets on the draft is saved with it', async () => {
		const { french } = await bed.soup();
		Recipe.registerEvent('save:before', written => {
			for (const [recipe] of written)
				recipe.draft().about = `En ${recipe.language}`;
		});
		await french.update({ title: 'Soupe' });
		expect([french.title, french.about]).toEqual(['Soupe', 'En fr']);
		expect(french.isDirty).toBe(false);
	});

	test('one note says it of a recipe, named by the app’s column', async () => {
		await bed.open();
		const note = (target_id: number, body: string) => ({
			target_kind: 'recipe',
			target_id,
			body,
		});
		const [salty, sweet, sour] = (await Note.createMany([
			note(1, 'Salty'),
			note(1, 'Sweet'),
			note(2, 'Sour'),
		])) as [Note, Note, Note];
		for (const row of [salty, sweet, sour]) await row.loadLanguages('fr');
		await salty.in('fr').update({ body: 'Salé' });
		const saving = sweet.in('fr').update({ body: 'Salé' });
		expect(await rejection(saving)).toMatchObject({
			code: 'unique',
			columns: ['body'],
		});
		expect(sweet.in('fr').translationStatus('body')).toBe('missing');
		await sour.in('fr').update({ body: 'Salé' });
		expect(sour.in('fr').body).toBe('Salé');
	});

	describe('unique', () => {
		async function chapters(): Promise<[Chapter, Chapter]> {
			await bed.open();
			await Chapter.createMany([{ title: 'Soups' }, { title: 'Stews' }]);
			const [soups, stews] = await Chapter.query()
				.withLanguages('fr', 'ar')
				.orderBy('title')
				.toArray();
			await soups!.in('fr').update({ title: 'Soupes' });
			return [soups!, stews!];
		}

		test('within a language, and named by the app’s column', async () => {
			const [, stews] = await chapters();
			const french = stews.in('fr');
			french.draft().title = 'SOUPES';
			const error = (await rejection(french.save())) as DatabaseError;
			expect(error).toBeInstanceOf(DatabaseError);
			expect([error.code, error.columns]).toEqual(['unique', ['title']]);
			expect([french.title, french.draft().title]).toEqual([
				'Stews',
				'SOUPES',
			]);
			expect(french.isDirty).toBe(true);
			await french.refresh();
			expect(french.title).toBe('Stews');
		});

		test('and not beyond it', async () => {
			const [soups, stews] = await chapters();
			await stews.in('ar').update({ title: 'Soupes' });
			await stews.update({ title: 'Soupes' });
			expect([
				soups.in('fr').title,
				stews.in('ar').title,
				stews.title,
				stews.in('fr').title,
			]).toEqual(['Soupes', 'Soupes', 'Soupes', 'Soupes']);
		});
	});
});

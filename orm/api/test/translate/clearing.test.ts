import { afterEach, describe, expect, test } from 'bun:test';

import { ANY_MOMENT, type ModelEvent } from '../../src/events/events';
import type { Written } from '../../src/model/types';
import { rejection } from '../../test-kit/rejection';
import { Recipe } from '../harness/cookbook';
import { LateAnswers } from '../harness/late-answers';
import { TranslatedBed } from '../harness/translated';

const EVENTS = (['save', 'update', 'create', 'delete'] as const).flatMap(verb =>
	ANY_MOMENT.map(moment => `${verb}:${moment}` as ModelEvent),
);

describe('clearing a translation', () => {
	const bed = TranslatedBed.use();
	const late = LateAnswers.use(() => bed.crate);
	afterEach(() => {
		for (const event of EVENTS) Recipe.registerEvent(event, null);
	});

	test('takes it away, and undo brings it back', async () => {
		const { database, soup, french } = await bed.soup('Soupe');
		await soup.update({ title: 'Broth' });
		expect(await french.clear('title')).toBe(french);
		expect(french.title).toBe('Broth');
		expect(french.draft().title).toBeNull();
		expect(french.translationStatus('title')).toBe('missing');
		await database.history.undo();
		expect([french.title, french.translationStatus('title')]).toEqual([
			'Soupe',
			'outdated',
		]);
	});

	test('is told to the events as a save of nothing', async () => {
		const { french } = await bed.soup('Soupe');
		const heard: unknown[] = [];
		for (const event of EVENTS) {
			Recipe.registerEvent(event, (written: Written<Recipe>) => {
				for (const [model, changes] of written)
					heard.push([event, model === french, changes]);
			});
		}
		await french.clear('title');
		expect(heard).toEqual(
			[
				'save:before',
				'update:before',
				'update:after',
				'save:after',
				'update:committed',
				'save:committed',
			].map(event => [
				event,
				true,
				{ title: { from: 'Soupe', to: null } },
			]),
		);
	});

	test('that is missing writes nothing, and drops the edit of it', async () => {
		const { french } = await bed.soup();
		french.draft().title = 'Soupe';
		french.draft().about = 'Au sujet';
		bed.crate.calls.length = 0;
		await french.clear('title');
		expect(bed.crate.calls).toEqual([]);
		expect(french.getDirty()).toEqual(['about']);
		expect(french.draft().title).toBeNull();
	});

	test('drops the unsaved edit with it, and no other', async () => {
		const { french } = await bed.soup('Soupe');
		french.draft().title = 'Potage';
		french.draft().about = 'Au sujet';
		await french.clear('title');
		expect(french.draft().title).toBeNull();
		expect(french.getDirty()).toEqual(['about']);
	});

	test('keeps what is typed while it runs', async () => {
		const { french } = await bed.soup('Soupe');
		french.draft().title = 'Potage';
		const answer = late.keep('DELETE');
		const clearing = french.clear('title');
		await answer.given;
		french.draft().title = 'Velouté';
		answer.release();
		await clearing;
		expect(french.translationStatus('title')).toBe('missing');
		expect(french.getPending()).toEqual({
			title: { from: null as never, to: 'Velouté' },
		});
	});

	test('that a handler refuses leaves the text and the edit', async () => {
		const { french } = await bed.soup('Soupe');
		french.draft().title = 'Potage';
		Recipe.registerEvent('save:before', () => {
			throw new Error('no');
		});
		expect((await rejection(french.clear('title'))).message).toBe('no');
		expect(french.title).toBe('Soupe');
		expect(french.draft().title).toBe('Potage');
	});

	test('in a transaction that rolls back is undone, the edit too', async () => {
		const { database, french } = await bed.soup('Soupe');
		french.draft().title = 'Potage';
		await rejection(
			database.transaction(async tx => {
				await french.clear('title', tx);
				expect([
					french.translationStatus('title'),
					french.isDirty,
				]).toEqual(['missing', false]);
				throw new Error('stop');
			}),
		);
		expect(french.title).toBe('Soupe');
		expect(french.draft().title).toBe('Potage');
		expect(french.translationStatus('title')).toBe('current');
	});
});

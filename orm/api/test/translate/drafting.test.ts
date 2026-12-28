import { afterEach, describe, expect, test } from 'bun:test';

import { Model } from '../../src/model/model';
import { Watch } from '../../test-kit/watch.svelte';
import { Tip } from '../harness/cookbook';
import { TranslatedBed } from '../harness/translated';

describe('the draft of a version', () => {
	const bed = TranslatedBed.use();
	const watches: Watch<unknown>[] = [];
	afterEach(() => {
		for (const made of watches.splice(0)) made.stop();
	});

	function watch<T>(read: () => T): Watch<T> {
		const made = new Watch(read);
		watches.push(made);
		return made;
	}

	test('is empty while there is no translation, and holds it once there is', async () => {
		const { soup, french } = await bed.soup();
		expect(french.title).toBe('Soup');
		expect(french.draft().title).toBeNull();
		expect(french.draft().minutes).toBe(40);

		await bed.translate(soup, 'title', 'fr', 'Soupe');
		await soup.loadLanguages('fr');
		expect([french.title, french.draft().title]).toEqual([
			'Soupe',
			'Soupe',
		]);
		expect(french.isDirty).toBe(false);
	});

	test('takes a text, which the version does not show before it is saved', async () => {
		const { soup, french } = await bed.soup();
		const title = watch(() => french.title);
		const field = watch(() => french.draft().title as string | null);
		const dirty = watch(() => [french.isDirty, soup.isDirty]);
		french.draft().title = 'Soupe';

		expect(french.getDirty()).toEqual(['title']);
		expect(french.getPending()).toEqual({
			title: { from: null, to: 'Soupe' },
		} as never);
		expect(new Set(title.seen)).toEqual(new Set(['Soup']));
		expect(field.seen).toEqual([null, 'Soupe']);
		expect(dirty.seen).toEqual([
			[false, false],
			[true, false],
		]);
		expect(Model.unsaved()).toEqual([french]);

		french.discard();
		expect(field.last).toBeNull();
		expect(dirty.last).toEqual([false, false]);
		expect(Model.unsaved()).toEqual([]);
	});

	test('counts the words of the base text as a translation', async () => {
		const { french } = await bed.soup();
		french.draft().title = 'Soup';
		expect(french.getPending()).toEqual({
			title: { from: null, to: 'Soup' },
		} as never);
	});

	test('does not count an empty text where there is none', async () => {
		const { french } = await bed.soup();
		for (const empty of ['', null]) {
			french.draft().title = empty as string;
			french.draft().about = empty;
			expect([french.isDirty, french.getDirty()]).toEqual([false, []]);
		}
		bed.crate.calls.length = 0;
		await french.save();
		await french.update({ title: '' });
		expect(bed.crate.statements).toEqual([]);
	});

	test('counts an emptied translation', async () => {
		const { french } = await bed.soup('Soupe');
		french.draft().title = '';
		expect(french.getPending()).toEqual({
			title: { from: 'Soupe', to: '' },
		} as never);
		french.draft().title = 'Soupe';
		expect(french.isDirty).toBe(false);
	});

	test('keeps an edit while the base text changes under it', async () => {
		const { soup, french } = await bed.soup();
		french.draft().title = 'Soupe';
		await soup.update({ title: 'Broth' });
		expect([french.title, french.draft().title]).toEqual([
			'Broth',
			'Soupe',
		]);
		expect(french.isDirty).toBe(true);
	});

	test('names the model’s own columns alone', async () => {
		const { soup, french } = await bed.soup();
		french.draft().title = 'Soupe';
		expect(french.draft().toObject()).toEqual({
			...soup.toObject(),
			title: 'Soupe',
			about: null,
		});
		expect(french.toObject()).toEqual(soup.toObject());
	});

	test('goes by the values its column takes', async () => {
		await bed.open();
		const tip = await Tip.create({ text: 'Taste', level: 'easy' });
		await tip.loadLanguages('fr');
		const french = tip.in('fr');
		await french.update({ level: 'facile' });
		expect(french.level).toBe('facile');
		await french.update({ level: '' as never });
		expect(french.level).toBe('easy');
	});
});

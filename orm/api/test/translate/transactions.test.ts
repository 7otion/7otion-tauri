import { describe, expect, test } from 'bun:test';

import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';
import { Recipe } from '../harness/cookbook';
import { refusal, refused } from '../harness/refusal';
import { TranslatedBed } from '../harness/translated';

describe('languages loaded under a transaction', () => {
	const bed = TranslatedBed.use();

	test('versions are the transaction’s own, and show what it wrote', async () => {
		const database = await bed.open();
		const [soup] = await bed.recipes('Soup');
		await soup!.loadLanguages('fr');
		const french = soup!.in('fr');
		let inside: Recipe | undefined;
		await database.transaction(async tx => {
			const own = await Recipe.query()
				.withLanguages('fr')
				.firstOrFail(tx);
			inside = own.in('fr');
			expect(inside).not.toBe(french);
			await own.update({ title: 'Broth' }, tx);
			await own.loadLanguages(tx, 'fr');
			expect(own.in('fr')).toBe(inside);
			expect(inside.title).toBe('Broth');
			expect(french.title).toBe('Soup');
			expect(await refused(own.loadLanguages('fr'))).toContain(
				'loadLanguages(tx',
			);
		});
		expect(french.title).toBe('Broth');
		expect(refusal(() => inside!.title)).toContain('has ended');
	});

	test('a shared row holds the transaction’s version until it commits, then the shared one', async () => {
		const database = await bed.open();
		const [soup] = await bed.recipes('Soup');
		const shown = new Watch(() => {
			try {
				return soup!.in('fr').title;
			} catch {
				return null;
			}
		});
		await database.transaction(async tx => {
			await soup!.update({ title: 'Broth' }, tx);
			await soup!.loadLanguages(tx, 'fr');
			expect(soup!.in('fr').title).toBe('Broth');
			expect(shown.seen).toEqual([null]);
		});
		expect(soup!.in('fr').title).toBe('Broth');
		expect(soup!.in('fr').$scope).toBeNull();
		expect(shown.seen).toEqual([null, 'Broth']);
		shown.stop();
	});

	test('and gives up a version loaded in one that rolls back', async () => {
		const database = await bed.open();
		const [soup] = await bed.recipes('Soup');
		await soup!.loadLanguages('ar');
		const arabic = soup!.in('ar');
		await rejection(
			database.transaction(async tx => {
				await soup!.update({ title: 'Broth' }, tx);
				await soup!.loadLanguages(tx, 'fr', 'ar');
				expect(soup!.in('ar').title).toBe('Broth');
				throw new Error('stop');
			}),
		);
		expect(refusal(() => soup!.in('fr'))).toContain('not loaded');
		expect(soup!.in('ar')).toBe(arabic);
		expect(arabic.title).toBe('Soup');
	});

	test('a row deleted in one keeps the version it had, which is gone too', async () => {
		const database = await bed.open();
		const [soup] = await bed.recipes('Soup');
		await soup!.loadLanguages('fr');
		const french = soup!.in('fr');
		await database.transaction(async tx => {
			await soup!.loadLanguages(tx, 'fr');
			await soup!.delete(tx);
		});
		expect(soup!.in('fr')).toBe(french);
		expect([french.title, french.exists]).toEqual(['Soup', false]);
	});

	test('a language it added is one of its own', async () => {
		const database = await bed.open();
		const [soup] = await bed.recipes('Soup');
		await database.transaction(async tx => {
			await database.languages.add('de', tx);
			const own = await Recipe.query()
				.withLanguages('de')
				.firstOrFail(tx);
			expect(own.in('de').title).toBe('Soup');
			await soup!.loadLanguages(tx, 'de');
		});
		expect(soup!.in('de').title).toBe('Soup');
		expect(soup!.in('de').$scope).toBeNull();
	});
});

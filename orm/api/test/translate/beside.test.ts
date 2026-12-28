import { afterEach, describe, expect, test } from 'bun:test';

import type { ModelClass } from '../../src/model/types';
import { LiveRegistry } from '../../src/query/live';
import { rejection } from '../../test-kit/rejection';
import { reported } from '../../test-kit/unawaited';
import { Watch } from '../../test-kit/watch.svelte';
import { Recipe } from '../harness/cookbook';
import { LateAnswers } from '../harness/late-answers';
import { TranslatedBed } from '../harness/translated';
import { until } from '../harness/until';

const READ = 'SELECT * FROM (SELECT';

describe('a version saved beside other writes', () => {
	const bed = TranslatedBed.use();
	const late = LateAnswers.use(() => bed.crate);
	const errors = reported();
	const watches: Watch<unknown>[] = [];
	afterEach(() => {
		for (const made of watches.splice(0)) made.stop();
		expect(errors).toEqual([]);
	});

	function watch<T>(read: () => T): Watch<T> {
		const made = new Watch(read);
		watches.push(made);
		return made;
	}

	/** What the page holds of the French title is what the database says. */
	async function expectTrue(french: Recipe): Promise<void> {
		const held = { ...french.$attributes.all() };
		const [row] = await (
			french.constructor as unknown as ModelClass<Recipe>
		)
			.query()
			.rows();
		expect(held).toMatchObject({
			title$shown: row!.title!,
			title: row!.title$text!,
			title$from: row!.title$from!,
			title$status: row!.title$status!,
		});
	}

	const orders: [
		string,
		(soup: Recipe, french: Recipe) => Promise<unknown>,
	][] = [
		[
			'the base text first',
			async (soup, french) => {
				await soup.update({ title: 'Broth' });
				await french.update({ title: 'Bouillon' });
			},
		],
		[
			'the translation first',
			async (soup, french) => {
				await french.update({ title: 'Bouillon' });
				await soup.update({ title: 'Broth' });
			},
		],
		[
			'at once, the base text first',
			(soup, french) =>
				Promise.all([
					soup.update({ title: 'Broth' }),
					french.update({ title: 'Bouillon' }),
				]),
		],
		[
			'at once, the translation first',
			(soup, french) =>
				Promise.all([
					french.update({ title: 'Bouillon' }),
					soup.update({ title: 'Broth' }),
				]),
		],
	];
	for (const [name, write] of orders) {
		test(`its base text saved too, ${name}`, async () => {
			const { soup, french } = await bed.soup();
			await write(soup, french);
			expect([soup.title, french.title]).toEqual(['Broth', 'Bouillon']);
			await expectTrue(french);
		});
	}

	test('two saves that are not awaited land in order', async () => {
		const { french } = await bed.soup();
		french.draft().title = 'Soupe';
		const first = french.save();
		french.draft().title = 'Potage';
		const second = french.save();
		await Promise.all([first, second]);
		expect(french.title).toBe('Potage');
		expect(french.isDirty).toBe(false);
		await expectTrue(french);
	});

	test('an edit made while a save is under way stays one', async () => {
		const { french } = await bed.soup();
		french.draft().title = 'Soupe';
		const answer = late.keep('INSERT');
		const saving = french.save();
		await answer.given;
		french.draft().title = 'Potage';
		answer.release();
		await saving;
		expect([french.title, french.draft().title]).toEqual([
			'Soupe',
			'Potage',
		]);
		expect(french.isDirty).toBe(true);
	});

	test('two saves of two columns each keep what the other wrote', async () => {
		const { french } = await bed.soup();
		await Promise.all([
			french.update({ title: 'Soupe' }),
			french.update({ about: 'Au sujet' }),
		]);
		expect([french.title, french.about]).toEqual(['Soupe', 'Au sujet']);
	});

	test('a base text shown while a save is under way that rolls back is shown', async () => {
		const { database, soup, french } = await bed.soup();
		const shown = watch(() => french.title);
		const base = late.keep('UPDATE');
		const saving = soup.update({ title: 'Broth' });
		await base.given;

		const written = Promise.withResolvers<void>();
		const settled = Promise.withResolvers<void>();
		const rolledBack = rejection(
			database.transaction(async tx => {
				await french.update({ title: 'Bouillon' }, tx);
				written.resolve();
				await settled.promise;
				throw new Error('stop');
			}),
		);
		await written.promise;
		base.release();
		await saving;
		settled.resolve();
		await rolledBack;

		await until(() => shown.last === 'Broth');
		expect(shown.last).toBe('Broth');
		expect(french.draft().title).toBeNull();
		await expectTrue(french);
	});

	test('a text Rust wrote before a save that rolls back is shown', async () => {
		const { database, soup, french } = await bed.soup();
		const { promise, resolve } = Promise.withResolvers<void>();
		const read = late.keep(READ);
		await bed.told(TranslatedBed.insert(soup, 'title', 'fr', 'Soupe'));
		await read.given;
		const rolledBack = rejection(
			database.transaction(async tx => {
				await french.update({ title: 'Potage' }, tx);
				read.release();
				await promise;
				throw new Error('stop');
			}),
		);
		// After the turn that shows what Rust wrote, which waits for that read.
		await LiveRegistry.of(database).turn(async () => {});
		resolve();
		await rolledBack;
		await until(() => french.title === 'Soupe');
		expect(french.title).toBe('Soupe');
		await expectTrue(french);
	});

	test('a text told of beside a save of its row is read for each once', async () => {
		const { soup, french } = await bed.soup();
		const base = late.keep('UPDATE');
		const saving = soup.update({ title: 'Broth' });
		await base.given;
		bed.crate.calls.length = 0;
		await bed.told(TranslatedBed.insert(soup, 'about', 'fr', 'Au sujet'));
		await until(() => french.about === 'Au sujet');
		base.release();
		await saving;
		expect([french.title, french.about]).toEqual(['Broth', 'Au sujet']);
		expect(
			bed.crate.statements.filter(sql => sql.startsWith(READ)),
		).toHaveLength(2);
	});

	test('a save that fails at its second text writes none', async () => {
		const { french } = await bed.soup();
		const first = late.keep('INSERT');
		const saving = rejection(
			french.update({ title: 'Soupe', about: 'Au sujet' }),
		);
		await first.given;
		bed.crate.failNext('run', {
			code: 'unknown',
			message: 'disk I/O error',
			transactionEnded: false,
		});
		first.release();
		expect((await saving).message).toContain('disk I/O error');
		expect([french.title, french.about]).toEqual(['Soup', 'About Soup']);
		await expectTrue(french);
	});

	test('a load from before a save does not put back what it wrote', async () => {
		const { soup, french } = await bed.soup();
		const read = late.keep(READ);
		const loading = soup.loadLanguages('fr');
		await read.given;
		await french.update({ title: 'Soupe' });
		read.release();
		await loading;
		expect(french.title).toBe('Soupe');
		await expectTrue(french);
	});

	test('whoever holds the row’s French sees it saved through another', async () => {
		const { soup, french } = await bed.soup();
		const list = await Recipe.query().withLanguages('fr').get();
		const shown = watch(() => list.map(row => row.in('fr').title));
		const versions = french.constructor as unknown as ModelClass<Recipe>;
		const sorted = await versions.query().orderBy('title').get();
		const found = await versions
			.query()
			.where('title', 'Soupe')
			.liveCount();
		await bed.recipes('Sorbet');
		expect(sorted.map(({ title }) => title)).toEqual(['Sorbet', 'Soup']);

		const again = await Recipe.findOrFail(soup.id);
		await again.loadLanguages('fr');
		await again.in('fr').update({ title: 'Soupe' });
		expect(shown.last).toContain('Soupe');
		expect([french.title, found.current]).toEqual(['Soupe', 1]);
		await french.update({ title: 'A' });
		expect(sorted.map(({ title }) => title)).toEqual(['A', 'Sorbet']);
		expect(found.current).toBe(0);
		await french.update({ title: '' });
		expect(sorted.map(({ title }) => title)).toEqual(['Sorbet', 'Soup']);
	});

	test('a list by title follows a base text its version shows', async () => {
		const { soup, french } = await bed.soup();
		await bed.recipes('Sorbet');
		const versions = french.constructor as unknown as ModelClass<Recipe>;
		const sorted = await versions.query().orderBy('title').get();
		bed.crate.calls.length = 0;
		await soup.update({ title: 'Broth' });
		expect(sorted.map(({ title }) => title)).toEqual(['Broth', 'Sorbet']);
		// The row's new version is all that is asked for.
		expect(
			bed.crate.statements.filter(sql => sql.startsWith('SELECT')),
		).toHaveLength(1);
	});
});

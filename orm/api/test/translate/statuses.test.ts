import { afterEach, describe, expect, test } from 'bun:test';

import { Statement } from '../../src/database/statement';
import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { Watch } from '../../test-kit/watch.svelte';
import { Recipe } from '../harness/cookbook';
import { TranslatedBed } from '../harness/translated';
import { until } from '../harness/until';

describe('the status of a translation', () => {
	const bed = TranslatedBed.use();
	const watches: Watch<unknown>[] = [];
	afterEach(() => {
		for (const made of watches.splice(0)) made.stop();
	});

	/** What an effect shows of `column` in the French of `soup`, each once until the next. */
	function shownOf(soup: Recipe, column: 'title' | 'about') {
		const watch = new Watch(() => {
			const french = soup.in('fr');
			return `${french.translationStatus(column)} from ${french.madeFrom(column)}`;
		});
		watches.push(watch);
		return () =>
			watch.seen.filter((shown, at, all) => shown !== all[at - 1]);
	}

	test('goes through what the base text and the translation do', async () => {
		const { soup, french } = await bed.soup();
		const shown = shownOf(soup, 'title');
		expect(french.madeFrom('title')).toBeNull();
		await french.update({ title: 'Soupe' });
		await soup.update({ title: 'Broth' });
		expect([
			french.translationStatus('title'),
			french.madeFrom('title'),
		]).toEqual(['outdated', 'Soup']);
		await french.update({ title: 'Bouillon' });
		await soup.update({ title: 'Stock' });
		await french.confirm('title');
		await soup.update({ title: 'Fond' });
		await soup.update({ title: 'Stock' });
		await french.clear('title');
		expect(shown()).toEqual([
			'missing from null',
			'current from Soup',
			'outdated from Soup',
			'current from Broth',
			'outdated from Broth',
			'current from Stock',
			'outdated from Stock',
			'current from Stock',
			'missing from null',
		]);
	});

	test('goes back and forth with the history', async () => {
		const { database, soup, french } = await bed.soup();
		const { history } = database;
		const shown = shownOf(soup, 'title');
		await french.update({ title: 'Soupe' });
		await soup.update({ title: 'Broth' });
		await french.confirm('title');
		await french.clear('title');
		const forth = [
			'missing from null',
			'current from Soup',
			'outdated from Soup',
			'current from Broth',
			'missing from null',
		];
		expect(shown()).toEqual(forth);

		for (let step = 0; step < 4; step++) await history.undo();
		const back = [...forth].reverse();
		expect(shown()).toEqual([...forth, ...back.slice(1)]);
		for (let step = 0; step < 4; step++) await history.redo();
		expect(shown()).toEqual([
			...forth,
			...back.slice(1),
			...forth.slice(1),
		]);
	});

	test('follows a base text Rust writes', async () => {
		const { soup } = await bed.soup('Soupe');
		const shown = shownOf(soup, 'title');
		await bed.told(
			`UPDATE cookbook_recipes SET title = 'Broth' WHERE id = ${soup.id}`,
		);
		await until(() => shown().at(-1) === 'outdated from Soup');
		await bed.told(
			`UPDATE cookbook_recipes SET title = 'Soup' WHERE id = ${soup.id}`,
		);
		await until(() => shown().at(-1) === 'current from Soup');
		expect(shown()).toEqual([
			'current from Soup',
			'outdated from Soup',
			'current from Soup',
		]);
	});

	test('of an empty base text is current, and outdated where it was translated', async () => {
		const { soup, french } = await bed.soup('Soupe');
		await soup.update({ about: '' });
		expect([
			french.translationStatus('about'),
			french.madeFrom('about'),
		]).toEqual(['current', null]);
		await soup.update({ title: '' });
		expect([
			french.translationStatus('title'),
			french.madeFrom('title'),
		]).toEqual(['outdated', 'Soup']);
	});

	test('of a nullable column with nothing in it is current', async () => {
		const { soup, french } = await bed.soup();
		const shown = shownOf(soup, 'about');
		await soup.update({ about: null });
		await soup.update({ about: 'Hot' });
		await french.update({ about: 'Chaude' });
		await soup.update({ about: null });
		expect(shown()).toEqual([
			'missing from null',
			'current from null',
			'missing from null',
			'current from Hot',
			'outdated from Hot',
		]);
	});

	test('is the row’s own through its draft, whatever is typed there', async () => {
		const { french } = await bed.soup('Soupe');
		const draft = french.draft();
		draft.title = 'Potage';
		expect([
			draft.translationStatus('title'),
			draft.madeFrom('title'),
		]).toEqual(['current', 'Soup']);
	});

	test('leaves the name state to a column', async () => {
		class Job extends Model<typeof Job.schema> {
			static readonly schema = this.define({
				table: 'jobs',
				columns: {
					id: Column.integer().primary().generated(),
					state: Column.text(),
				},
			});
		}
		const database = await bed.open();
		await database.run(
			new Statement(
				'CREATE TABLE jobs (id INTEGER PRIMARY KEY, state TEXT NOT NULL)',
			),
		);
		await Job.create({ state: 'running' });
		const job = await Job.query().where('state', 'running').firstOrFail();
		expect(job.state).toBe('running');
	});
});

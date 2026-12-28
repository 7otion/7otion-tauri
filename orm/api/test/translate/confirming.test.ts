import { afterEach, describe, expect, test } from 'bun:test';

import { Statement } from '../../src/database/statement';
import { DatabaseError } from '../../src/errors';
import { ANY_MOMENT, type ModelEvent } from '../../src/events/events';
import { Model } from '../../src/model/model';
import { rejection } from '../../test-kit/rejection';
import { Chapter, Recipe, Tip } from '../harness/cookbook';
import { TranslatedBed } from '../harness/translated';

const TEXTS = '_translation_texts_cookbook_recipes';

const EVENTS = (['save', 'update', 'create', 'delete'] as const).flatMap(verb =>
	ANY_MOMENT.map(moment => `${verb}:${moment}` as ModelEvent),
);

describe('confirming a translation', () => {
	const bed = TranslatedBed.use();
	afterEach(() => {
		for (const event of EVENTS) Recipe.registerEvent(event, null);
	});

	const kept = async (column = 'title') =>
		(
			await Model.database.run(
				new Statement(
					`SELECT "$language", "$text", "$from" FROM "${TEXTS}$${column}" ORDER BY "$language"`,
				),
			)
		).rows.map(row => Object.values(row));

	const about = (french: Recipe) => [
		french.title,
		french.draft().title,
		french.madeFrom('title'),
		french.translationStatus('title'),
	];

	test('that is outdated makes it current, its words as they were', async () => {
		const { database, soup, french } = await bed.soup('Soupe');
		await soup.update({ title: 'Broth' });
		expect(await french.confirm('title')).toBe(french);
		expect(about(french)).toEqual(['Soupe', 'Soupe', 'Broth', 'current']);
		expect(await kept()).toEqual([['fr', 'Soupe', 'Broth']]);

		await database.history.undo();
		expect(about(french)).toEqual(['Soupe', 'Soupe', 'Soup', 'outdated']);
		await database.history.redo();
		expect(about(french)).toEqual(['Soupe', 'Soupe', 'Broth', 'current']);
	});

	test('sends one statement that reads the status and the base text, then reads the version', async () => {
		const { soup, french } = await bed.soup('Soupe');
		await soup.update({ title: 'Broth' });
		bed.crate.calls.length = 0;
		await french.confirm('title');
		expect(bed.crate.statements).toEqual([
			`INSERT INTO \`${TEXTS}$title\` (\`id\`, \`$language\`, \`$text\`, \`$from\`) ` +
				'SELECT `version`.`id`, `version`.`$language`, `version`.`title`, `row`.`title` ' +
				'FROM `_translation_versions_cookbook_recipes` AS `version` ' +
				'JOIN `cookbook_recipes` AS `row` ON `row`.`id` = `version`.`id` ' +
				'WHERE `version`.`id` = ? AND `version`.`$language` = ? AND `version`.`title$status` IN (?, ?) ' +
				'ON CONFLICT (`id`, `$language`) DO UPDATE SET `$from` = excluded.`$from`',
			'SELECT * FROM (SELECT * FROM `_translation_versions_cookbook_recipes` ' +
				'WHERE `$language` = ?) AS `cookbook_recipes` WHERE `cookbook_recipes`.`id` IN (?)',
		]);
		expect(
			bed.crate.calls.flatMap(({ params }) =>
				params?.length ? [params] : [],
			)[0],
		).toEqual([soup.id, 'fr', 'outdated', 'missing']);
	});

	test('that is missing takes the words of the base text', async () => {
		const { database, french } = await bed.soup();
		await french.confirm('title');
		expect(about(french)).toEqual(['Soup', 'Soup', 'Soup', 'current']);
		expect(await kept()).toEqual([['fr', 'Soup', 'Soup']]);
		await database.history.undo();
		expect(about(french)).toEqual(['Soup', null as never, null, 'missing']);
	});

	test('goes by the base text and the status the database has', async () => {
		const { french } = await bed.soup('Soupe');
		await Model.database.run(
			new Statement("UPDATE cookbook_recipes SET title = 'Broth'"),
		);
		expect(french.translationStatus('title')).toBe('current');
		await french.confirm('title');
		expect(about(french)).toEqual(['Soupe', 'Soupe', 'Broth', 'current']);
	});

	test('that is current writes nothing', async () => {
		const { database, french } = await bed.soup();
		await french.update({ title: 'Soupe' });
		const { current } = database.history;
		await french.confirm('title');
		expect(about(french)).toEqual(['Soupe', 'Soupe', 'Soup', 'current']);
		expect(database.history.current).toBe(current);
	});

	test('of an empty base text writes nothing where there is none, and confirms one there is', async () => {
		const { database, soup, french } = await bed.soup('Soupe');
		await soup.update({ about: '' });
		const { current } = database.history;
		await french.confirm('about');
		expect([await kept('about'), database.history.current]).toEqual([
			[],
			current,
		]);
		await soup.update({ about: null });
		await french.confirm('about');
		expect(await kept('about')).toEqual([]);

		await soup.update({ title: '' });
		await french.confirm('title');
		expect(about(french)).toEqual(['Soupe', 'Soupe', '', 'current']);
	});

	test('runs no event and no mutator', async () => {
		const { soup, french } = await bed.soup();
		await Model.database.run(
			new Statement("UPDATE cookbook_recipes SET title = '  Broth '"),
		);
		const heard: string[] = [];
		for (const event of EVENTS)
			Recipe.registerEvent(event, () => void heard.push(event));
		await french.confirm('title');
		await soup.confirmTranslations('title');
		expect(heard).toEqual([]);
		expect(french.title).toBe('  Broth ');
	});

	test('leaves an unsaved edit pending', async () => {
		const { soup, french } = await bed.soup('Soupe');
		await soup.update({ title: 'Broth' });
		french.draft().title = 'Bouillon';
		french.draft().about = 'Au sujet';
		await french.confirm('title');
		expect(french.getPending()).toEqual({
			title: { from: 'Soupe', to: 'Bouillon' },
			about: { from: null, to: 'Au sujet' },
		});
		expect([french.title, french.translationStatus('title')]).toEqual([
			'Soupe',
			'current',
		]);
		await french.save();
		expect(await kept()).toEqual([['fr', 'Bouillon', 'Broth']]);
	});

	test('waits for the save of the version it was called after', async () => {
		const { soup, french } = await bed.soup();
		await Promise.all([
			french.update({ title: 'Soupe' }),
			french.confirm('title'),
		]);
		expect(french.title).toBe('Soupe');
		await Promise.all([
			soup.update({ title: 'Broth' }),
			soup.confirmTranslations('title'),
		]);
		expect(french.translationStatus('title')).toBe('current');
	});

	test('of words another row has in the language is refused by the column', async () => {
		await bed.open();
		await Chapter.createMany([{ title: 'Soups' }, { title: 'Menu' }]);
		const [menu, soups] = (await Chapter.query()
			.withLanguages('fr')
			.orderBy('title')
			.toArray()) as [Chapter, Chapter];
		await soups.in('fr').update({ title: 'menu' });
		const error = await rejection(menu.in('fr').confirm('title'));
		expect(error).toBeInstanceOf(DatabaseError);
		expect(error).toMatchObject({ code: 'unique', columns: ['title'] });
		expect(menu.in('fr').translationStatus('title')).toBe('missing');
	});

	test('of a table that is not recorded', async () => {
		await bed.open();
		const tip = await Tip.create({ text: 'Taste' });
		await tip.loadLanguages('fr');
		await tip.in('fr').confirm('text');
		await tip.update({ text: 'Salt' });
		await tip.confirmTranslations('text');
		expect([
			tip.in('fr').text,
			tip.in('fr').madeFrom('text'),
			tip.in('fr').translationStatus('text'),
		]).toEqual(['Taste', 'Salt', 'current']);
	});

	describe('in a transaction', () => {
		test('shows it there at once, and to live values with the commit', async () => {
			const { database, soup, french } = await bed.soup('Soupe');
			await soup.update({ title: 'Broth' });
			const outdated = await Recipe.query()
				.whereTranslation('fr', 'outdated')
				.liveCount();
			await database.transaction(async tx => {
				await soup.update({ title: 'Stock' }, tx);
				await french.confirm('title', tx);
				expect(french.madeFrom('title')).toBe('Stock');
				expect(french.translationStatus('title')).toBe('current');
				expect(outdated.current).toBe(1);
			});
			expect(outdated.current).toBe(0);
			expect(french.translationStatus('title')).toBe('current');
			await database.history.undo();
			expect(about(french)).toEqual([
				'Soupe',
				'Soupe',
				'Soup',
				'outdated',
			]);
		});

		test('that rolls back puts it back', async () => {
			const { database, french } = await bed.soup();
			french.draft().title = 'Soupe';
			await rejection(
				database.transaction(async tx => {
					await french.confirm('title', tx);
					expect(french.translationStatus('title')).toBe('current');
					throw new Error('stop');
				}),
			);
			expect(about(french)).toEqual(['Soup', 'Soupe', null, 'missing']);
			expect(await kept()).toEqual([]);
			await french.save();
			expect(french.title).toBe('Soupe');
		});

		test('through a version of its own shows on the page’s', async () => {
			const { database, soup, french } = await bed.soup('Soupe');
			await soup.update({ title: 'Broth' });
			await database.transaction(async tx => {
				const own = await Recipe.query()
					.withLanguages('fr')
					.firstOrFail(tx);
				await own.in('fr').confirm('title', tx);
				expect(own.in('fr').translationStatus('title')).toBe('current');
				expect(french.translationStatus('title')).toBe('outdated');
			});
			expect(about(french)).toEqual([
				'Soupe',
				'Soupe',
				'Broth',
				'current',
			]);
		});
	});

	describe('in every language', () => {
		async function open() {
			const { database, soup, french } = await bed.soup('Soupe');
			await database.languages.add('de');
			await soup.loadLanguages('ar', 'de');
			const [arabic, german] = [soup.in('ar'), soup.in('de')];
			await arabic.update({ title: 'حساء' });
			await soup.update({ title: 'Broth' });
			await arabic.confirm('title');
			await soup.update({ title: 'Stock' });
			await arabic.confirm('title');
			const statuses = () =>
				[french, arabic, german].map(version =>
					version.translationStatus('title'),
				);
			return { database, soup, french, arabic, german, statuses };
		}

		test('confirms what is outdated, and what is missing stays so', async () => {
			const { database, soup, french, german, statuses } = await open();
			expect(statuses()).toEqual(['outdated', 'current', 'missing']);
			const outdated = await Recipe.query()
				.whereTranslation('fr', 'outdated')
				.get();
			expect(outdated.rows).toEqual([soup]);

			bed.crate.calls.length = 0;
			expect(await soup.confirmTranslations('title')).toBe(soup);
			expect(bed.crate.statements[0]).toBe(
				`INSERT INTO \`${TEXTS}$title\` (\`id\`, \`$language\`, \`$text\`, \`$from\`) ` +
					'SELECT `version`.`id`, `version`.`$language`, `version`.`title`, `row`.`title` ' +
					'FROM `_translation_versions_cookbook_recipes` AS `version` ' +
					'JOIN `cookbook_recipes` AS `row` ON `row`.`id` = `version`.`id` ' +
					'WHERE `version`.`id` = ? AND `version`.`title$status` IN (?) ' +
					'ON CONFLICT (`id`, `$language`) DO UPDATE SET `$from` = excluded.`$from`',
			);
			expect(statuses()).toEqual(['current', 'current', 'missing']);
			expect(outdated.length).toBe(0);
			expect([french.title, german.title]).toEqual(['Soupe', 'Stock']);

			await database.history.undo();
			expect(statuses()).toEqual(['outdated', 'current', 'missing']);
			expect(outdated.rows).toEqual([soup]);
		});

		test('confirms several as one step', async () => {
			const { database, soup, german, statuses } = await open();
			await german.update({ title: 'Suppe' });
			await soup.update({ title: 'Fond' });
			expect(statuses()).toEqual(['outdated', 'outdated', 'outdated']);
			await soup.confirmTranslations('title');
			expect(statuses()).toEqual(['current', 'current', 'current']);
			await database.history.undo();
			expect(statuses()).toEqual(['outdated', 'outdated', 'outdated']);
			await database.history.redo();
			expect(statuses()).toEqual(['current', 'current', 'current']);
		});

		test('shows with the commit, and nothing of a rollback', async () => {
			const { database, soup, statuses } = await open();
			await rejection(
				database.transaction(async tx => {
					await soup.confirmTranslations('title', tx);
					throw new Error('stop');
				}),
			);
			expect(statuses()).toEqual(['outdated', 'current', 'missing']);
			await database.transaction(async tx => {
				const own = await Recipe.findOrFail(soup.id, tx);
				await own.confirmTranslations('title', tx);
				expect(statuses()).toEqual(['outdated', 'current', 'missing']);
			});
			expect(statuses()).toEqual(['current', 'current', 'missing']);
		});

		test('where none is outdated writes and reads nothing', async () => {
			const { database, soup } = await bed.soup();
			const { current } = database.history;
			bed.crate.calls.length = 0;
			await soup.confirmTranslations('title');
			expect(bed.crate.statements).toHaveLength(1);
			expect(database.history.current).toBe(current);
		});
	});
});

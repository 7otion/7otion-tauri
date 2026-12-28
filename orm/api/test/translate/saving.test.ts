import { afterEach, describe, expect, test } from 'bun:test';

import { Statement } from '../../src/database/statement';
import { Column } from '../../src/schema/column';
import { Model } from '../../src/model/model';
import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';
import { Recipe, Tip } from '../harness/cookbook';
import { TranslatedBed } from '../harness/translated';

const TEXTS = '_translation_texts_cookbook_recipes';

describe('saving a version', () => {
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

	const kept = async (column = 'title') =>
		(
			await Model.database.run(
				new Statement(
					`SELECT * FROM "${TEXTS}$${column}" ORDER BY "$language"`,
				),
			)
		).rows;

	test('writes the text, shows it at once and leaves the rest as it was', async () => {
		const { soup, french } = await bed.soup();
		await soup.loadLanguages('ar');
		const shown = watch(() => [
			french.title,
			french.isDirty,
			french.draft().title,
		]);
		french.draft().title = 'Soupe';
		expect(await french.save()).toBe(french);

		expect(shown.last).toEqual(['Soupe', false, 'Soupe']);
		expect(await kept()).toEqual([
			{ id: soup.id, $language: 'fr', $text: 'Soupe', $from: 'Soup' },
		]);
		expect([soup.title, soup.in('ar').title]).toEqual(['Soup', 'Soup']);
		expect(french.$attributes.get('title$status')).toBe('current');
		expect((await Recipe.query().rows())[0]!.title).toBe('Soup');
	});

	test('sends each text, then reads what the version shows', async () => {
		const { soup, french } = await bed.soup();
		french.draft().title = 'Soupe';
		french.draft().about = 'Au sujet de la soupe';
		bed.crate.calls.length = 0;
		await french.save();
		const upsert = (column: string) =>
			`INSERT INTO \`${TEXTS}$${column}\` (\`id\`, \`$language\`, \`$text\`, \`$from\`) ` +
			`SELECT \`row\`.\`id\`, \`language\`.\`code\`, ?, \`row\`.\`${column}\` ` +
			'FROM `cookbook_recipes` AS `row` JOIN `_translation_languages` AS `language` ' +
			'WHERE `row`.`id` = ? AND `language`.`code` = ? AND `language`.`is_main` = ? ' +
			'ON CONFLICT (`id`, `$language`) DO UPDATE SET ' +
			'`$text` = excluded.`$text`, `$from` = excluded.`$from`';
		expect(bed.crate.statements).toEqual([
			upsert('title'),
			upsert('about'),
			'SELECT * FROM (SELECT * FROM `_translation_versions_cookbook_recipes` ' +
				'WHERE `$language` = ?) AS `cookbook_recipes` WHERE `cookbook_recipes`.`id` IN (?)',
		]);
		expect(
			bed.crate.calls
				.map(({ params }) => params)
				.filter(params => params?.length),
		).toEqual([
			['Soupe', soup.id, 'fr', false],
			['Au sujet de la soupe', soup.id, 'fr', false],
			['fr', soup.id],
		]);
	});

	test('nothing takes the translation away, which shows the base text', async () => {
		const { french } = await bed.soup('Soupe');
		const shown = watch(() => french.title);
		french.draft().title = '';
		await french.save();
		expect(shown.last).toBe('Soup');
		expect([french.draft().title, french.isDirty]).toEqual([
			null as never,
			false,
		]);
		expect(await kept()).toEqual([]);
		expect(french.$attributes.get('title$status')).toBe('missing');
	});

	test('takes the words of the base text for a translation', async () => {
		const { soup, french } = await bed.soup();
		await french.update({ title: 'Soup' });
		expect(french.draft().title).toBe('Soup');
		await soup.update({ title: 'Broth' });
		expect(french.title).toBe('Soup');
	});

	test('of one column leaves the others pending, and update goes past the draft', async () => {
		const { french } = await bed.soup();
		french.draft().title = 'Soupe';
		french.draft().about = 'Au sujet';
		await french.save('title');
		expect([french.title, french.about]).toEqual(['Soupe', 'About Soup']);
		expect(french.getDirty()).toEqual(['about']);

		await french.update({ title: 'Potage' });
		expect(french.title).toBe('Potage');
		expect(french.getDirty()).toEqual(['about']);
		await french.save();
		expect(french.about).toBe('Au sujet');
	});

	test('makes it from the base text as the database has it', async () => {
		const { soup, french } = await bed.soup();
		await Model.database.run(
			new Statement('UPDATE cookbook_recipes SET title = ?', ['Broth']),
		);
		expect(soup.title).toBe('Soup');
		await french.update({ title: 'Bouillon' });
		expect((await kept())[0]!.$from).toBe('Broth');
		expect(french.$attributes.get('title$from')).toBe('Broth');
		expect(french.$attributes.get('title$status')).toBe('current');
	});

	test('again makes it from the base text of now', async () => {
		const { soup, french } = await bed.soup('Soupe');
		await soup.update({ title: 'Broth' });
		expect(french.$attributes.get('title$status')).toBe('outdated');
		await french.update({ title: 'Bouillon' });
		expect((await kept())[0]).toMatchObject({
			$text: 'Bouillon',
			$from: 'Broth',
		});
		expect(french.$attributes.get('title$status')).toBe('current');
	});

	test('leaves the row’s timestamps alone', async () => {
		await bed.open();
		const tip = await Tip.create({ text: 'Taste' });
		await tip.loadLanguages('fr');
		const before = tip.updated_at;
		// A stamp made now would differ: they are kept to the millisecond.
		await Bun.sleep(5);
		await tip.in('fr').update({ text: 'Goûter' });
		expect(tip.in('fr').updated_at).toEqual(before);
		await tip.refresh();
		expect(tip.updated_at).toEqual(before);
		expect(tip.in('fr').updated_at).toEqual(before);
	});

	test('of a table the model names by another case', async () => {
		class Loud extends Model<typeof Loud.schema> {
			static readonly schema = this.define({
				table: 'COOKBOOK_TIPS',
				columns: {
					id: Column.integer().primary().generated(),
					text: Column.text(),
				},
			});
		}
		await bed.open();
		const tip = await Tip.create({ text: 'Taste' });
		const loud = await Loud.findOrFail(tip.id);
		await loud.loadLanguages('fr');
		await loud.in('fr').update({ text: 'Goûter' });
		expect(loud.in('fr').text).toBe('Goûter');
	});

	describe('in a transaction', () => {
		test('shows it to the page with the commit', async () => {
			const { database, soup, french } = await bed.soup();
			const shown = watch(() => soup.in('fr').title);
			await database.transaction(async tx => {
				await soup.update({ title: 'Broth' }, tx);
				french.draft().title = 'Bouillon';
				await french.save(tx);
				await french.update({ about: 'Au sujet' }, tx);
				expect(new Set(shown.seen)).toEqual(new Set(['Soup']));
			});
			expect(shown.last).toBe('Bouillon');
			expect(french.$attributes.get('title$from')).toBe('Broth');
			expect(french.$attributes.get('title$status')).toBe('current');
		});

		test('before the base text changes in it, is outdated after', async () => {
			const { database, soup, french } = await bed.soup();
			bed.crate.calls.length = 0;
			await database.transaction(async tx => {
				await french.update({ title: 'Soupe' }, tx);
				await soup.update({ title: 'Broth' }, tx);
			});
			expect(french.title).toBe('Soupe');
			expect(french.$attributes.get('title$status')).toBe('outdated');
			// The answer of the save, and one read after the commit.
			expect(
				bed.crate.statements.filter(sql => sql.startsWith('SELECT')),
			).toHaveLength(2);
		});

		test('that rolls back puts the draft and the version back', async () => {
			const { database, french } = await bed.soup('Soupe');
			const shown = watch(() => [french.title, french.about]);
			french.draft().title = 'Potage';
			french.draft().about = 'Au sujet';
			await rejection(
				database.transaction(async tx => {
					await french.save(tx);
					expect(french.isDirty).toBe(false);
					expect(french.title).toBe('Potage');
					throw new Error('stop');
				}),
			);
			expect(shown.last).toEqual(['Soupe', 'About Soup']);
			expect(french.getPending()).toEqual({
				title: { from: 'Soupe', to: 'Potage' },
				about: { from: null, to: 'Au sujet' },
			});
			expect(french.$attributes.get('about$status')).toBe('missing');
			await french.save();
			expect(shown.last).toEqual(['Potage', 'Au sujet']);
		});

		test('goes from its own version to the page’s', async () => {
			const { database, soup, french } = await bed.soup();
			const shown = watch(() => soup.in('fr').title);
			await database.transaction(async tx => {
				const own = await Recipe.query()
					.withLanguages('fr')
					.firstOrFail(tx);
				await own.in('fr').update({ title: 'Soupe' }, tx);
				expect(own.in('fr').title).toBe('Soupe');
				expect(french.title).toBe('Soup');
			});
			expect(shown.last).toBe('Soupe');
			expect(soup.in('fr')).toBe(french);
			expect(french.draft().title).toBe('Soupe');
		});
	});
});

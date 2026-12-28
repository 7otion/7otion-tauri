import { afterEach, describe, expect, test } from 'bun:test';

import type { Database, DatabaseOptions } from '../../src/database/database';
import { Statement, type Row } from '../../src/database/statement';
import { AfterCommitError, OrmError } from '../../src/errors';
import { Model } from '../../src/model/model';
import { TestBed } from '../../test-kit/database';
import { rejection } from '../../test-kit/rejection';
import { reported } from '../../test-kit/unawaited';
import { Watch } from '../../test-kit/watch.svelte';
import { Step, Tip } from '../harness/cookbook';

const STEPS = '_translation_texts_cookbook_steps$text';
const TIPS = '_translation_texts_cookbook_tips$text';

describe('the languages of a file', () => {
	const bed = TestBed.use();
	const errors = reported();
	afterEach(() => {
		Model.$default = null;
		expect(errors).toEqual([]);
	});

	function open(options: Partial<DatabaseOptions> = {}): Database {
		const database = bed.database({
			migrations: 'cookbook',
			mainLanguage: 'en',
			...options,
		});
		Model.connect(database);
		return database;
	}

	async function all(database: Database, table: string): Promise<Row[]> {
		const { rows } = await database.run(
			new Statement(`SELECT * FROM "${table}" ORDER BY 1, 2`),
		);
		return rows;
	}

	async function translate(
		database: Database,
		table: string,
		values: readonly [id: number, language: string, text: string],
		from: string,
	): Promise<void> {
		await database.run(
			new Statement(`INSERT INTO "${table}" VALUES (?, ?, ?, ?)`, [
				...values,
				from,
			]),
		);
	}

	test('are the main one, then the others as they were added', async () => {
		const { languages } = open();
		const main = new Watch(() => languages.main);
		const codes = new Watch(() => languages.all);
		await languages.add('fr');
		await languages.add('ar');
		await languages.add('de');

		expect(main.last).toBe('en');
		expect(codes.seen).toEqual([
			[],
			['en'],
			['en', 'fr'],
			['en', 'fr', 'ar'],
			['en', 'fr', 'ar', 'de'],
		]);
		main.stop();
		codes.stop();
	});

	test('are there again when the file is opened again', async () => {
		const { languages } = open();
		await languages.add('fr');
		await languages.add('ar');
		await Model.disconnect();

		const database = open();
		await database.$ready();
		expect(database.languages.all).toEqual(['en', 'fr', 'ar']);
	});

	test('a language removed goes with its texts, recorded or not', async () => {
		const database = open();
		const { languages } = database;
		await languages.add('fr');
		await languages.add('ar');
		const tip = await Tip.create({ text: 'Taste' });
		await translate(database, TIPS, [tip.id, 'fr', 'Goûter'], 'Taste');
		await translate(database, TIPS, [tip.id, 'ar', 'تذوق'], 'Taste');

		await languages.remove('fr');
		expect(languages.all).toEqual(['en', 'ar']);
		expect(
			(await all(database, TIPS)).map(row => row['$language']),
		).toEqual(['ar']);
	});

	test('a transaction shows its languages once it commits', async () => {
		const database = open();
		const { languages } = database;
		await languages.add('de');
		const codes = new Watch(() => languages.all);
		await database.transaction(async tx => {
			await languages.add('fr', tx);
			await languages.remove('de', tx);
			await languages.add('ar', tx);
			expect(codes.last).toEqual(['en', 'de']);
		});
		expect(codes.seen).toEqual([
			['en', 'de'],
			['en', 'fr', 'ar'],
		]);
		codes.stop();

		await database.history.undo();
		expect(languages.all).toEqual(['en', 'de']);
	});

	test('a transaction that rolls back changes and shows nothing', async () => {
		const database = open();
		const { languages } = database;
		await languages.add('de');
		const codes = new Watch(() => languages.all);
		const error = await rejection(
			database.transaction(async tx => {
				await languages.add('fr', tx);
				await languages.remove('de', tx);
				throw new Error('stop');
			}),
		);
		expect(error.message).toBe('stop');
		expect(codes.seen).toEqual([['en', 'de']]);
		codes.stop();
		await Model.disconnect();

		const again = open();
		await again.$ready();
		expect(again.languages.all).toEqual(['en', 'de']);
	});

	test('a savepoint that rolls back leaves out its languages alone', async () => {
		const database = open();
		const { languages } = database;
		await database.transaction(async tx => {
			await languages.add('fr', tx);
			await rejection(
				database.transaction(async inner => {
					await languages.add('ar', inner);
					throw new Error('stop');
				}, tx),
			);
		});
		expect(languages.all).toEqual(['en', 'fr']);
	});

	test('adding one is a step undo and redo go through', async () => {
		const { languages, history } = open();
		await languages.add('fr');
		const codes = new Watch(() => languages.all);

		await history.undo();
		expect(codes.last).toEqual(['en']);
		expect(history.undoable).toBe(false);
		await history.redo();
		expect(codes.last).toEqual(['en', 'fr']);
		codes.stop();
	});

	test('undo brings a removed one back in its place, with its texts', async () => {
		const database = open();
		const { languages, history } = database;
		await languages.add('fr');
		await languages.add('ar');
		await languages.add('de');
		await database.run(
			new Statement(
				"INSERT INTO cookbook_chapters VALUES ('01890a5d-ac96-774b-bcce-b302099a8057', 'Soups'); " +
					"INSERT INTO cookbook_recipes (chapter_id, title, minutes) SELECT id, 'Leek soup', 40 FROM cookbook_chapters",
			),
		);
		const step = await Step.create({ recipe_id: 1, text: 'Chop' });
		await translate(database, STEPS, [step.id, 'ar', 'قطع'], 'Chop');
		const before = await all(database, STEPS);

		await languages.remove('ar');
		const removed = history.current;
		expect(languages.all).toEqual(['en', 'fr', 'de']);
		expect(await all(database, STEPS)).toEqual([]);

		await history.undo();
		expect(languages.all).toEqual(['en', 'fr', 'ar', 'de']);
		expect(await all(database, STEPS)).toEqual(before);

		await history.redo();
		expect(languages.all).toEqual(['en', 'fr', 'de']);
		expect(await all(database, STEPS)).toEqual([]);

		await languages.add('it');
		await history.takeBack(removed);
		expect(languages.all).toEqual(['en', 'fr', 'ar', 'de', 'it']);
		expect(await all(database, STEPS)).toEqual(before);
	});

	test.each(['with', 'without'])(
		'one Rust adds shows by itself, %s models connected',
		async models => {
			const database = open();
			if (models === 'without') Model.$default = null;
			await database.$ready();
			const codes = new Watch(() => database.languages.all);
			await bed.crate.invoke('write_from_rust', {
				path: bed.crate.file('app.sqlite'),
				statements: [
					"INSERT INTO _translation_languages (code) VALUES ('fr')",
				],
			});
			for (let tries = 0; tries < 200 && codes.reruns === 0; tries++)
				await Bun.sleep(5);
			expect(codes.last).toEqual(['en', 'fr']);
			codes.stop();
		},
	);

	test('a commit after which they cannot be read says so, and the next write shows them', async () => {
		const database = open();
		const { languages } = database;
		const error = await rejection(
			database.transaction(async tx => {
				await languages.add('fr', tx);
				bed.crate.failNext('run', {
					code: 'unknown',
					message: 'disk I/O error',
					transactionEnded: false,
				});
			}),
		);
		expect(error).toBeInstanceOf(AfterCommitError);
		expect(error.message).toContain('languages: disk I/O error');
		expect(languages.all).toEqual(['en']);

		await languages.add('ar');
		expect(languages.all).toEqual(['en', 'fr', 'ar']);
	});

	describe('are refused', () => {
		async function refusal(work: Promise<unknown>): Promise<string> {
			const error = await rejection(work);
			expect(error.constructor).toBe(OrmError);
			return error.message;
		}

		test('in a file that translates nothing, whose lists stay empty', async () => {
			const { languages } = open({ migrations: 'notes' });
			const shown = new Watch(() => [languages.main, languages.all]);
			for (const work of [languages.add('fr'), languages.remove('fr')])
				expect(await refusal(work)).toContain('translated()');
			expect(shown.seen).toEqual([[null, []]]);
			shown.stop();
		});

		test('without a main language', async () => {
			const { languages } = open({ mainLanguage: undefined });
			for (const work of [languages.add('fr'), languages.remove('fr')])
				expect(await refusal(work)).toContain("mainLanguage: 'en'");
			expect(languages.main).toBeNull();
			expect(languages.all).toEqual([]);
		});

		test('an empty one, one the file has, and one it has not', async () => {
			const database = open();
			const { languages, history } = database;
			await languages.add('fr');
			const { current } = history;

			expect(await refusal(languages.add(''))).toContain('empty');
			expect(await refusal(languages.add('fr'))).toContain(
				"'fr' already",
			);
			expect(await refusal(languages.add('en'))).toContain(
				"'en' already",
			);
			expect(await refusal(languages.remove('ar'))).toContain(
				"no language 'ar'",
			);
			expect(await refusal(languages.remove('en'))).toContain(
				'main language',
			);
			expect(languages.all).toEqual(['en', 'fr']);
			expect(history.current).toBe(current);
		});

		test('by what the transaction holds, which goes on', async () => {
			const database = open();
			const { languages } = database;
			await languages.add('fr');
			await database.transaction(async tx => {
				await languages.remove('fr', tx);
				await refusal(languages.remove('fr', tx));
				await languages.add('ar', tx);
				await refusal(languages.add('ar', tx));
				await languages.add('fr', tx);
			});
			expect(languages.all).toEqual(['en', 'ar', 'fr']);
		});
	});
});

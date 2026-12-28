import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Model } from '../../src/model/model';
import { FILE, TestBed } from '../../test-kit/database';
import { rejection } from '../../test-kit/rejection';
import { LateAnswers } from '../harness/late-answers';
import { Line, Place, Scene, Tag } from '../harness/story.svelte';
import { until } from '../harness/until';

/** Rows written by Rust, or by going through the history, beside the page's own reads and writes of them. */
describe('rows written elsewhere beside the page’s own work', () => {
	const bed = TestBed.use();
	const late = LateAnswers.use(() => bed.crate);
	afterEach(() => {
		Model.$default = null;
	});

	function open(): Database {
		const database = bed.database({ migrations: 'story' });
		Model.connect(database);
		return database;
	}

	const rust = (...statements: string[]) =>
		bed.crate.invoke('write_from_rust', {
			path: bed.crate.file(FILE),
			statements,
		});

	/** Time for the page to hear what it was told of and act on it: for what must change nothing, there is nothing to wait for. */
	const told = () => Bun.sleep(40);

	test('a read made before an undo does not put back what it took back', async () => {
		const database = open();
		const scene = await Scene.create({ title: 'One', position: 'a' });
		await scene.update({ title: 'Two' });
		const select = late.keep('SELECT');
		const reading = Scene.query().first();
		await select.given;
		await database.history.undo();
		expect(scene.title).toBe('One');

		select.release();

		expect(await reading).toBe(scene);
		expect(scene.title).toBe('One');
	});

	test('nor what Rust wrote, nor a row an undo took away', async () => {
		const database = open();
		const place = await Place.create({ name: 'One' });
		const beforeRust = late.keep('SELECT');
		const first = Place.query().first();
		await beforeRust.given;
		await rust("UPDATE story_places SET name = 'Rust'");
		await until(() => place.name === 'Rust');
		beforeRust.release();
		await first;
		expect(place.name).toBe('Rust');

		const beforeUndo = late.keep('SELECT');
		const second = Place.query().first();
		await beforeUndo.given;
		await database.history.goTo(0);
		beforeUndo.release();

		expect(await second).toBe(place);
		expect(place.exists).toBe(false);
	});

	test('a row an undo moves back leaves the list it was in, read before the undo has answered or not', async () => {
		const database = open();
		const [one, two] = await Scene.createMany([
			{ title: '1', position: 'a' },
			{ title: '2', position: 'b' },
		]);
		const line = await Line.create({ scene_id: one!.id, text: 'x' });
		await line.update({ scene_id: two!.id });
		await one!.load('lines');
		await two!.load('lines');
		const travel = late.keep('|travel');
		const undoing = database.history.undo();
		await travel.given;
		await Line.find(line.id);

		travel.release();
		await undoing;

		expect([one!.lines.rows, two!.lines.rows]).toEqual([[line], []]);
	});

	test('a row the page deletes while Rust’s update of it is read stays deleted', async () => {
		open();
		const place = await Place.create({ name: 'A' });
		const list = await Place.query().get();
		const select = late.keep('SELECT');
		await rust("UPDATE story_places SET name = 'R'");
		await select.given;
		const deleting = place.delete();
		await told();

		select.release();

		expect(await deleting).toBe(true);
		await told();
		expect([place.exists, list.length]).toEqual([false, 0]);
	});

	test('a row the page makes again before it hears that Rust deleted it is there', async () => {
		open();
		const scene = await Scene.create({ title: 's', position: 'a' });
		await Tag.create({ name: 'a', scene_id: scene.id });
		const list = await Tag.query().get();
		const places = await Place.query().limit(5).get();
		// The page's turn is taken: it hears of the delete after its own write.
		const select = late.keep('SELECT');
		const other = Place.create({ name: 'x' });
		await select.given;
		await rust("DELETE FROM story_tags WHERE name = 'a'");
		const making = Tag.create({ name: 'a', scene_id: scene.id });
		await told();
		select.release();
		await other;
		const again = await making;
		await told();

		expect(again.exists).toBe(true);
		expect(list.rows).toEqual([again]);
		expect(places.length).toBe(1);
	});

	test('a row the page gives another key meanwhile shows what Rust wrote', async () => {
		open();
		const place = await Place.create({ name: 'A' });
		const list = await Place.query().get();
		const select = late.keep('SELECT');
		await rust("UPDATE story_places SET name = 'R'");
		await select.given;
		const saving = place.update({ id: 50 });
		await told();

		select.release();
		await saving;
		await until(() => place.name === 'R');

		expect(list.map(({ id, name }) => [id, name])).toEqual([[50, 'R']]);
		expect(list.first).toBe(place);
	});

	test('a column the page wrote in a transaction that rolls back is as Rust left it', async () => {
		const database = open();
		const place = await Place.create({ name: 'A' });
		const select = late.keep('SELECT');
		await rust("UPDATE story_places SET name = 'R'");
		await select.given;

		await rejection(
			database.transaction(async tx => {
				await place.update({ name: 'B' }, tx);
				select.release();
				await told();
				throw new Error('no');
			}),
		);

		await until(() => place.name === 'R');
		expect(place.name).toBe('R');
	});

	test('a row an undo gives the value a write that failed was to send shows it', async () => {
		const database = open();
		const place = await Place.create({ name: 'A' });
		await place.update({ name: 'B' });
		Place.registerEvent('save:before', () => {
			throw new Error('no');
		});
		const rollback = late.keep('|rollback');
		const writing = rejection(place.update({ name: 'A' }));
		await rollback.given;
		await database.history.undo();

		rollback.release();
		await writing;
		Place.registerEvent('save:before', null);

		expect(place.name).toBe('A');
	});

	test('a model whose row comes back under an earlier key is held under that one', async () => {
		const database = open();
		const place = await Place.create({ name: 'A' });
		const { id } = place;
		await place.update({ id: 50 });

		await database.history.goTo(0);
		await database.history.redo();
		const other = await Place.create({ id: 50, name: 'B' });

		expect([place.id, place.exists]).toEqual([id, true]);
		expect(await Place.find(id)).toBe(place);
		expect(other.name).toBe('B');
	});

	for (const instance of ['shared', 'own'] as const) {
		test(`an undo that answers before the transaction it takes back is shown, written through its ${instance} instance`, async () => {
			const database = open();
			const place = await Place.create({ name: 'old' });
			const commit = late.keep('|commit');
			const writing = database.transaction(async tx => {
				const written =
					instance === 'own'
						? await Place.findOrFail(place.id, tx)
						: place;
				await written.update({ name: 'new' }, tx);
			});
			await commit.given;
			await database.history.undo();

			commit.release();
			await writing;

			expect(place.name).toBe('old');
		});
	}
});

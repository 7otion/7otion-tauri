import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { Statement } from '../../src/database/statement';
import { ClashError } from '../../src/errors';
import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { CrateProcess } from '../../test-kit/crate-process';
import { TestBed } from '../../test-kit/database';
import { rejection } from '../../test-kit/rejection';
import { reported } from '../../test-kit/unawaited';
import { Watch } from '../../test-kit/watch.svelte';
import {
	Action,
	Line,
	Note,
	Outline,
	Picture,
	Place,
	Scene,
	Shot,
	Tag,
} from '../harness/story.svelte';

describe('undo through the models', () => {
	const bed = TestBed.use();
	const errors = reported();
	afterEach(() => {
		Model.$default = null;
		Scene.registerEvent('save:before', null);
		Scene.registerEvent('delete:committed', null);
		expect(errors).toEqual([]);
	});

	function open(migrations = 'story'): Database {
		const database = bed.database({ migrations });
		Model.connect(database);
		return database;
	}

	/** Two scenes; the first has two lines, a shot of a picture, a note, a tag and a place. */
	async function told(): Promise<{ database: Database; scene: Scene }> {
		const database = open();
		const picture = await Picture.create({ file: 'a.png' });
		const scene = await database.transaction(async tx => {
			const place = await Place.create({ name: 'Harbour' }, tx);
			const made = await Scene.create(
				{
					title: 'One',
					position: 'a',
					place_id: place.id,
					mood: { words: ['cold'] },
				},
				tx,
			);
			await Scene.create({ title: 'Two', position: 'b' }, tx);
			const [line] = await Line.createMany(
				[
					{ scene_id: made.id, text: 'fog' },
					{ scene_id: made.id, text: 'rain' },
				],
				tx,
			);
			await Shot.create(
				{ line_id: line!.id, picture_id: picture.id },
				tx,
			);
			await Note.create(
				{ target_kind: 'scene', target_id: made.id, text: 'fog' },
				tx,
			);
			await Tag.create({ name: 'night', scene_id: made.id }, tx);
			return made.id;
		});
		return { database, scene: await Scene.findOrFail(scene) };
	}

	async function stored(database: Database): Promise<unknown> {
		const tables = ['places', 'scenes', 'lines', 'shots', 'notes', 'tags'];
		return Promise.all(
			tables.map(
				async name =>
					(
						await database.run(
							new Statement(
								`SELECT * FROM story_${name} ORDER BY 1, 2`,
							),
						)
					).rows,
			),
		);
	}

	test('a link nobody holds the row of leaves and joins the lists it links', async () => {
		const { scene } = await told();
		const [fog, rain] = await scene.load('lines');
		const lines = [fog!.id, rain!.id];
		await Shot.query()
			.where('line_id', fog!.id)
			.update({ line_id: rain!.id });
		const picture = (await Picture.query().first())!;
		await Shot.create({ line_id: fog!.id, picture_id: picture.id });
		await Model.disconnect();

		const database = open();
		const held = await Line.query()
			.whereIn('id', lines)
			.with('pictures')
			.orderBy('id')
			.toArray();
		const linked = () => held.map(({ pictures }) => pictures.length);
		expect(linked()).toEqual([1, 1]);

		await database.history.undo();
		expect(linked()).toEqual([0, 1]);

		await database.history.undo();
		expect(linked()).toEqual([1, 0]);

		await database.history.redo();
		expect(linked()).toEqual([0, 1]);
	});

	test('a deleted scene comes back whole, in its place, as the same object', async () => {
		const { database, scene } = await told();
		const outline = Outline.get();
		await Promise.all([
			outline.scenes.settled(),
			outline.lines.settled(),
			outline.words.settled(),
			outline.foggy.settled(),
		]);
		await scene.load('lines');
		await scene.load('place');
		const [first] = scene.lines.rows;
		const before = await stored(database);
		const shown = scene.toObject();
		const titles = new Watch(() =>
			outline.scenes.collection.pluck('title'),
		);
		const isThere = new Watch(() => scene.exists);

		await scene.delete();
		expect(titles.last).toEqual(['Two']);
		expect(isThere.last).toBe(false);
		expect(outline.lines.current).toBe(0);

		const rows = await database.history.undo();

		expect(await stored(database)).toEqual(before);
		expect(titles.last).toEqual(['One', 'Two']);
		expect(isThere.last).toBe(true);
		expect(outline.scenes.first).toBe(scene);
		expect(scene.toObject()).toEqual(shown);
		expect(scene.lines.pluck('text')).toEqual(['fog', 'rain']);
		expect(scene.lines.first).toBe(first);
		expect(scene.place?.name).toBe('Harbour');
		expect(outline.lines.current).toBe(2);
		expect(outline.words.current).toBe(7);
		expect(outline.foggy.rows).toEqual([scene]);
		expect(rows.map(({ kind }) => kind)).toEqual(Array(6).fill('created'));
		expect(rows.map(({ model }) => model)).toContain(scene);

		await database.history.redo();
		expect(titles.last).toEqual(['Two']);
		expect(scene.exists).toBe(false);
		expect(outline.words.current).toBe(0);
		titles.stop();
		isThere.stop();
	});

	test('an edit undone and redone shows wherever the row is shown', async () => {
		const { database, scene } = await told();
		const outline = Outline.get();
		await outline.scenes.settled();
		const stamp = scene.updated_at.getTime();
		await Bun.sleep(3);
		await scene.update({ title: 'Late', position: 'c' });
		expect(outline.scenes.collection.pluck('title')).toEqual([
			'Two',
			'Late',
		]);
		const title = new Watch(() => scene.title);

		const rows = await database.history.undo();

		expect(rows).toEqual([{ kind: 'updated', model: scene }]);
		expect(title.last).toBe('One');
		expect(scene.updated_at.getTime()).toBe(stamp);
		expect(outline.scenes.collection.pluck('title')).toEqual([
			'One',
			'Two',
		]);
		await database.history.redo();
		expect(title.last).toBe('Late');
		title.stop();
	});

	test('undoable, redoable and current are live, for one write and for a transaction', async () => {
		const database = open();
		const { history } = database;
		const state = new Watch(() => [
			history.current,
			history.undoable,
			history.redoable,
		]);
		expect(state.last).toEqual([0, false, false]);

		await Place.create({ name: 'Attic' });
		expect(state.last).toEqual([1, true, false]);
		await Picture.create({ file: 'a.png' });
		expect(state.last).toEqual([1, true, false]);
		const step = await database.transaction(async tx => {
			await Place.create({ name: 'Cellar' }, tx);
			await Action.create({ step_id: tx.step, text: 'Cellar added' }, tx);
			return tx.step;
		});
		expect(state.last).toEqual([step, true, false]);
		await history.undo();
		expect(state.last).toEqual([1, true, true]);
		expect((await Action.find(step))?.text).toBe('Cellar added');
		state.stop();
	});

	test('no event runs, and what a handler wrote goes back with the write', async () => {
		const { database, scene } = await told();
		Scene.registerEvent('save:before', async (written, tx) => {
			for (const [model] of written)
				await Line.create({ scene_id: model.id, text: 'made' }, tx);
		});
		let deleted = 0;
		Scene.registerEvent('delete:committed', () => void deleted++);
		await scene.update({ title: 'Edited' });
		expect(await Line.query().count()).toBe(3);

		await database.history.undo();
		expect(await Line.query().count()).toBe(2);
		await database.history.undo();
		expect(await Scene.query().count()).toBe(0);
		expect(deleted).toBe(0);
	});

	test('an unsaved edit stays over the value undo brings back', async () => {
		const { database, scene } = await told();
		await scene.update({ title: 'Saved' });
		scene.draft().position = 'z';

		await database.history.undo();

		expect(scene.title).toBe('One');
		expect(scene.getPending()).toEqual({
			position: { from: 'a', to: 'z' },
		});
	});

	test('a branch left can be found, compared and returned to', async () => {
		const { database, scene } = await told();
		const { history } = database;
		await scene.update({ title: 'First ending' });
		const first = history.current;
		await history.undo();
		await scene.update({ title: 'Second ending', mood: null });
		const second = history.current;

		expect(
			(await history.steps()).map(({ id, state }) => [id, state]),
		).toEqual([
			[second, 'done'],
			[first, 'setAside'],
			[first - 1, 'done'],
		]);
		const [difference] = await history.compare(first, second);
		expect(difference).toMatchObject({
			model: Scene,
			table: 'story_scenes',
			kind: 'updated',
			key: { id: scene.id },
			before: { title: 'First ending', mood: { words: ['cold'] } },
			after: { title: 'Second ending', mood: null },
		});
		expect(difference!.after!.updated_at).toBeInstanceOf(Date);
		expect(await history.changes(first)).toHaveLength(1);

		await history.goTo(first);
		expect(scene.title).toBe('First ending');
		expect(scene.mood).toEqual({ words: ['cold'] });
	});

	test('one earlier step is taken back, and a clash shows both sides first', async () => {
		const { database, scene } = await told();
		const { history } = database;
		await scene.update({ title: 'By the AI', position: 'q' });
		const answer = history.current;
		await Line.query().where('text', 'rain').update({ text: 'mine' });
		await scene.update({ title: 'Mine' });

		const asked = await history.takeBack(answer);
		expect(asked.rows).toEqual([]);
		expect(asked.clashes).toMatchObject([
			{
				reason: 'changed',
				model: Scene,
				key: { id: scene.id },
				column: 'title',
				now: 'Mine',
				step: 'One',
			},
		]);
		expect(scene.position).toBe('q');

		const kept = await history.takeBack(answer, {
			choices: asked.clashes.map(clash => ({ ...clash, keep: 'now' })),
		});
		expect(kept.clashes).toEqual([]);
		expect(kept.rows).toEqual([{ kind: 'updated', model: scene }]);
		expect([scene.title, scene.position]).toEqual(['Mine', 'a']);
		expect(await Line.query().where('text', 'mine').count()).toBe(1);

		await history.undo();
		expect(scene.position).toBe('q');
	});

	test('a row used since names what uses it, polymorphic relations included', async () => {
		const database = open();
		const { history } = database;
		const scene = await Scene.create({ title: 'By the AI', position: 'a' });
		const made = history.current;
		const note = await Note.create({
			target_kind: 'scene',
			target_id: scene.id,
			text: 'mine',
		});

		const { clashes } = await history.takeBack(made);
		expect(clashes).toMatchObject([
			{
				reason: 'used',
				column: null,
				step: null,
				now: { title: 'By the AI' },
				others: [{ model: Note, key: { id: note.id } }],
			},
		]);
		await history.takeBack(made, {
			choices: clashes.map(clash => ({ ...clash, keep: 'step' })),
		});
		expect([scene.exists, note.exists]).toEqual([false, false]);
		await history.undo();
		expect([scene.exists, note.exists]).toEqual([true, true]);
	});

	test('undo past a picture that is gone is refused whole, or goes on without it', async () => {
		const { database } = await told();
		const { history } = database;
		await Shot.query().delete();
		await Picture.query().delete();

		const refused = await rejection(history.undo());
		expect(refused).toBeInstanceOf(ClashError);
		expect((refused as ClashError).clashes).toMatchObject([
			{ reason: 'missing', model: Shot, others: [{ model: Picture }] },
		]);
		expect(history.redoable).toBe(false);

		expect(await history.undo({ leaveOut: true })).toEqual([]);
		expect(history.redoable).toBe(true);
	});

	test('a row Rust writes shows by itself, and can be undone', async () => {
		const { database, scene } = await told();
		const outline = Outline.get();
		await Promise.all([
			outline.scenes.settled(),
			outline.pictures.settled(),
			outline.lines.settled(),
		]);
		const pictures = new Watch(() => outline.pictures.rows.length);
		const until = async (isSo: () => boolean) => {
			for (let tries = 0; tries < 200 && !isSo(); tries++)
				await Bun.sleep(5);
			expect(isSo()).toBe(true);
		};

		await bed.crate.invoke('write_from_rust', {
			path: bed.crate.file('app.sqlite'),
			statements: [
				"INSERT INTO story_pictures (file) VALUES ('rust.png')",
				`UPDATE story_scenes SET title = 'By Rust', position = 'z' WHERE id = ${scene.id}`,
				"DELETE FROM story_lines WHERE text = 'rain'",
			],
		});

		// As markup shows it: every list of one commit at once, which a read in between may not.
		await until(() => pictures.last === 2);
		pictures.stop();
		expect(outline.scenes.collection.pluck('title')).toEqual([
			'Two',
			'By Rust',
		]);
		expect(scene.title).toBe('By Rust');
		expect(outline.lines.current).toBe(1);

		await database.history.undo();
		expect(scene.title).toBe('One');
		expect(outline.lines.current).toBe(2);
		expect(outline.pictures.rows).toHaveLength(2);
	});

	test('a loaded relation points where undo puts its key', async () => {
		const { database, scene } = await told();
		const harbour = await scene.load('place');
		const attic = await Place.create({ name: 'Attic' });
		await scene.update({ place_id: attic.id });
		const place = new Watch(() => scene.place?.name);
		expect(place.last).toBe('Attic');

		await database.history.undo();
		expect(place.last).toBe('Harbour');
		expect(scene.place).toBe(harbour);
		place.stop();
	});

	test('a count read after Rust wrote, and before the page heard, counts its row once', async () => {
		await told();
		const { hear } = CrateProcess;
		const held: (() => void)[] = [];
		CrateProcess.hear = (event, payload) =>
			void held.push(() => hear(event, payload));
		try {
			await bed.crate.invoke('write_from_rust', {
				path: bed.crate.file('app.sqlite'),
				statements: [
					"INSERT INTO story_lines (scene_id, text) VALUES (1, 'by Rust')",
				],
			});
			const lines = await Line.query().liveCount();
			expect(lines.current).toBe(3);
			for (let tries = 0; tries < 200 && held.length === 0; tries++)
				await Bun.sleep(5);
			expect(held).toHaveLength(1);
			held[0]!();
			await Bun.sleep(50);
			expect(lines.current).toBe(3);
		} finally {
			CrateProcess.hear = hear;
		}
	});

	test('the page that undoes reads the rows once', async () => {
		const { database, scene } = await told();
		await scene.update({ title: 'Late' });
		bed.crate.calls.length = 0;
		await database.history.undo();
		await Bun.sleep(50);
		expect(bed.crate.statements).toHaveLength(1);
	});

	test('undo goes on after the file is closed and opened again', async () => {
		const { database, scene } = await told();
		const { id } = scene;
		await scene.delete();
		await Model.disconnect();
		expect(database.isOpen).toBe(false);

		const { history } = open();
		expect(history.undoable).toBe(false);
		expect(await Scene.find(id)).toBeNull();
		expect(history.undoable).toBe(true);
		await history.undo();
		expect((await Scene.findOrFail(id)).title).toBe('One');
	});

	test('a cascade into a table that is not recorded is refused as the models connect', async () => {
		class Clip extends Model<typeof Clip.schema> {
			static readonly schema = this.define({
				table: 'story_clips',
				columns: {
					id: Column.integer().primary().generated(),
					scene_id: Column.integer(),
				},
			});
			static readonly relations = {
				scene: this.belongsTo(() => Scene, {
					foreignKey: 'scene_id',
					onDelete: 'cascade',
				}),
			};
		}
		open('leaky-story');
		const refused = (await rejection(Clip.query().count())) as Error;
		expect(refused.message).toContain('story_clips.scene_id cascades');
	});

	test('a script that fails half way tells where the history stands', async () => {
		const database = open();

		await rejection(
			database.run(
				new Statement(
					"INSERT INTO story_places (name) VALUES ('Harbour'); INSERT INTO nowhere VALUES (1)",
				),
			),
		);

		const [step] = await database.history.steps();
		expect(database.history.current).toBe(step!.id);
		expect(database.history.undoable).toBe(true);
	});

	test('a database that records nothing says so', async () => {
		const database = await bed.databaseWith([]);
		Model.connect(database);
		expect(
			((await rejection(database.history.undo())) as Error).message,
		).toContain('keeps no history');
		await database.transaction(async tx => {
			expect(() => tx.step).toThrow('recorded()');
		});
	});

	test('the logger takes a move for what it is', async () => {
		const { database, scene } = await told();
		await scene.update({ title: 'Late' });
		const log = console.log;
		const lines: string[] = [];
		console.log = (line: string) => void lines.push(line);
		try {
			database.loggerEnabled = true;
			await database.history.undo();
		} finally {
			database.loggerEnabled = false;
			console.log = log;
		}
		expect(lines[0]).toMatch(/^\[orm\] UNDO — took/);
	});
});

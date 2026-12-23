import { afterEach, describe, expect, test } from 'bun:test';

import type { Database } from '../../src/database/database';
import { DatabaseError } from '../../src/errors';
import { Model } from '../../src/model/model';
import { TestBed } from '../../test-kit/database';
import { rejection } from '../../test-kit/rejection';
import { Watch } from '../../test-kit/watch.svelte';
import { Scene } from '../harness/story.svelte';

describe('clearing the history', () => {
	const bed = TestBed.use();
	afterEach(() => {
		Model.$default = null;
	});

	function open(): Database {
		const database = bed.database({ migrations: 'story' });
		Model.connect(database);
		return database;
	}

	test('leaves nothing to undo or redo, and the rows as they are', async () => {
		const { history } = open();
		const scene = await Scene.create({ title: 'One', position: 'a' });
		await scene.update({ title: 'Two' });
		const forgotten = history.current;
		await scene.update({ title: 'Three' });
		await history.undo();
		const shown = new Watch(() => [
			history.undoable,
			history.redoable,
			history.current,
		]);
		expect(shown.last).toEqual([true, true, forgotten]);

		await history.clear();
		expect(shown.last).toEqual([false, false, 0]);
		shown.stop();
		expect(scene.title).toBe('Two');
		expect(await Scene.query().pluck('title')).toEqual(['Two']);
		expect(await history.steps()).toEqual([]);
		expect(await history.undo()).toEqual([]);
		expect(await rejection(history.goTo(forgotten))).toBeInstanceOf(
			DatabaseError,
		);

		await scene.update({ title: 'Four' });
		expect(history.current).toBeGreaterThan(forgotten);
		await history.undo();
		expect(scene.title).toBe('Two');
		expect(history.undoable).toBe(false);
	});

	test('with the transaction that made the first rows, those cannot be undone', async () => {
		const database = open();
		const { history } = database;
		await database.transaction(async tx => {
			await Scene.create({ title: 'One', position: 'a' }, tx);
			await history.clear(tx);
		});
		expect(history.undoable).toBe(false);
		await history.undo();
		expect(await Scene.query().count()).toBe(1);
	});

	test('in a transaction that rolls back forgets nothing', async () => {
		const database = open();
		const { history } = database;
		const scene = await Scene.create({ title: 'One', position: 'a' });
		await scene.update({ title: 'Two' });
		const { current } = history;
		await rejection(
			database.transaction(async tx => {
				await history.clear(tx);
				throw new Error('stop');
			}),
		);
		expect([history.current, history.undoable]).toEqual([current, true]);
		await history.undo();
		expect(scene.title).toBe('One');
	});

	test('is refused by a database that records nothing', async () => {
		const database = await bed.databaseWith([]);
		Model.connect(database);
		expect(
			((await rejection(database.history.clear())) as Error).message,
		).toContain('keeps no history');
	});
});

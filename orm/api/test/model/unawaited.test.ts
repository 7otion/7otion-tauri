import { describe, expect, test } from 'bun:test';

import { LiveRegistry, type Live } from '../../src/query/live';
import { User } from '../harness/models';
import { OrmBed } from '../harness/orm';
import { reported } from '../../test-kit/unawaited';

/** A live value whose asking again fails with `failure`. */
function failing(failure: Error, released = false): Live {
	return {
		modelClass: User,
		released,
		reconcile: async () => {},
		refetch: async () => {
			throw failure;
		},
	};
}

describe('a live value that asks again by itself', () => {
	const orm = OrmBed.use();
	const errors = reported();

	test('reports a failure nobody awaits once', async () => {
		const db = await orm.open();
		const registry = LiveRegistry.of(db);
		const failure = new Error('no');
		const seen = registry.version(User);
		await User.create({ name: 'Ann' });

		registry.follow(failing(failure), seen);
		await registry.turn(async () => {});

		expect(errors).toEqual([failure]);
	});

	test('reports nothing once its owner released it', async () => {
		const db = await orm.open();
		const registry = LiveRegistry.of(db);
		const seen = registry.version(User);
		await User.create({ name: 'Ann' });

		registry.follow(failing(new Error('no'), true), seen);
		await registry.turn(async () => {});

		expect(errors).toEqual([]);
	});

	test('a refetch after a commit fails the write, and is not reported again', async () => {
		const db = await orm.open();
		const registry = LiveRegistry.of(db);
		const failure = new Error('no');
		const live = failing(failure);
		live.reconcile = async () => {
			throw failure;
		};
		registry.add(live);

		const thrown = await User.create({ name: 'Ann' }).then(
			() => null,
			(error: unknown) => error,
		);

		expect(thrown).toMatchObject({
			failures: [{ source: 'collections', error: failure }],
		});
		expect(errors).toEqual([]);
	});
});

import { describe, expect, test } from 'bun:test';

import { Statement } from '../../src/database/statement';
import { crate } from '../../test-kit/crate';
import { TestBed } from '../../test-kit/database';
import { rejection } from '../../test-kit/rejection';

describe('a harness that ended under a test', () => {
	const bed = TestBed.use();
	const one = () => bed.database().run(new Statement('SELECT 1 AS one'));

	test('fails what is asked of it, and the next test has another', async () => {
		const ended = bed.crate;
		await one();
		// As Bun does with a test that ran out of time.
		(ended as unknown as { process: Bun.Subprocess }).process.kill();
		await rejection(one());
		expect(ended.hasEnded).toBe(true);

		crate.current = crate.open();
		expect(crate.current).not.toBe(ended);
		expect((await one()).rows).toEqual([{ one: 1 }]);
	});
});

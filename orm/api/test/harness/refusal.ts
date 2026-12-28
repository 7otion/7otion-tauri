import { expect } from 'bun:test';

import { OrmError } from '../../src/errors';
import { rejection } from '../../test-kit/rejection';

/** What the `OrmError` says that `run` throws. */
export function refusal(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		expect((error as Error).constructor).toBe(OrmError);
		return (error as Error).message;
	}
	throw new Error('[test] Nothing was refused.');
}

/** What the `OrmError` says that `work` rejects with. */
export async function refused(work: Promise<unknown>): Promise<string> {
	const error = await rejection(work);
	expect(error.constructor).toBe(OrmError);
	return error.message;
}

import { afterEach, beforeEach } from 'bun:test';

import { Unawaited } from '../src/errors';

/** What `Unawaited` was handed during the test, collected in place of the uncaught default, which is put back after. */
export function reported(): unknown[] {
	const errors: unknown[] = [];
	beforeEach(() => {
		errors.length = 0;
		Unawaited.report = error => void errors.push(error);
	});
	afterEach(() => {
		Unawaited.report = Unawaited.uncaught;
	});
	return errors;
}

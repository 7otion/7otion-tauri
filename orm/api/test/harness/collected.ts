import { numberOfDFGCompiles } from 'bun:jsc';

const ROUNDS = 3;
const CALLS_PER_TURN = 1000;

/**
 * Collects whatever nothing holds. JavaScriptCore compiles a hot function on another thread, and
 * holds the values it was called with until that code is put in place, which it does as it
 * compiles another one: so one is made hot first.
 */
export async function collected(): Promise<void> {
	const hot = new Function('a', 'b', 'return a + b') as (
		a: number,
		b: number,
	) => number;
	while (numberOfDFGCompiles(hot) === 0) {
		for (let call = 0; call < CALLS_PER_TURN; call++) hot(call, call);
		await Bun.sleep(0);
	}
	for (let round = 0; round < ROUNDS; round++) {
		await Bun.sleep(0);
		Bun.gc(true);
	}
}

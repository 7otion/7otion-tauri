import { numberOfDFGCompiles } from 'bun:jsc';

const CALLS_PER_TURN = 1000;
/** Hundreds of collections, for a busy machine: what is held is still there after them. */
const LONGEST_MS = 20_000;
/** For a test that collects, more than that. */
export const COLLECTING_MS = 30_000;

/**
 * Collects until all of `gone`, which nothing should hold, are; fails where something does.
 * JavaScriptCore compiles a hot function on another thread, and holds the values it was called with
 * until that code is put in place, which it does as it compiles another one: so one is made hot
 * before each collection, until the engine has let go of its own.
 */
export async function collected(
	gone: readonly WeakRef<object>[],
): Promise<void> {
	const end = Date.now() + LONGEST_MS;
	while (gone.some(ref => ref.deref() !== undefined)) {
		if (Date.now() > end)
			throw new Error('[test] What nothing should hold is held.');
		await compiled();
		// What a `deref` gave is held until the turn it was asked in is over.
		await Bun.sleep(0);
		Bun.gc(true);
	}
}

/** Has the engine compile a function of its own. */
async function compiled(): Promise<void> {
	const hot = new Function('a', 'b', 'return a + b') as (
		a: number,
		b: number,
	) => number;
	while (numberOfDFGCompiles(hot) === 0) {
		for (let call = 0; call < CALLS_PER_TURN; call++) hot(call, call);
		await Bun.sleep(0);
	}
}

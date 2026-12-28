/** Well past what a write from Rust takes to be told of on a busy machine, and within a test's own five seconds. */
const LONGEST_MS = 4000;

/** Waits for what nobody awaits to have come true; after that it goes on, for the test to say what is there instead. */
export async function until(isSo: () => boolean): Promise<void> {
	const end = Date.now() + LONGEST_MS;
	while (!isSo() && Date.now() < end) await Bun.sleep(1);
}

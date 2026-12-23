/** Waits for what nobody awaits to have come true; after `ms` it goes on, for the test to say what is there instead. */
export async function until(isSo: () => boolean, ms = 1000): Promise<void> {
	const end = Date.now() + ms;
	while (!isSo() && Date.now() < end) await Bun.sleep(1);
}

/** Counts the writes that landed and the transactions that ended, so two of them can be told apart in time. */
export class Clock {
	private static ticks = 0;

	/** The moment a read begins: what lands after it is newer than what the read answers. */
	static now(): number {
		return Clock.ticks;
	}

	/** Something landed: a moment later than every one before it. */
	static tick(): number {
		return ++Clock.ticks;
	}
}

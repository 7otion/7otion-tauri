/** What a commit has to tell waits here, and goes out in one synchronous block: Svelte shows the commit at once. */
export class Notices {
	private static depth = 0;
	private static readonly waiting: (() => void)[] = [];
	/** Where `during` puts what is sent now. */
	private static kept: (() => void)[] | null = null;

	static hold(): void {
		Notices.depth++;
	}

	static release(): void {
		if (--Notices.depth > 0) return;
		for (const notice of Notices.waiting.splice(0)) notice();
	}

	/** Runs `work`, and keeps in `kept` what it sends. */
	static during(kept: (() => void)[], work: () => void): void {
		const before = Notices.kept;
		Notices.kept = kept;
		try {
			work();
		} finally {
			Notices.kept = before;
		}
	}

	/** Runs `notice` now, or on release while held. */
	static send(notice: () => void): void {
		if (Notices.kept) Notices.kept.push(notice);
		else if (Notices.depth > 0) Notices.waiting.push(notice);
		else notice();
	}
}

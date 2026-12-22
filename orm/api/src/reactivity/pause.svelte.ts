import { untrack } from 'svelte';

/** Puts off what commits make a value ask while nobody looks at it; looked at again, it asks once. */
export class Pause {
	/** Whether what is being made now is looked at; null when it never pauses. */
	private static isShown: (() => boolean) | null = null;
	private missed = false;

	private constructor(
		private readonly isShown: () => boolean,
		catchUp: () => void,
	) {
		$effect(() => {
			if (!isShown()) return;
			untrack(() => {
				if (!this.missed) return;
				this.missed = false;
				catchUp();
			});
		});
	}

	/** Runs `make`: the values it makes pause while `isShown` says false, and never when it is null. */
	static during(isShown: (() => boolean) | null, make: () => void): void {
		const previous = Pause.isShown;
		Pause.isShown = isShown;
		try {
			make();
		} finally {
			Pause.isShown = previous;
		}
	}

	/** The pause of a value being made; null when it never pauses. */
	static of(catchUp: () => void): Pause | null {
		return Pause.isShown && new Pause(Pause.isShown, catchUp);
	}

	/** Whether the value is to ask nothing now; what it would have asked is then caught up on. */
	holds(): boolean {
		if (untrack(this.isShown)) return false;
		this.missed = true;
		return true;
	}
}

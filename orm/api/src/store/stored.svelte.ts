import { untrack } from 'svelte';

export interface StoredOptions {
	/** Rejects a stored value; a rejected one falls back to the initial value. */
	validate?: (value: unknown) => boolean;
}

/** Where stored values are kept, as JSON text by key. Reads are synchronous, so a value is whole the moment its store is made. */
export interface StoredBackend {
	/** Null when the key holds nothing. */
	read(key: string): string | null;
	/** Null removes the key. */
	write(key: string, raw: string | null): void;
	erase(prefix: string): void;
}

/** A storage that is full, blocked or missing keeps nothing and reads as empty. */
const local: StoredBackend = {
	read(key) {
		try {
			return localStorage.getItem(key);
		} catch {
			return null;
		}
	},
	write(key, raw) {
		try {
			if (raw === null) localStorage.removeItem(key);
			else localStorage.setItem(key, raw);
		} catch {
			// A full or blocked storage must not break the write.
		}
	},
	erase(prefix) {
		try {
			for (const key of Object.keys(localStorage)) {
				if (key.startsWith(prefix)) localStorage.removeItem(key);
			}
		} catch {
			// No storage, nothing to erase.
		}
	},
};

/** A value kept under its key in a `StoredBackend`: read once when made, written as JSON on every assignment. */
export class Stored<T> {
	/** The default backend, `localStorage`. */
	static readonly local: StoredBackend = local;

	/** Where values made from now on are kept; each keeps the backend it was made with. */
	static backend: StoredBackend = local;

	#value: T;
	readonly #backend: StoredBackend;

	constructor(
		readonly key: string,
		initial: T,
		options?: StoredOptions,
	) {
		this.#backend = Stored.backend;
		this.#value = $state.raw(this.load(initial, options));
	}

	get current(): T {
		return this.#value;
	}

	/** Replaced whole: a change made inside the value held is neither seen nor saved. */
	set current(value: T) {
		// Read untracked: an effect that assigns must not depend on what it assigns.
		if (
			Object.is(
				value,
				untrack(() => this.#value),
			)
		)
			return;
		// Kept first: a backend that refuses it throws, and the value stays what it was.
		this.save(value);
		this.#value = value;
	}

	/** Drops every value of `Stored.backend` whose key begins with `prefix`, for a namespace that will not open again. */
	static erase(prefix: string): void {
		Stored.backend.erase(prefix);
	}

	private save(value: T): void {
		let raw: string | undefined;
		try {
			raw = JSON.stringify(value);
		} catch {
			// A value JSON cannot write is held, not saved.
			return;
		}
		this.#backend.write(this.key, raw ?? null);
	}

	private load(initial: T, options?: StoredOptions): T {
		const raw = this.#backend.read(this.key);
		if (raw === null) return initial;
		try {
			const stored: unknown = JSON.parse(raw);
			return options?.validate && !options.validate(stored)
				? initial
				: (stored as T);
		} catch {
			return initial;
		}
	}
}

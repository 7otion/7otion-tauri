import { Signal } from '../reactivity/signal.svelte';

const edit = (column: string): string => `$edit:${column}`;

export class ModelSignals {
	private readonly row = new Signal();
	private readonly exists = new Signal();
	private readonly edits = new Signal();
	private readonly unwritten = new Signal();
	private written: Map<string, Signal> | null = null;

	committed(columns: readonly string[]): void {
		this.bump(columns);
		this.row.bump();
	}

	gone(columns: Iterable<string>): void {
		this.bumpAll(columns);
		this.row.bump();
		this.exists.bump();
	}

	created(): void {
		this.row.bump();
		this.exists.bump();
	}

	edited(columns: readonly string[]): void {
		this.bump(columns.map(edit));
		this.edits.bump();
	}

	pointed(name: string): void {
		this.bump([name]);
	}

	readRow(): void {
		this.row.read();
	}

	readExists(): void {
		this.exists.read();
	}

	readColumn(name: string): void {
		this.read(name);
	}

	readRelation(name: string): void {
		this.read(name);
	}

	readEdit(name: string): void {
		this.read(edit(name));
		this.read(name);
	}

	readEdits(): void {
		this.edits.read();
	}

	private read(key: string): void {
		(this.written?.get(key) ?? this.unwritten).read();
	}

	private bump(keys: readonly string[]): void {
		const written = (this.written ??= new Map());
		let first = false;
		for (const key of keys) {
			let signal = written.get(key);
			if (!signal) {
				signal = new Signal();
				written.set(key, signal);
				first = true;
			}
			signal.bump();
		}
		if (first) this.unwritten.bump();
	}

	private bumpAll(keys: Iterable<string>): void {
		this.unwritten.bump();
		for (const key of keys) this.written?.get(key)?.bump();
	}
}

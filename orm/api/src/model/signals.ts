import { Notices } from '../reactivity/notices';
import { Signal } from '../reactivity/signal.svelte';

const edit = (column: string): string => `$edit:${column}`;
const VERSIONS = '$versions';

export class ModelSignals {
	private readonly row = new Signal();
	private readonly exists = new Signal();
	private readonly edits = new Signal();
	private readonly unwritten = new Signal();
	private written: Map<string, Signal> | null = null;
	/** The writes without a transaction that landed and are not settled. */
	private unsettled = 0;
	/** What the relations loaded again for those writes have to tell. */
	private kept: (() => void)[] = [];

	committed(columns: readonly string[]): void {
		this.bump(columns);
		this.row.bump();
	}

	gone(columns: Iterable<string>): void {
		this.bumpAll(columns);
		this.row.bump();
		this.exists.bump();
	}

	/** The row is gone, and its edits with it. */
	dropped(): void {
		this.edits.bump();
	}

	created(columns: Iterable<string> = []): void {
		this.bumpAll(columns);
		this.row.bump();
		this.exists.bump();
	}

	/** An edit of the app's own, which waits for no commit. */
	edited(columns: readonly string[]): void {
		for (const signal of this.of(columns.map(edit))) signal.tell();
		this.edits.tell();
	}

	pointed(name: string): void {
		this.relate(() => this.bump([name]));
	}

	/** The row holds a version it did not. */
	versionsLoaded(): void {
		this.bump([VERSIONS]);
	}

	/** Runs `work`, which changes what a relation holds; it is told with the write that landed, if one waits to be settled. */
	relate(work: () => void): void {
		if (this.unsettled > 0) Notices.during(this.kept, work);
		else work();
	}

	/** A write without a transaction landed: what its relations change is kept until `settled`. */
	landed(): void {
		this.unsettled++;
	}

	settled(): void {
		this.unsettled--;
		for (const notice of this.kept.splice(0)) Notices.send(notice);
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

	readVersions(): void {
		this.read(VERSIONS);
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
		for (const signal of this.of(keys)) signal.bump();
	}

	/** What the readers of `keys` depend on; those of a key written for the first time read `unwritten`. */
	private of(keys: readonly string[]): Signal[] {
		const written = (this.written ??= new Map<string, Signal>());
		const signals: Signal[] = [];
		let first = false;
		for (const key of keys) {
			let signal = written.get(key);
			if (!signal) {
				signal = new Signal();
				written.set(key, signal);
				first = true;
			}
			signals.push(signal);
		}
		if (first) signals.push(this.unwritten);
		return signals;
	}

	private bumpAll(keys: Iterable<string>): void {
		this.unwritten.bump();
		for (const key of keys) this.written?.get(key)?.bump();
	}
}

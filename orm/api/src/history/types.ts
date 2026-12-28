import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import type { WriteKind } from '../query/live';
import type { Keep } from './wire';

/** One transaction that changed recorded rows. */
export interface Step {
	readonly id: number;
	/**
	 * `done` while its changes are in the tables, `undone` while a redo would come to it, and
	 * `setAside` once something else was written instead.
	 */
	readonly state: 'done' | 'undone' | 'setAside';
	/** From before an update of the app that undo cannot go past: it can be read, not returned to. */
	readonly isClosed: boolean;
}

/** A row that going through the history changed. For a translation, the row's version in its language, `updated`. */
export interface MovedRow {
	readonly kind: WriteKind;
	readonly model: Model;
}

/** A row by its key, of a table no model may be known for; a translation is told as its row in another language. */
export interface RowRef {
	readonly table: string;
	readonly model: ModelClass | null;
	readonly key: Readonly<Record<string, unknown>>;
	/** The main language for the row itself, null where the file has none. */
	readonly language: string | null;
}

/** A row two steps differ in. */
export interface RowDifference extends RowRef {
	readonly kind: WriteKind;
	/** The columns that differ; every one of a row that is only in one, and null in the other. */
	readonly before: Readonly<Record<string, unknown>> | null;
	readonly after: Readonly<Record<string, unknown>> | null;
}

/**
 * One change of a step that meets something else in its place. About one column when `column`
 * names it, `now` and `step` being its values; else about the row, and they are the row's columns,
 * or null where there is no row.
 */
export interface Clash extends RowRef {
	/** Names it among `choices`. */
	readonly id: string;
	/**
	 * `changed`: what the step changed was changed since. `taken`: another row holds the key or
	 * unique value. `missing`: the row it points at is gone. `used`: rows made since point at it.
	 */
	readonly reason: 'changed' | 'taken' | 'missing' | 'used';
	readonly column: string | null;
	/** What is there. */
	readonly now: unknown;
	/** What the step would put there. */
	readonly step: unknown;
	/** The rows in the way, the ones pointing at it, or the missing one. */
	readonly others: readonly RowRef[];
}

/** Which side of a clash stays: what is there now, or what the step puts there. */
export interface Choice {
	readonly id: string;
	readonly keep: Keep;
}

export interface TravelOptions {
	/** Goes on without what the tables no longer take, in place of a `ClashError`. */
	leaveOut?: boolean;
}

export interface RepeatOptions {
	/** A clash with its choice, as in `clashes.map(clash => ({ ...clash, keep: 'now' }))`. */
	choices?: readonly Choice[];
}

/** What taking one step back, or bringing it back, did. */
export interface Repeated {
	readonly rows: readonly MovedRow[];
	/** What is still to be decided; while there is any, nothing was written. */
	readonly clashes: readonly Clash[];
}

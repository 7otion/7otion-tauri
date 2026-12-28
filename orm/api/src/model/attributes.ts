import { Clock } from '../database/clock';
import type { Transaction } from '../database/transaction';
import { OrmError } from '../errors';
import type { Table } from '../schema/table';
import { Uuid } from '../schema/uuid';
import type { Cell } from '../sql/conditions';
import { Flights, type Flight } from './flights';

/**
 * A row's values as the database holds them (`committed`), and the edits made on its draft
 * (`pending`). The model reads the first, the draft the second over the first.
 */
export class Attributes {
	private committed: Record<string, unknown> = {};
	private pending: Record<string, unknown> = {};
	/** False until the row was read or inserted: a never-saved row has no committed values to show. */
	private loaded = false;
	/** The key of a never-saved row, where the ORM makes it. Made when first asked for, so none is for a row that was read. */
	private newKey: Uuid | null = null;
	/** Pending values equal to the committed one, no edit while they stay so: when each was assigned, on `Clock`; 0 for one nobody assigned. */
	private readonly unedited = new Map<string, number>();
	/** Columns written through a transaction: while it is open, a read made outside it does not overwrite them. */
	private readonly writtenIn = new Map<string, Transaction>();
	/** When each column was last written, on `Clock`. */
	private readonly writtenAt = new Map<string, number>();
	/** When the read that gave the values began, on `Clock`, but for the columns `columnsReadAt` holds. */
	private readAt = 0;
	private columnsReadAt: Map<string, number> | null = null;
	/** The transaction each committed value was written or read in, which its rollback takes back; none for a value from outside one. */
	private readonly committedIn = new Map<string, Transaction>();
	/** @internal */
	readonly flights = new Flights();

	constructor(
		private readonly table: Table,
		private readonly modelName: string,
	) {}

	/** @internal The committed value, for the ORM's own reads; the model's getter goes through `committedValue`. */
	get(column: string): unknown {
		return this.committed[column];
	}

	/** The committed value as SQLite compares it; undefined when it is not known. */
	cell(column: string): Cell | undefined {
		if (!this.loaded || !(column in this.committed)) return undefined;
		// Written in a transaction that may yet roll back.
		if (this.writtenIn.get(column)?.settledAt === null) return undefined;
		const declared = this.table.column(column);
		const value = declared.storedForm(this.committed[column]);
		return value === undefined
			? undefined
			: { value, nocase: declared.isNocase };
	}

	/** What the model shows. A never-saved row has nothing to show yet but a key the ORM made; its draft has. */
	committedValue(column: string): unknown {
		if (!this.loaded) {
			if (column === this.table.primaryKey.made)
				return this.draftValue(column);
			throw new OrmError(
				`[orm] This ${this.modelName} is not saved yet, so it has no ${column} to show. ` +
					`Read what is being set through its draft: model.draft().${column}.`,
			);
		}
		if (!(column in this.committed)) {
			throw new OrmError(
				`[orm] This ${this.modelName} was read without ${column}, so it has no ${column} to ` +
					`show. Select ${column} in the query that reads it, or read the row whole.`,
			);
		}
		return Attributes.handedOut(this.committed[column]);
	}

	/** What the draft shows: the pending value, or else the committed one. */
	draftValue(column: string): unknown {
		return column in this.pending
			? this.pending[column]
			: Attributes.handedOut(this.underDraft(column));
	}

	/** What `column` holds without the edits. */
	private underDraft(column: string): unknown {
		if (this.loaded || column !== this.table.primaryKey.made)
			return this.committed[column];
		return (this.newKey ??= Uuid.create());
	}

	/** Bytes cannot be frozen, so a committed blob goes out as a copy. */
	private static handedOut(value: unknown): unknown {
		if (value instanceof Uint8Array) return value.slice();
		return ArrayBuffer.isView(value) ? structuredClone(value) : value;
	}

	/** Copies of every column of the model's own as the draft shows it, pending over committed. */
	draftValues(): Record<string, unknown> {
		const { made } = this.table.primaryKey;
		const values = { ...this.committed, ...this.pending };
		if (!this.loaded && made !== null) values[made] = this.draftValue(made);
		return Object.fromEntries(
			Object.entries(this.table.own(values)).map(([column, value]) => [
				column,
				this.table.column(column).copy(value),
			]),
		);
	}

	/** Records a pending edit. A frozen value, as read from another model, is stored as a copy the draft can edit. */
	assign(column: string, value: unknown): void {
		this.pending[column] = this.assignable(column, value);
		this.edited(column);
	}

	/** @internal The pending value of `column` was assigned or edited in place, maybe back to what the row holds. */
	edited(column: string): void {
		// With a write of the column under way, it may be there to undo that write.
		const changesNothing =
			this.loaded &&
			column in this.committed &&
			!this.flights.last(column) &&
			this.table
				.column(column)
				.storesAs(this.pending[column], this.committed[column]);
		if (changesNothing) this.unedited.set(column, Clock.now());
		else this.unedited.delete(column);
	}

	/** @internal `value` as a pending edit of `column` stores it; refuses what no edit may set. */
	assignable(column: string, value: unknown): unknown {
		if (!this.table.has(column)) {
			throw new OrmError(
				`[orm] ${this.modelName} declares no column named '${column}'.`,
			);
		}
		if (this.table.computed.includes(column)) {
			throw new OrmError(
				`[orm] ${this.modelName}.${column} is generated, so the database computes it ` +
					'from the row. It cannot be assigned.',
			);
		}
		if (this.table.timestamps.owns(column)) {
			throw new OrmError(
				`[orm] ${this.modelName}.${column} is a timestamp, which the ORM maintains: ` +
					'it is set on insert and refreshed on every update. It cannot be assigned.',
			);
		}
		this.table.assertChangeable(column);
		if (value === undefined) {
			throw new OrmError(
				`[orm] ${this.modelName}.${column} was assigned undefined, which no column holds. ` +
					'Assign null to clear it.',
			);
		}
		if (
			this.loaded &&
			column === this.table.primaryKey.made &&
			value !== this.committed[column]
		) {
			throw new OrmError(
				`[orm] ${this.modelName}.${column} is a uuid the row keeps for good. ` +
					'Another one can only be given to a new row, as to create().',
			);
		}
		return value !== null &&
			typeof value === 'object' &&
			Object.isFrozen(value)
			? this.table.column(column).copy(value)
			: value;
	}

	/**
	 * @internal What `other`, a second instance of the row, was told later than this one. `seen` is
	 * the write it was first read after, though before its answer: of what that one wrote, but for
	 * what was written here since, it knows more.
	 */
	takeNewer(
		other: Attributes,
		seen?: { columns: ReadonlySet<string>; at: number },
	): void {
		for (const [name, value] of Object.entries(other.committed)) {
			const isOfSeen =
				seen?.columns.has(name) === true &&
				(this.writtenAt.get(name) ?? 0) <= seen.at;
			if (
				!isOfSeen &&
				name in this.committed &&
				other.knownAt(name) <= this.knownAt(name)
			)
				continue;
			this.commit(name, value);
			this.noteRead([name], other.knownAt(name));
		}
	}

	/** Since when the value is known: what a transaction wrote, since it was over. */
	private knownAt(name: string): number {
		return Math.max(
			this.writtenAt.get(name) ?? 0,
			this.writtenIn.get(name)?.settledAt ?? 0,
			this.columnsReadAt?.get(name) ?? this.readAt,
		);
	}

	/** @internal The edits of `other`, a second instance of the row, on the columns that have none here. */
	takeEdits(other: Attributes): void {
		for (const column of other.dirty()) {
			if (this.dirty().includes(column)) continue;
			this.pending[column] = other.pending[column];
			this.unedited.delete(column);
		}
	}

	isPending(column: string): boolean {
		return column in this.pending;
	}

	/** Drops pending edits: those columns, or every one. */
	discard(columns?: readonly string[]): void {
		for (const column of columns ?? Object.keys(this.pending)) {
			delete this.pending[column];
			this.unedited.delete(column);
		}
	}

	/** @internal Copies of every pending value, for `pendingChangedSince`. */
	pendingSnapshot(): Record<string, unknown> {
		return Object.fromEntries(
			Object.entries(this.pending).map(([column, value]) => [
				column,
				this.table.column(column).snapshot(value),
			]),
		);
	}

	/** @internal What the draft shows for every column, pending copied so an edit in place is told apart. */
	shownSnapshot(): Record<string, unknown> {
		const shown: Record<string, unknown> = {};
		for (const [name, column] of this.table.columns) {
			shown[name] =
				name in this.pending
					? column.snapshot(this.pending[name])
					: this.underDraft(name);
		}
		return shown;
	}

	/** @internal The columns the draft shows differently than when `shownSnapshot()` took `before`. */
	shownChangedSince(before: Readonly<Record<string, unknown>>): string[] {
		return [...this.table.columns.keys()].filter(name => {
			const shown = this.draftValue(name);
			return (
				shown !== before[name] &&
				!this.table.column(name).storesAs(shown, before[name])
			);
		});
	}

	/** @internal The pending columns set or edited in place since `pendingSnapshot()` took `before`. */
	pendingChangedSince(before: Readonly<Record<string, unknown>>): string[] {
		return Object.keys(this.pending).filter(
			column =>
				!(column in before) ||
				(this.pending[column] !== before[column] &&
					!this.table
						.column(column)
						.storesAs(this.pending[column], before[column])),
		);
	}

	all(): Readonly<Record<string, unknown>> {
		return this.committed;
	}

	/** The committed value; for a row never saved, what its draft holds, since that is what its key will be. */
	persisted(column: string): unknown {
		return this.loaded ? this.committed[column] : this.draftValue(column);
	}

	/** Undefined where a row was read without that column, so an assignment cannot stand in for it. */
	persistedKey(): unknown[] {
		return this.table.primaryKey.columns.map(column =>
			this.loaded && !(column in this.committed)
				? undefined
				: this.persisted(column),
		);
	}

	persistedKeySignature(): string | null {
		return this.table.signature(
			this.table.primaryKey.columns,
			this.persistedKey(),
		);
	}

	/** @internal A row as read by what `began` then: those columns are committed, and any pending edit on them is dropped. */
	accept(values: Readonly<Record<string, unknown>>, began = 0): void {
		for (const [column, value] of Object.entries(values)) {
			this.committed[column] = this.table.column(column).frozen(value);
			delete this.pending[column];
			this.unedited.delete(column);
		}
		this.readAt = began;
		this.loaded = true;
	}

	/**
	 * @internal A fresh read, made in `readIn`. Pending edits stay; a column written in another
	 * transaction not over when the read `began` keeps its value, and so does one written, or read
	 * by a later read, since. A read that shows what a write under way sends leaves it to that write
	 * to tell, unless the row was told of as written elsewhere. Returns the columns that hold another
	 * value now.
	 */
	refreshed(
		values: Readonly<Record<string, unknown>>,
		readIn?: Transaction,
		began = Clock.now(),
		isTold = false,
	): string[] {
		const changed: string[] = [];
		const isEarly =
			!isTold && this.flights.areUnderWay && this.showsUnderWay(values);
		const read: string[] = [];
		for (const [name, value] of Object.entries(values)) {
			const isKnown = this.loaded && name in this.committed;
			if (
				(isKnown && (isEarly || this.isReadSince(name, began))) ||
				this.isWrittenSince(name, began, readIn)
			)
				continue;
			const column = this.table.column(name);
			if (!isKnown || !column.storesAs(value, this.committed[name]))
				changed.push(name);
			this.commit(name, column.frozen(value), readIn);
			read.push(name);
		}
		this.noteRead(read, began);
		this.loaded = true;
		return changed;
	}

	private noteRead(columns: readonly string[], began: number): void {
		if (columns.length === Object.keys(this.committed).length) {
			this.readAt = began;
			this.columnsReadAt = null;
			return;
		}
		this.columnsReadAt ??= new Map();
		for (const name of columns) this.columnsReadAt.set(name, began);
	}

	/** Written since `moment`, or in a transaction other than `own` not over by then. */
	private isWrittenSince(
		name: string,
		moment: number,
		own?: Transaction,
	): boolean {
		const writer = this.writtenIn.get(name);
		if (
			writer &&
			writer !== own &&
			(writer.settledAt === null || writer.settledAt > moment)
		)
			return true;
		return (this.writtenAt.get(name) ?? 0) > moment;
	}

	/** @internal Whether a read begun since `moment` gave any of the values. */
	wasReadSince(moment: number): boolean {
		return (
			this.readAt > moment ||
			[...(this.columnsReadAt?.values() ?? [])].some(at => at > moment)
		);
	}

	private isReadSince(name: string, moment: number): boolean {
		return (this.columnsReadAt?.get(name) ?? this.readAt) > moment;
	}

	/** Whether `values` is the row as a write under way leaves it, landed before its answer came. */
	private showsUnderWay(values: Readonly<Record<string, unknown>>): boolean {
		return this.flights.some(sent => {
			const read = Object.keys(sent).filter(name => name in values);
			return (
				read.every(name =>
					this.table.column(name).storesAs(values[name], sent[name]),
				) &&
				read.some(
					name =>
						!this.table
							.column(name)
							.storesAs(values[name], this.committed[name]),
				)
			);
		});
	}

	/**
	 * @internal What `own`, `from`'s own instance of the row, held once `from` had committed, its
	 * last write at `at`. A column written since keeps its value, by `from` through this instance
	 * included, and so does one read since the commit, or that another transaction still open wrote.
	 * Returns those transactions: should one roll back, what `own` held is to be taken then.
	 */
	adopt(own: Attributes, at: number, from: Transaction): Set<Transaction> {
		const open = new Set<Transaction>();
		for (const [name, value] of Object.entries(own.committed)) {
			const writer = this.writtenIn.get(name);
			if (writer?.settledAt === null) {
				open.add(writer);
				continue;
			}
			const theirs = own.writtenAt.get(name);
			// Only read there, it is what this instance wrote in the same transaction, or older.
			if (theirs === undefined && writer === from) continue;
			if ((this.writtenAt.get(name) ?? 0) > (theirs ?? at)) continue;
			if (this.isReadSince(name, from.settledAt ?? at)) continue;
			this.writtenIn.set(name, from);
			this.commit(name, this.table.column(name).frozen(value), from);
		}
		this.loaded = true;
		return open;
	}

	/**
	 * @internal The pending value of a column the draft hands out to edit in place: made as a
	 * copy of the committed value when there is none yet, so the frozen truth stays as it is.
	 */
	pendingCopy(column: string): object {
		if (!(column in this.pending)) {
			this.pending[column] = this.table
				.column(column)
				.copy(this.committed[column]);
			this.unedited.set(column, 0);
		}
		return this.pending[column] as object;
	}

	/** Sets a committed value, known in `tx`. A pending value never edited follows it rather than stay as an edit of the old one. */
	private commit(column: string, value: unknown, tx?: Transaction): void {
		const type = this.table.column(column);
		if (
			this.unedited.has(column) &&
			!type.storesAs(this.pending[column], value)
		) {
			this.unedited.delete(column);
			if (type.storesAs(this.pending[column], this.committed[column]))
				delete this.pending[column];
		}
		this.committed[column] = value;
		if (tx) this.committedIn.set(column, tx);
		else this.committedIn.delete(column);
	}

	/** @internal `flight` is over, landed or not. What was assigned meanwhile only for what it might write is no edit where the row holds the same. */
	arrived(flight: Flight): void {
		this.flights.end(flight);
		for (const column of flight.columns) {
			if (
				column in this.pending &&
				!this.unedited.has(column) &&
				!this.flights.last(column) &&
				this.table
					.column(column)
					.storesAs(this.pending[column], this.committed[column])
			)
				this.unedited.set(column, 0);
		}
	}

	/** @internal `flight` sends `values`: told as the write begins, and again once its `:before` handlers, which may change them, have run. */
	carry(flight: Flight, values: Readonly<Record<string, unknown>>): void {
		const sent: Record<string, unknown> = {};
		for (const [name, value] of Object.entries(values)) {
			const column = this.table.column(name);
			try {
				sent[name] = column.readBack(value);
				flight.columns.add(name);
			} catch {
				// Refused by the codec, it is never sent.
				continue;
			}
			// An edit being saved is one still when put back to what it was.
			if (
				name in this.pending &&
				!column.storesAs(this.pending[name], this.committed[name])
			)
				this.unedited.delete(name);
		}
		flight.values = sent;
	}

	/** @internal The transaction still open that wrote one of `columns`, which a rollback may put back. */
	openWriterOf(columns: readonly string[]): Transaction | undefined {
		return columns
			.map(column => this.writtenIn.get(column))
			.find(writer => writer?.settledAt === null);
	}

	/** @internal Whether writing `value` would change `column`, as it is or as a write under way will leave it. */
	changes(column: string, value: unknown, own?: Flight): boolean {
		const type = this.table.column(column);
		if (!type.storesAs(value, this.committed[column])) return true;
		const last = this.flights.last(column, own);
		return last !== undefined && !type.storesAs(value, last.values[column]);
	}

	/**
	 * @internal What the row holds in `column` as far as `tx` knows. `other` is the row's other instance
	 * there, `own` whichever of the two the transaction read: each sees only the writes made through it.
	 */
	heldIn(
		tx: Transaction,
		column: string,
		other: Attributes,
		own: Attributes,
	): unknown {
		const mine = this.writtenAtIn(tx, column);
		const theirs = other.writtenAtIn(tx, column);
		const latest = mine === theirs ? own : mine > theirs ? this : other;
		return column in latest.committed
			? latest.committed[column]
			: this.committed[column];
	}

	/** When `column` was written in `tx` through this instance, on `Clock`; 0 when it was not. */
	private writtenAtIn(tx: Transaction, column: string): number {
		return this.writtenIn.get(column) === tx
			? this.writtenAt.get(column)!
			: 0;
	}

	/** @internal The columns to write in `tx`: every edit, and what was assigned to put back a value `other`, the row's other instance there, had written. */
	unsentIn(tx: Transaction, other: Attributes): string[] {
		const dirty = this.dirty();
		return Object.keys(this.pending).filter(column => {
			if (dirty.includes(column)) return true;
			const written = other.writtenAtIn(tx, column);
			return (
				written > this.writtenAtIn(tx, column) &&
				(this.unedited.get(column) ?? 0) >= written &&
				!this.table
					.column(column)
					.storesAs(this.pending[column], other.committed[column])
			);
		});
	}

	/** @internal The pending columns to write: every edit, and what puts back a value a write other than `own` is changing. */
	unsent(own?: Flight): string[] {
		const dirty = this.dirty();
		return Object.keys(this.pending).filter(
			column =>
				dirty.includes(column) ||
				(!this.unedited.has(column) &&
					this.changes(column, this.pending[column], own)),
		);
	}

	/**
	 * @internal A write landed in `tx`: `sent` as stored, `supplied` what the ORM or database
	 * filled in. A pending edit equal to what was sent is saved; any other stays.
	 */
	written(
		sent: Readonly<Record<string, unknown>>,
		supplied: Readonly<Record<string, unknown>> = {},
		tx?: Transaction,
	): void {
		for (const values of [sent, supplied]) {
			for (const [name, value] of Object.entries(values)) {
				const column = this.table.column(name);
				if (tx) this.writtenIn.set(name, tx);
				else this.writtenIn.delete(name);
				this.writtenAt.set(name, Clock.tick());
				this.commit(name, column.frozen(column.copy(value)), tx);
				if (
					name in this.pending &&
					column.storesAs(this.pending[name], value)
				)
					this.saved(name);
			}
		}
		this.loaded = true;
	}

	/** The pending value of `column` is stored. JSON stays, for whoever still edits it. */
	private saved(column: string): void {
		if (this.table.column(column).isJson) {
			this.unedited.set(column, 0);
		} else {
			delete this.pending[column];
			this.unedited.delete(column);
		}
	}

	dirty(): string[] {
		return Object.keys(this.pending).filter(
			name =>
				!this.table
					.column(name)
					.storesAs(this.pending[name], this.committed[name]),
		);
	}

	/** `from` is a copy, so a caller cannot reach the committed value through it. */
	pendingChanges(): Record<string, { from: unknown; to: unknown }> {
		const changes: Record<string, { from: unknown; to: unknown }> = {};
		for (const column of this.dirty()) {
			changes[column] = {
				from: this.table.column(column).copy(this.committed[column]),
				to: this.pending[column],
			};
		}
		return changes;
	}

	private static putBack<T>(
		name: string,
		now: Map<string, T>,
		before: ReadonlyMap<string, T>,
	): void {
		const value = before.get(name);
		if (value === undefined) now.delete(name);
		else now.set(name, value);
	}

	/** @internal The values as they are now, for `tx` to put back if it rolls back. */
	checkpoint(tx: Transaction): Checkpoint {
		const committed = { ...this.committed };
		const known = {
			committedIn: new Map(this.committedIn),
			writtenIn: new Map(this.writtenIn),
			writtenAt: new Map(this.writtenAt),
		};
		const pending = { ...this.pending };
		const loaded = this.loaded;
		const unedited = new Map(this.unedited);
		let sent: Record<string, unknown> = {};

		return {
			sending: () => {
				sent = { ...this.pending };
			},
			restore: () => {
				// Only what `tx` put there: a value from outside it was not rolled back.
				for (const [name, setIn] of this.committedIn) {
					if (setIn !== tx) continue;
					if (name in committed)
						this.committed[name] = committed[name];
					else delete this.committed[name];

					Attributes.putBack(
						name,
						this.committedIn,
						known.committedIn,
					);
					Attributes.putBack(name, this.writtenIn, known.writtenIn);
					Attributes.putBack(name, this.writtenAt, known.writtenAt);
				}
				this.loaded = loaded;
				for (const [column, at] of unedited) {
					if (
						!(column in this.pending) ||
						this.pending[column] === pending[column]
					) {
						this.unedited.set(column, at);
					}
				}
				const names = new Set([
					...Object.keys(pending),
					...Object.keys(this.pending),
				]);
				for (const name of names) {
					// Assigned by the app since the write sent its value: kept.
					const column = this.table.column(name);
					const now = this.pending[name];
					if (
						name in this.pending &&
						!(name in sent && column.storesAs(now, sent[name])) &&
						!(
							name in pending &&
							column.storesAs(now, pending[name])
						)
					) {
						continue;
					}
					if (name in pending) this.pending[name] = pending[name];
					else delete this.pending[name];
				}
			},
		};
	}
}

/** @internal Taken on a model when a write in a transaction begins. */
export interface Checkpoint {
	/** Records the pending values the write is about to send. */
	sending(): void;
	/** Puts back the committed values the transaction changed, and the pending edits the write had cleared, but for edits made since. A function it returns runs once everything else is put back. */
	restore(): (() => unknown) | undefined;
}

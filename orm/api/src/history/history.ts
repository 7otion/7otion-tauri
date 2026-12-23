import type { Bridge } from '../database/bridge';
import type { Database } from '../database/database';
import type { Transaction } from '../database/transaction';
import {
	AfterCommitError,
	ClashError,
	OrmError,
	type AfterCommitFailure,
} from '../errors';
import { Signal } from '../reactivity/signal.svelte';
import type {
	Clash,
	MovedRow,
	Repeated,
	RepeatOptions,
	RowDifference,
	Step,
	TravelOptions,
} from './types';
import type {
	Destination,
	Direction,
	Position,
	WireClash,
	WireDifference,
	WireMoved,
	WireRelations,
	WireWritten,
} from './wire';

/** @internal The models connected to the database, as its history needs them. */
export interface HistoryModels {
	relations(): WireRelations;
	/**
	 * Makes the models show `rows` as they are now, and `stand` with them. Unless `isAsked`, rows
	 * nothing on the page follows are left out.
	 */
	show(
		rows: readonly WireWritten[],
		stand: () => void,
		isAsked: boolean,
	): Promise<{ moved: MovedRow[]; failures: AfterCommitFailure[] }>;
	clash(clash: WireClash): Clash;
	difference(difference: WireDifference): RowDifference;
}

/**
 * The changes a database keeps of its recorded tables. Each transaction that changed a recorded
 * row is a step, kept in the file; going back and forth runs no model event.
 */
export class History {
	private readonly signal = new Signal();
	private position: Position = {
		order: -1,
		current: 0,
		undoable: false,
		redoable: false,
	};
	private models: HistoryModels | null = null;

	/** @internal */
	constructor(private readonly database: Database) {}

	/** Whether there is a step to undo; false until the database is open. */
	get undoable(): boolean {
		this.signal.read();
		return this.position.undoable;
	}

	/** Whether there is a step to redo. */
	get redoable(): boolean {
		this.signal.read();
		return this.position.redoable;
	}

	/** The step the database stands at, to come back to with `goTo`; 0 before the first. */
	get current(): number {
		this.signal.read();
		return this.position.current;
	}

	/** Takes back the last step. The rows it changed; none when there is nothing to undo. */
	undo(options: TravelOptions = {}): Promise<MovedRow[]> {
		return this.travel('UNDO', 'undo', options);
	}

	/** Makes the step undone last again. */
	redo(options: TravelOptions = {}): Promise<MovedRow[]> {
		return this.travel('REDO', 'redo', options);
	}

	/** Makes the recorded tables what they were at `step`. No step is lost by it. */
	goTo(step: number, options: TravelOptions = {}): Promise<MovedRow[]> {
		return this.travel(`GO TO STEP ${step}`, { step }, options);
	}

	/** Takes back what one step did and leaves what came after it, as a step of its own. */
	takeBack(step: number, options: RepeatOptions = {}): Promise<Repeated> {
		return this.repeat(`TAKE BACK STEP ${step}`, step, 'takeBack', options);
	}

	/** Does again what a step taken back or set aside did, as a step of its own. */
	bringBack(step: number, options: RepeatOptions = {}): Promise<Repeated> {
		return this.repeat(
			`BRING BACK STEP ${step}`,
			step,
			'bringBack',
			options,
		);
	}

	/** The rows that differ between two steps, from `from` to `to`. */
	compare(from: number, to: number): Promise<RowDifference[]> {
		return this.differences(`COMPARE STEPS ${from}, ${to}`, bridge =>
			bridge.compare(from, to),
		);
	}

	/** The rows one step changed. */
	changes(step: number): Promise<RowDifference[]> {
		return this.differences(`CHANGES OF STEP ${step}`, bridge =>
			bridge.changes(step),
		);
	}

	/** Every step, the last first. */
	steps(): Promise<Step[]> {
		return this.database.$ask('STEPS', bridge => bridge.steps());
	}

	/**
	 * Forgets every step, so there is nothing to undo or redo; the tables stay as they are. With
	 * `tx`, what that transaction wrote before is forgotten too, once it commits.
	 */
	async clear(tx?: Transaction): Promise<void> {
		const position = await this.database.$ask(
			'CLEAR HISTORY',
			bridge => bridge.clear(tx?.id ?? null),
			tx,
		);
		this.$stand(position);
	}

	/** @internal */
	$connect(models: HistoryModels): void {
		this.models = models;
	}

	/** @internal Where the crate says the history stands; one older than what is known is passed over. */
	$stand(position: Position | null): void {
		if (!position || position.order <= this.position.order) return;
		const before = this.position;
		this.position = position;
		if (
			before.current !== position.current ||
			before.undoable !== position.undoable ||
			before.redoable !== position.redoable
		) {
			this.signal.bump();
		}
	}

	/** @internal Shows rows written by someone else. What failed after. */
	async $show(
		rows: readonly WireWritten[],
		position: Position | null,
	): Promise<AfterCommitFailure[]> {
		if (!this.models) {
			this.$stand(position);
			return [];
		}
		const { failures } = await this.models.show(
			rows,
			() => this.$stand(position),
			false,
		);
		return failures;
	}

	private async travel(
		name: string,
		to: Destination,
		{ leaveOut = false }: TravelOptions,
	): Promise<MovedRow[]> {
		const models = this.connected();
		const moved = await this.database.$ask(name, bridge =>
			bridge.travel(to, models.relations(), leaveOut),
		);
		if (moved.clashes.length > 0) {
			throw new ClashError(
				moved.clashes.map(clash => models.clash(clash)),
			);
		}
		return this.shown(models, moved, rows => rows);
	}

	private async repeat(
		name: string,
		step: number,
		direction: Direction,
		{ choices = [] }: RepeatOptions,
	): Promise<Repeated> {
		const models = this.connected();
		const chosen = Object.fromEntries(
			choices.map(({ id, keep }) => [id, keep]),
		);
		const moved = await this.database.$ask(name, bridge =>
			bridge.repeat(step, direction, models.relations(), chosen),
		);
		if (moved.clashes.length > 0) {
			return {
				rows: [],
				clashes: moved.clashes.map(clash => models.clash(clash)),
			};
		}
		return this.shown(models, moved, rows => ({ rows, clashes: [] }));
	}

	private async shown<T>(
		models: HistoryModels,
		{ rows, position }: WireMoved,
		answer: (rows: MovedRow[]) => T,
	): Promise<T> {
		const { moved, failures } = await models.show(
			rows,
			() => this.$stand(position),
			true,
		);
		const result = answer(moved);
		if (failures.length > 0) throw new AfterCommitError(result, failures);
		return result;
	}

	private async differences(
		name: string,
		ask: (bridge: Bridge) => Promise<WireDifference[]>,
	): Promise<RowDifference[]> {
		const models = this.connected();
		const differences = await this.database.$ask(name, ask);
		return differences.map(difference => models.difference(difference));
	}

	private connected(): HistoryModels {
		if (this.models) return this.models;
		throw new OrmError(
			'[orm] A history shows its changes through the models, and none are connected to this ' +
				'database. Call Model.connect(database) first.',
		);
	}
}

import {
	DELETE_VERBS,
	INSERT_VERBS,
	UPDATE_VERBS,
	type EventMoment,
	type EventRegistry,
	type EventVerb,
} from '../events/events';
import type { ModelClass } from '../model/types';
import type { WriteKind } from '../query/live';

type Handlers = ReturnType<EventRegistry['handlersFor']>;

/** The handlers of one write, as they were when it was called: one registered or removed since counts from the next write. */
export class WriteHandlers {
	/** The events each kind of write fires, `:before` in this order and `:after` in reverse. */
	private static readonly VERBS: Readonly<
		Record<WriteKind, readonly EventVerb[]>
	> = {
		created: INSERT_VERBS,
		updated: UPDATE_VERBS,
		deleted: DELETE_VERBS,
	};

	/** For a write no event tells of. */
	static readonly none = new WriteHandlers([], new Map());

	private constructor(
		readonly verbs: readonly EventVerb[],
		private readonly taken: ReadonlyMap<string, Handlers>,
	) {}

	static of(modelClass: ModelClass<any>, kind: WriteKind): WriteHandlers {
		const verbs = WriteHandlers.VERBS[kind];
		const taken = new Map<string, Handlers>();
		for (const verb of verbs) {
			for (const moment of ['before', 'after', 'committed'] as const) {
				taken.set(
					`${verb}:${moment}`,
					modelClass.$events.handlersFor(`${verb}:${moment}`),
				);
			}
		}
		return new WriteHandlers(verbs, taken);
	}

	of(verb: EventVerb, moment: EventMoment): Handlers {
		return this.taken.get(`${verb}:${moment}`)!;
	}

	has(...moments: readonly EventMoment[]): boolean {
		return this.verbs.some(verb =>
			moments.some(moment => this.of(verb, moment).length > 0),
		);
	}
}

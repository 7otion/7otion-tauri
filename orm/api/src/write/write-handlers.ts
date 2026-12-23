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

	readonly verbs: readonly EventVerb[];
	private readonly taken = new Map<string, Handlers>();

	constructor(modelClass: ModelClass<any>, kind: WriteKind) {
		this.verbs = WriteHandlers.VERBS[kind];
		for (const verb of this.verbs) {
			for (const moment of ['before', 'after', 'committed'] as const) {
				this.taken.set(
					`${verb}:${moment}`,
					modelClass.$events.handlersFor(`${verb}:${moment}`),
				);
			}
		}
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

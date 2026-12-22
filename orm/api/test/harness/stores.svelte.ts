import { ConnectionStore } from '../../src/store/connection-store';
import { Store } from '../../src/store/store.svelte';
import { TabStore } from '../../src/store/tab-store';
import { User } from './models';

export class Library extends ConnectionStore {
	count = $state(0);
	readonly view = this.stored('view', 'grid');

	/** What an action still running after the database closed would do. */
	later(): void {
		this.stored('later', 0);
	}
}

export class Settings extends Store {
	readonly theme = this.stored('theme', 'dark');
}

/** Reads another store, derives from it, and counts in an effect of its own how often the count was shown. */
export class Counter extends ConnectionStore {
	readonly library = Library.get();
	readonly doubled = $derived(this.library.count * 2);
	readonly shown: number[] = [];

	constructor() {
		super();
		$effect(() => {
			this.shown.push(this.library.count);
		});
	}
}

/** Keeps Pong lazily, as Pong keeps it: kept with `get()`, each would make the other forever. */
export class Ping extends ConnectionStore {
	readonly pong = Pong.lazy();
	hits = $state(0);
}

export class Pong extends ConnectionStore {
	readonly ping = Ping.lazy();
	readonly pingHits = $derived(this.ping().hits);
}

/** Keeps a store whose constructor throws, lazily. */
export class KeepsThrows extends ConnectionStore {
	readonly throws = Throws.lazy();
}

/** A store for the whole app that keeps a database store lazily. */
export class Shell extends Store {
	readonly library = Library.lazy();
}

export class Breaks extends ConnectionStore {
	constructor() {
		super();
		$effect(() => () => {
			throw new Error('cleanup bug');
		});
	}
}

export class Throws extends ConnectionStore {
	constructor() {
		super();
		throw new Error('constructor bug');
	}
}

export class Users extends ConnectionStore {
	onlyActive = $state(false);
	readonly all = this.query(() =>
		this.onlyActive
			? User.query().where('active', true).orderBy('name')
			: User.query().orderBy('name'),
	);
	readonly names = $derived(this.all.rows.map(user => user.name).join());
	readonly total = this.counted(() =>
		this.onlyActive ? User.query().where('active', true) : User.query(),
	);
}

export class Ages extends ConnectionStore {
	onlyActive = $state(false);
	readonly #users = () =>
		this.onlyActive ? User.query().where('active', true) : User.query();
	readonly total = this.summed(this.#users, 'age');
	readonly mean = this.averaged(this.#users, 'age');
	readonly youngest = this.minimum(this.#users, 'age');
	readonly firstJoined = this.minimum(this.#users, 'created_at');
	readonly oldest = this.maximum(this.#users, 'age');
}

export class Search extends TabStore {
	term = $state('');
	readonly view = this.stored('view', 'grid');

	/** What an action still running after the tab closed would do. */
	later(): void {
		this.stored('later', 0);
	}
}

/** Reads its tab's search and its database's library, and counts in an effect of its own how often the term was shown. */
export class Results extends TabStore {
	readonly search = Search.get();
	readonly library = Library.get();
	readonly shown: string[] = [];

	constructor() {
		super();
		$effect(() => {
			this.shown.push(this.search.term);
		});
	}
}

/** Keeps its tab's search lazily. */
export class Pane extends TabStore {
	readonly search = Search.lazy();
}

export class TabBreaks extends TabStore {
	constructor() {
		super();
		$effect(() => () => {
			throw new Error('tab cleanup bug');
		});
	}
}

/** Counts the users of one name, as an async value that follows the name. */
export class Named extends ConnectionStore {
	name = $state('Ann');
	readonly count = this.loaded(async () => {
		const name = this.name;
		return User.query().where('name', name).count();
	}, 0);
}

/** Counts the users, run again after every write to users. */
export class Census extends ConnectionStore {
	runs = 0;
	readonly users = this.loaded(
		async () => {
			this.runs++;
			return User.query().count();
		},
		0,
		{ reads: () => [User] },
	);
}

/** Counts the users for one tab, run again after every write to users. */
export class TabCensus extends TabStore {
	runs = 0;
	readonly users = this.loaded(
		async () => {
			this.runs++;
			return User.query().count();
		},
		0,
		{ reads: () => [User] },
	);
}

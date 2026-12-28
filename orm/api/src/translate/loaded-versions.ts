import type { Transaction } from '../database/transaction';
import { OrmError } from '../errors';
import type { Model } from '../model/model';
import type { ModelClass } from '../model/types';
import { VersionLoader } from './version-loader';

/** The versions of a row that were loaded for it, by language. They live as long as the row is held. */
export class LoadedVersions {
	/** Null while there are none, as for most rows. */
	private held: Map<string, Model> | null = null;

	constructor(private readonly row: Model) {}

	get languages(): string[] {
		return [...(this.held?.keys() ?? [])];
	}

	get(language: string): Model | undefined {
		return this.held?.get(language);
	}

	/** The version in `language`. What reads it runs again once one is loaded. */
	read(language: string): Model {
		this.row.$signals.readVersions();
		const version = this.get(language);
		if (version) return version;

		const { name, $language, database } = this.modelClass();
		if ($language) {
			throw new OrmError(
				`[orm] ${name} shows a row in one language, and holds none of its others. Ask the ` +
					'row it is a version of.',
			);
		}
		database.languages.$assertKnown([language]);
		throw new OrmError(
			`[orm] This ${name} was not loaded in '${language}'. Load it with ` +
				`withLanguages('${language}') on the query, or await ` +
				`loadLanguages('${language}') on the row.`,
		);
	}

	/** A transaction's own version is held by a shared row only until that is over. */
	hold(language: string, version: Model, tx?: Transaction): void {
		const before = this.get(language);
		if (before === version) return;
		this.put(language, version);

		const { $signals, $scope } = this.row;
		if (!tx?.ownsReads || $scope) {
			$signals.versionsLoaded();
			return;
		}
		tx.notify(() => $signals.versionsLoaded());
		tx.onRollback(() => {
			if (this.get(language) !== version) return;
			this.put(language, before);
			$signals.versionsLoaded();
		});
		tx.onCommit(`${this.modelClass().name}.in('${language}')`, async () => {
			if (this.get(language) !== version) return;
			this.put(language, before);
			await new VersionLoader([language]).load(
				[this.row],
				this.modelClass(),
			);
		});
	}

	/** Those `other`, of a second instance of the row, has and this one has not. */
	takeFrom(other: LoadedVersions): void {
		for (const [language, version] of other.held ?? [])
			if (!this.get(language)) this.put(language, version);
	}

	private put(language: string, version: Model | undefined): void {
		this.held ??= new Map();
		if (version) this.held.set(language, version);
		else this.held.delete(language);
	}

	private modelClass(): ModelClass {
		return this.row.constructor as unknown as ModelClass;
	}
}

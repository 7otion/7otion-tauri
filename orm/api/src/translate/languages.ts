import type { Database } from '../database/database';
import type { Transaction } from '../database/transaction';
import {
	AfterCommitError,
	DatabaseError,
	OrmError,
	type AfterCommitFailure,
} from '../errors';
import type { WireWritten } from '../history/wire';
import type { Model } from '../model/model';
import { LiveRegistry } from '../query/live';
import { Signal } from '../reactivity/signal.svelte';
import { DeleteBuilder } from '../sql/delete';
import { InsertBuilder } from '../sql/insert';
import { SelectBuilder } from '../sql/select';
import type { LanguagesLayout, TranslationLayout } from './layout';
import { ProgressCount, type TranslationProgress } from './progress-count';

/** @internal The models connected to the database, as a change of its languages needs them. */
export interface LanguageModels {
	/** The database is translated to `codes` now, or no longer. Runs in a turn of the live registry. What failed. */
	languagesChanged(codes: readonly string[]): Promise<AfterCommitFailure[]>;
	/** The rows of translated tables, and their versions, that have unsaved edits. */
	unsavedTexts(): Model[];
}

/**
 * The languages of a database file: the main one, which its rows' own texts are in, and those
 * they are translated to. What is shown is what is committed.
 */
export class Languages {
	private readonly signal = new Signal();
	private layout: TranslationLayout | null = null;
	private codes: readonly string[] = [];
	private mainCode: string | null = null;
	private models: LanguageModels | null = null;

	/** @internal */
	constructor(private readonly database: Database) {}

	/** The main language; null until the database is open, and for a file that has none. */
	get main(): string | null {
		this.signal.read();
		return this.mainCode;
	}

	/** The main language, then the others in the order they were added; empty until the database is open. */
	get all(): readonly string[] {
		this.signal.read();
		return this.codes;
	}

	/** Gives the file a language. */
	async add(code: string, tx?: Transaction): Promise<void> {
		const layout = await this.writable();
		if (code === '') {
			throw new OrmError(
				"[orm] A language cannot have an empty code. Give it one, such as 'fr'.",
			);
		}
		try {
			await this.database.run(
				InsertBuilder.into(layout.table).values({
					[layout.code]: code,
				}),
				tx,
			);
		} catch (error) {
			if (!(error instanceof DatabaseError) || error.code !== 'unique')
				throw error;
			throw new OrmError(
				`[orm] This database has the language '${code}' already. Add one that is not in ` +
					'languages.all.',
				{ cause: error },
			);
		}
		await this.written(layout, tx);
	}

	/** Deletes the language with all its texts. */
	async remove(code: string, tx?: Transaction): Promise<void> {
		const layout = await this.writable();
		if (code === this.mainCode) {
			throw new OrmError(
				`[orm] '${code}' is the main language, which the rows' own texts are in, so it ` +
					'cannot be removed. Remove one of the others in languages.all.',
			);
		}
		const { affected } = await this.database.run(
			DeleteBuilder.from(layout.table)
				.where(layout.code, code)
				.where(layout.isMain, false),
			tx,
		);
		if (affected === 0) {
			throw new OrmError(
				`[orm] This database has no language '${code}' to remove. Remove one that is in ` +
					'languages.all.',
			);
		}
		await this.written(layout, tx);
	}

	/**
	 * Makes `code` the main language: its texts become the rows' own, and those they had a
	 * translation of them. One step of the history. Refused while a text has no translation in it,
	 * or a translated row has an unsaved edit. Not to be called inside a transaction, which it would
	 * wait for.
	 */
	async changeMain(code: string): Promise<void> {
		await this.writable();
		await this.$assertTranslated(code);
		this.assertSaved();
		const { rows, position } = await this.database.$ask(
			`CHANGE MAIN LANGUAGE TO ${code}`,
			bridge => bridge.changeMainLanguage(code),
		);
		const failures = await this.database.history.$show(rows, position);
		if (failures.length > 0)
			throw new AfterCommitError(undefined, failures);
	}

	/** How far the file is translated to `code`, at this moment: over every translated column of every table. */
	async progress(
		code: string,
		tx?: Transaction,
	): Promise<TranslationProgress> {
		await this.$assertTranslated(code, tx);
		const { rows } = await this.database.run(
			new ProgressCount(this.$requireLayout(), code),
			tx,
		);
		return rows[0] as unknown as TranslationProgress;
	}

	/** @internal What the crate says as the file opens; null for one that translates nothing. */
	$open(layout: TranslationLayout | null): void {
		this.layout = layout;
		const languages = layout?.languages;
		this.show(languages?.main ?? null, languages?.all ?? []);
	}

	/** @internal */
	$connect(models: LanguageModels): void {
		this.models = models;
	}

	/** @internal Null until the file is open, and for one that translates nothing. */
	get $layout(): TranslationLayout | null {
		return this.layout;
	}

	/** @internal The names of an open file that translates. */
	$requireLayout(): TranslationLayout {
		if (this.layout) return this.layout;
		throw new OrmError(
			'[orm] This database translates nothing, so it has no languages. Mark a text column with ' +
				'translated() in a migration.',
		);
	}

	/** @internal Opens the file, and refuses a code that is no language of it, as `tx` leaves them when given. */
	async $assertAll(
		codes: readonly string[],
		tx?: Transaction,
	): Promise<void> {
		await this.database.$ready();
		const { languages } = this.$requireLayout();
		const isSettled = codes.every(code => this.codes.includes(code));
		const stored = tx && !isSettled && (await this.stored(languages, tx));
		this.$assertKnown(codes, stored ? stored.codes : this.codes);
	}

	/** @internal Opens the file, and refuses a code nothing is translated to: one that is no language of it, and the main one. */
	async $assertTranslated(code: string, tx?: Transaction): Promise<void> {
		await this.$assertAll([code], tx);
		if (code !== this.mainCode) return;
		throw new OrmError(
			`[orm] '${code}' is the main language, which the rows' own texts are in, so there are no ` +
				'translations in it. Name one of the others in languages.all.',
		);
	}

	/** @internal Refuses a code that is not among `all`. */
	$assertKnown(
		codes: readonly string[],
		all: readonly string[] = this.all,
	): void {
		const unknown = codes.find(code => !all.includes(code));
		if (unknown === undefined) return;
		throw new OrmError(
			`[orm] This database has no language '${unknown}'. Name one that is in languages.all, or ` +
				`give it this one first: languages.add('${unknown}').`,
		);
	}

	/** @internal Reads the languages again where one is among `rows`, written by someone else. What failed. */
	async $follow(rows: readonly WireWritten[]): Promise<AfterCommitFailure[]> {
		const languages = this.layout?.languages;
		if (!languages || !rows.some(({ table }) => table === languages.table))
			return [];
		return this.read(languages);
	}

	/** Shows what a write of the languages made, once it is committed. */
	private async written(
		layout: LanguagesLayout,
		tx?: Transaction,
	): Promise<void> {
		if (tx) {
			tx.onCommit('languages', () => this.read(layout));
			return;
		}
		const failures = await LiveRegistry.of(this.database).commit(() =>
			this.read(layout),
		);
		if (failures.length > 0)
			throw new AfterCommitError(undefined, failures);
	}

	/** In a turn of the live registry, so of two reads the later is shown last. */
	private async read(layout: LanguagesLayout): Promise<AfterCommitFailure[]> {
		const before = this.translated;
		try {
			const { main, codes } = await this.stored(layout);
			this.show(main, codes);
		} catch (error) {
			return [{ source: 'languages', error }];
		}
		const now = this.translated;
		const changed = [
			...before.filter(code => !now.includes(code)),
			...now.filter(code => !before.includes(code)),
		];
		if (changed.length === 0 || !this.models) return [];
		return this.models.languagesChanged(changed);
	}

	/** Every language but the main one. */
	private get translated(): string[] {
		return this.codes.filter(code => code !== this.mainCode);
	}

	/** An edit of a text would come to mean another language. */
	private assertSaved(): void {
		const unsaved = this.models?.unsavedTexts() ?? [];
		if (unsaved.length === 0) return;
		const names = new Set(unsaved.map(row => row.constructor.name));
		throw new OrmError(
			'[orm] The main language cannot change while translated rows have unsaved edits, as ' +
				`${unsaved.length} of ${[...names].join(', ')} have. Save or discard them first: ` +
				'Model.unsaved() lists them.',
		);
	}

	private async stored(
		{ table, id, code, isMain }: LanguagesLayout,
		tx?: Transaction,
	): Promise<{ main: string | null; codes: string[] }> {
		const { rows } = await this.database.run(
			SelectBuilder.from(table)
				.select(code, isMain)
				.orderBy(isMain, 'desc')
				.orderBy(id),
			tx,
		);
		const main = rows.find(row => row[isMain] === 1);
		return {
			main: main ? String(main[code]) : null,
			codes: rows.map(row => String(row[code])),
		};
	}

	private show(main: string | null, codes: readonly string[]): void {
		const isSame =
			main === this.mainCode &&
			codes.length === this.codes.length &&
			codes.every((code, at) => code === this.codes[at]);
		if (isSame) return;
		this.mainCode = main;
		this.codes = codes;
		this.signal.bump();
	}

	/** Where the languages are, of an open file that others can be added to. */
	private async writable(): Promise<LanguagesLayout> {
		await this.database.$ready();
		const { languages } = this.$requireLayout();
		if (this.mainCode === null) {
			throw new OrmError(
				'[orm] This database has no main language, the one its rows are written in, so it takes ' +
					"no other. Name it as the file is opened: new Database({ path, mainLanguage: 'en' }).",
			);
		}
		return languages;
	}
}

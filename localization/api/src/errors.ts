export type LanguageErrorReason = 'missing' | 'builtIn';

const MESSAGES: Record<LanguageErrorReason, (id: string) => string> = {
	missing: id =>
		`[localization] The language file for "${id}" is missing. English is used instead.`,
	builtIn: id =>
		`[localization] "${id}" is a built-in language. Give the file another language.id.`,
};

export class LanguageError extends Error {
	constructor(
		readonly reason: LanguageErrorReason,
		readonly id: string,
	) {
		super(MESSAGES[reason](id));
		this.name = 'LanguageError';
	}
}

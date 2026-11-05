import {
	LanguageStore,
	type PackLoader,
} from '../../src/language-store.svelte';
import { readLanguagePack } from '../../src/messages';

export const ENGLISH = readLanguagePack({
	language: { id: 'en', name: 'English', locale: 'en' },
	menu: { quit: 'Quit' },
	saves: { one: '{count} save', other: '{count} saves' },
});

export const RUSSIAN_FILE = {
	language: { id: 'ru', name: 'Русский', locale: 'ru' },
	saves: {
		one: '{count} сохранение',
		few: '{count} сохранения',
		many: '{count} сохранений',
		other: '{count} сохранения',
	},
};

export class TestLanguage extends LanguageStore<'menu.quit' | 'saves'> {
	protected readonly english = ENGLISH;
	protected override readonly builtIn: Readonly<Record<string, PackLoader>> =
		{
			'/languages/ru.toml': () => Promise.resolve(RUSSIAN_FILE),
		};

	#choice = $state('en');
	readonly errors: unknown[] = [];

	get choice(): string {
		return this.#choice;
	}

	choose(id: string): void {
		this.#choice = id;
	}

	protected override onLoadError(error: unknown): void {
		this.errors.push(error);
	}
}

export class FreshLanguage extends TestLanguage {}

export class MislabelledLanguage extends TestLanguage {
	protected override readonly builtIn: Readonly<Record<string, PackLoader>> =
		{
			'/languages/fr.toml': () =>
				Promise.resolve({
					language: { id: 'french', name: 'Français', locale: 'fr' },
				}),
		};
}

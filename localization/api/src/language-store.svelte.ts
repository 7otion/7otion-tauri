import { Store } from '@7otion-tauri/orm';
import { invoke } from '@tauri-apps/api/core';
import { untrack } from 'svelte';

import { LanguageError } from './errors';
import {
	coverage,
	layered,
	readLanguagePack,
	Translator,
	type LanguageInfo,
	type LanguagePack,
	type Layer,
	type MessagePart,
	type MessageValues,
} from './messages';

export const SYSTEM_LANGUAGE = 'system';

export type LanguageOption = {
	pack: LanguagePack;
	coverage: number;
	isBuiltIn: boolean;
};

export type PackLoader = () => Promise<unknown>;

const COMMAND = 'plugin:7otion-localization|';

export abstract class LanguageStore<Key extends string = string> extends Store {
	protected abstract get english(): LanguagePack;

	protected readonly builtIn: Readonly<Record<string, PackLoader>> = {};

	abstract readonly choice: string;

	abstract choose(id: string): Promise<void> | void;

	layers = $state.raw<readonly Layer[]>([]);

	#pack = $state.raw<LanguagePack | null>(null);
	#loadingId: string | null = null;

	readonly #translator = $derived.by(() => {
		const base = this.english.language.id;
		const fallback = layered(this.english, this.layers, base);
		const pack = this.#pack;
		const own =
			pack === null || pack.language.id === this.english.language.id
				? fallback
				: layered(pack, this.layers, base);
		return new Translator(own, fallback);
	});

	readonly current: LanguageInfo = $derived.by(
		() => (this.#pack ?? this.english).language,
	);

	constructor() {
		super();
		$effect(() => {
			const id = this.choice;
			untrack(() => void this.load(id));
		});
		$effect(() => {
			document.documentElement.lang = this.current.locale;
		});
	}

	readonly t = (key: Key, values?: MessageValues): string =>
		this.#translator.translate(key, values);

	parts(key: Key, values?: MessageValues): MessagePart[] {
		return this.#translator.parts(key, values);
	}

	async options(): Promise<LanguageOption[]> {
		return (await this.packs()).map(option => ({
			...option,
			coverage: coverage(option.pack, this.english),
		}));
	}

	async install(path: string): Promise<LanguagePack> {
		const pack = readLanguagePack(
			await invoke(`${COMMAND}read_pack`, { path }),
		);
		if (this.isBuiltIn(pack.language.id))
			throw new LanguageError('builtIn', pack.language.id);
		await invoke(`${COMMAND}install_pack`, { path });
		const choice = untrack(() => this.choice);
		if (choice === pack.language.id || choice === SYSTEM_LANGUAGE)
			await this.load(choice);
		return pack;
	}

	async exportTemplate(destination: string): Promise<void> {
		await invoke(`${COMMAND}export_template`, { destination });
	}

	protected onLoadError(error: unknown): void {
		console.error(error);
	}

	private async load(id: string): Promise<void> {
		this.#loadingId = id;
		try {
			const pack = await this.find(id);
			if (this.#loadingId === id) this.show(pack);
		} catch (error) {
			if (this.#loadingId !== id) return;
			this.show(this.english);
			this.onLoadError(error);
		}
	}

	private show(pack: LanguagePack): void {
		if (pack !== untrack(() => this.#pack ?? this.english))
			this.#pack = pack;
	}

	private async find(id: string): Promise<LanguagePack> {
		if (id === SYSTEM_LANGUAGE) return this.systemPack();
		if (id === this.english.language.id) return this.english;
		const path = this.builtInPath(id);
		if (path !== undefined) return this.readBuiltIn(path);
		const pack = (await this.installed()).find(
			installed => installed.language.id === id,
		);
		if (!pack) throw new LanguageError('missing', id);
		return pack;
	}

	private async systemPack(): Promise<LanguagePack> {
		const preferred = navigator.languages;
		const english = baseOf(this.english.language.locale);
		if (!preferred.length || baseOf(preferred[0]!) === english)
			return this.english;
		const packs = (await this.packs()).map(({ pack }) => pack);
		for (const tag of preferred) {
			const match =
				packs.find(
					pack =>
						pack.language.locale.toLowerCase() ===
						tag.toLowerCase(),
				) ??
				packs.find(
					pack => baseOf(pack.language.locale) === baseOf(tag),
				);
			if (match) return match;
		}
		return this.english;
	}

	private async packs(): Promise<Omit<LanguageOption, 'coverage'>[]> {
		const builtIn = await Promise.all(
			Object.keys(this.builtIn).map(path => this.readBuiltIn(path)),
		);
		const installed = (await this.installed()).filter(
			pack => !this.isBuiltIn(pack.language.id),
		);
		return [
			...[this.english, ...builtIn].map(pack => ({
				pack,
				isBuiltIn: true,
			})),
			...installed.map(pack => ({ pack, isBuiltIn: false })),
		];
	}

	private async readBuiltIn(path: string): Promise<LanguagePack> {
		const pack = readLanguagePack(await this.builtIn[path]!());
		if (pack.language.id !== fileId(path))
			throw new Error(
				`[localization] ${path} declares language.id "${pack.language.id}"; a bundled file is named by its id, so it must be "${fileId(path)}".`,
			);
		return pack;
	}

	private async installed(): Promise<LanguagePack[]> {
		const files = await invoke<unknown[]>(`${COMMAND}list_packs`);
		return files.flatMap(file => {
			try {
				return [readLanguagePack(file)];
			} catch (error) {
				console.warn('[localization] skipped a language file:', error);
				return [];
			}
		});
	}

	private isBuiltIn(id: string): boolean {
		return (
			id === this.english.language.id ||
			this.builtInPath(id) !== undefined
		);
	}

	private builtInPath(id: string): string | undefined {
		return Object.keys(this.builtIn).find(path => fileId(path) === id);
	}
}

function baseOf(locale: string): string {
	return locale.split('-')[0]!.toLowerCase();
}

function fileId(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1).replace(/\.toml$/, '');
}

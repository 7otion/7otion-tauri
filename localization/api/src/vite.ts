import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'smol-toml';
import { normalizePath, type Plugin } from 'vite';

import { readLanguagePack } from './messages.ts';

export interface LocalizationOptions {
	english: string;
	keys?: string;
	quotes?: 'single' | 'double';
}

export function localization(options: LocalizationOptions): Plugin {
	let root = process.cwd();
	return {
		name: '7otion-localization',
		api: { options },
		configResolved(config) {
			root = config.root;
		},
		buildStart() {
			if (options.keys) writeMessageKeys(options, root);
		},
		transform(code, id) {
			if (!id.endsWith('.toml')) return null;
			const json = JSON.stringify(parse(code));
			return {
				code: `export default JSON.parse(${JSON.stringify(json)});`,
				map: null,
			};
		},
		hotUpdate({ file }) {
			if (
				options.keys &&
				normalizePath(file) ===
					normalizePath(resolve(root, options.english))
			)
				writeMessageKeys(options, root);
		},
	};
}

export function writeMessageKeys(
	options: LocalizationOptions,
	root = process.cwd(),
): void {
	if (!options.keys) return;
	const englishFile = resolve(root, options.english);
	const keyFile = resolve(root, options.keys);
	const english = readLanguagePack(parse(readFileSync(englishFile, 'utf8')));
	const keys = Object.keys(english.messages).sort();
	const union = keys.length
		? keys
				.map(key => `\n\t| ${quoted(key, options.quotes ?? 'single')}`)
				.join('')
		: ' never';
	const source = `export type MessageKey =${union};\n`;
	const current = existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : '';
	if (current !== source) writeFileSync(keyFile, source);
}

function quoted(key: string, quotes: 'single' | 'double'): string {
	const preferred = quotes === 'single' ? "'" : '"';
	const other = quotes === 'single' ? '"' : "'";
	const count = (quote: string) => key.split(quote).length - 1;
	const quote = count(preferred) > count(other) ? other : preferred;
	const body = key.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`);
	return `${quote}${body}${quote}`;
}

import { resolve } from 'node:path';
import { loadConfigFromFile, type Plugin, type PluginOption } from 'vite';

import { type LocalizationOptions, writeMessageKeys } from './vite.ts';

const PLUGIN = '7otion-localization';

export async function writeKeysFromViteConfig(
	root = process.cwd(),
): Promise<void> {
	const loaded = await loadConfigFromFile(
		{ command: 'build', mode: 'production' },
		undefined,
		root,
	);
	if (!loaded) throw new Error(`[localization] No vite config in ${root}.`);
	const plugins = await flatten(loaded.config.plugins ?? []);
	const plugin = plugins.find(plugin => plugin.name === PLUGIN);
	if (!plugin)
		throw new Error(
			`[localization] ${loaded.path} does not use the localization plugin.`,
		);
	const { options } = plugin.api as { options: LocalizationOptions };
	writeMessageKeys(options, resolve(root, loaded.config.root ?? '.'));
}

async function flatten(options: readonly PluginOption[]): Promise<Plugin[]> {
	const plugins: Plugin[] = [];
	for (const option of await Promise.all(options)) {
		if (!option) continue;
		if (Array.isArray(option)) plugins.push(...(await flatten(option)));
		else plugins.push(option as Plugin);
	}
	return plugins;
}

if (import.meta.main) await writeKeysFromViteConfig();

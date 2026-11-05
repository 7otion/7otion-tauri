import { fileURLToPath } from 'node:url';
import { normalizePath, searchForWorkspaceRoot, type Plugin } from 'vite';

export interface IpcOptions {
	port?: number;
}

const SHIM = normalizePath(
	fileURLToPath(new URL('./shim.ts', import.meta.url)),
);
const SHIM_DIR = normalizePath(fileURLToPath(new URL('.', import.meta.url)));

export function ipc(options: IpcOptions = {}): Plugin {
	let port = options.port ?? 0;
	return {
		name: '7otion-ipc',
		apply: 'serve',
		config(user) {
			const allow = [SHIM_DIR];
			if (!user.server?.fs?.allow)
				allow.unshift(
					searchForWorkspaceRoot(user.root ?? process.cwd()),
				);
			return { server: { fs: { allow } } };
		},
		configResolved(config) {
			port ||= (config.server.port ?? 5173) + 2;
		},
		transformIndexHtml() {
			return [
				{
					tag: 'script',
					attrs: { type: 'module' },
					children: `import { install } from '/@fs/${SHIM}';\ninstall('ws://127.0.0.1:${port}');`,
					injectTo: 'head-prepend',
				},
			];
		},
	};
}

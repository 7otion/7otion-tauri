type Pending = {
	resolve(value: unknown): void;
	reject(error: unknown): void;
};

type Answer = {
	id?: number | null;
	ok?: unknown;
	raw?: string;
	err?: unknown;
	hello?: Hello;
};

type Hello = {
	label: string;
	path: { sep: string; delimiter: string };
};

type InvokeOptions = {
	headers?: Headers | Record<string, string>;
};

const EVENT_LISTEN = 'plugin:event|listen';
const EVENT_UNLISTEN = 'plugin:event|unlisten';

export function install(url: string): void {
	if ('__TAURI_INTERNALS__' in window) return;
	const bridge = new Bridge(url);
	Object.defineProperty(window, '__TAURI_INTERNALS__', {
		value: bridge.internals(),
		configurable: true,
	});
}

class Bridge {
	private readonly url: string;
	private socket!: WebSocket;
	private readonly pending = new Map<number, Pending>();
	private readonly callbacks = new Map<number, (payload: unknown) => void>();
	private readonly queued: string[] = [];
	private isOpen = false;
	private hasWarnedAboutEvents = false;
	private nextId = 1;
	private nextCallbackId = 1;

	readonly metadata = {
		currentWindow: { label: 'main' },
		currentWebview: { label: 'main' },
	};
	readonly plugins: Record<string, unknown> = {
		path: { sep: '/', delimiter: ':' },
	};

	constructor(url: string) {
		this.url = url;
		this.connect();
	}

	internals() {
		return {
			invoke: (
				cmd: string,
				args?: Record<string, unknown>,
				options?: InvokeOptions,
			) => this.invoke(cmd, args, options),
			transformCallback: (
				callback?: (payload: unknown) => void,
				once = false,
			) => this.transformCallback(callback, once),
			runCallback: (id: number, payload: unknown) =>
				this.callbacks.get(id)?.(payload),
			unregisterCallback: (id: number) => this.callbacks.delete(id),
			convertFileSrc: (path: string) => this.convertFileSrc(path),
			metadata: this.metadata,
			plugins: this.plugins,
		};
	}

	invoke(
		cmd: string,
		args: Record<string, unknown> = {},
		options?: InvokeOptions,
	): Promise<unknown> {
		if (cmd === EVENT_LISTEN) {
			this.warnAboutEvents();
			return Promise.resolve(0);
		}
		if (cmd === EVENT_UNLISTEN) return Promise.resolve(null);

		const id = this.nextId++;
		const headers =
			options?.headers instanceof Headers
				? Object.fromEntries(options.headers)
				: (options?.headers ?? {});
		const message = JSON.stringify({ id, cmd, args, headers });
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			if (this.isOpen) this.socket.send(message);
			else this.queued.push(message);
		});
	}

	transformCallback(
		callback?: (payload: unknown) => void,
		once = false,
	): number {
		const id = this.nextCallbackId++;
		this.callbacks.set(id, payload => {
			if (once) this.callbacks.delete(id);
			callback?.(payload);
		});
		return id;
	}

	convertFileSrc(path: string): string {
		const http = this.url.replace(/^ws/, 'http');
		return `${http}/asset?path=${encodeURIComponent(path)}`;
	}

	private connect(): void {
		this.socket = new WebSocket(`${this.url}/ipc`);
		this.socket.onopen = () => {
			this.isOpen = true;
			for (const message of this.queued.splice(0))
				this.socket.send(message);
		};
		this.socket.onmessage = event =>
			this.receive(JSON.parse(event.data as string) as Answer);
		this.socket.onclose = () => {
			this.isOpen = false;
			const closed = new Error(
				'[7otion-ipc] the connection to the app closed.',
			);
			for (const call of this.pending.values()) call.reject(closed);
			this.pending.clear();
			setTimeout(() => this.connect(), 1000);
		};
	}

	private receive(answer: Answer): void {
		if (answer.hello) {
			this.metadata.currentWindow.label = answer.hello.label;
			this.metadata.currentWebview.label = answer.hello.label;
			this.plugins.path = answer.hello.path;
			return;
		}
		if (answer.id === null || answer.id === undefined) {
			console.error(answer.err);
			return;
		}
		const call = this.pending.get(answer.id);
		this.pending.delete(answer.id);
		if (!call) return;
		if ('err' in answer) call.reject(answer.err);
		else if ('raw' in answer)
			call.resolve(
				Uint8Array.from(atob(answer.raw!), c => c.charCodeAt(0)),
			);
		else call.resolve(answer.ok);
	}

	private warnAboutEvents(): void {
		if (this.hasWarnedAboutEvents) return;
		this.hasWarnedAboutEvents = true;
		console.warn(
			'[7otion-ipc] events are not carried to the browser; listen() does nothing here.',
		);
	}
}

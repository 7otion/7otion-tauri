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
	event?: EmittedEvent;
};

type Hello = {
	label: string;
	path: { sep: string; delimiter: string };
};

type EmittedEvent = {
	event: string;
	id: number;
	payload: unknown;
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
	Object.defineProperty(window, '__TAURI_EVENT_PLUGIN_INTERNALS__', {
		value: bridge.eventInternals(),
		configurable: true,
	});
}

class Bridge {
	private readonly url: string;
	private socket!: WebSocket;
	private readonly pending = new Map<number, Pending>();
	private readonly callbacks = new Map<number, (payload: unknown) => void>();
	private readonly listeners = new Map<string, Map<number, number>>();
	private readonly queued: string[] = [];
	private isOpen = false;
	private nextId = 1;
	private nextCallbackId = 1;
	private nextListenerId = 1;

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

	eventInternals() {
		return {
			unregisterListener: (event: string, listenerId: number) =>
				this.listeners.get(event)?.delete(listenerId),
		};
	}

	invoke(
		cmd: string,
		args: Record<string, unknown> = {},
		options?: InvokeOptions,
	): Promise<unknown> {
		if (cmd === EVENT_LISTEN)
			return Promise.resolve(
				this.listen(args.event as string, args.handler as number),
			);
		if (cmd === EVENT_UNLISTEN) {
			this.unlisten(args.event as string, args.eventId as number);
			return Promise.resolve(null);
		}

		const id = this.nextId++;
		const headers =
			options?.headers instanceof Headers
				? Object.fromEntries(options.headers)
				: (options?.headers ?? {});
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.send({ id, cmd, args, headers });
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

	private listen(event: string, handler: number): number {
		const listenerId = this.nextListenerId++;
		let handlers = this.listeners.get(event);
		if (!handlers) {
			handlers = new Map();
			this.listeners.set(event, handlers);
		}
		if (!handlers.size) this.send({ subscribe: event });
		handlers.set(listenerId, handler);
		return listenerId;
	}

	private unlisten(event: string, listenerId: number): void {
		const handlers = this.listeners.get(event);
		handlers?.delete(listenerId);
		if (handlers?.size) return;
		this.listeners.delete(event);
		this.send({ unsubscribe: event });
	}

	private send(message: unknown): void {
		const text = JSON.stringify(message);
		if (this.isOpen) this.socket.send(text);
		else this.queued.push(text);
	}

	private connect(): void {
		this.socket = new WebSocket(`${this.url}/ipc`);
		this.socket.onopen = () => {
			this.isOpen = true;
			for (const [event, handlers] of this.listeners)
				if (handlers.size) this.send({ subscribe: event });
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
			this.queued.length = 0;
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
		if (answer.event) {
			const emitted = answer.event;
			for (const handler of this.listeners.get(emitted.event)?.values() ??
				[])
				this.callbacks.get(handler)?.(emitted);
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
}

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

type EventTarget = {
	kind: string;
	label?: string;
};

type EmittedEvent = {
	event: string;
	target: EventTarget;
	id: number;
	payload: unknown;
};

type Listener = {
	event: string;
	target: EventTarget;
	handler: number;
};

const ANY_TARGET: EventTarget = { kind: 'Any' };

function subscriptionKey(event: string, target: EventTarget): string {
	return JSON.stringify([event, target.kind, target.label ?? null]);
}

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
	private readonly listeners = new Map<number, Listener>();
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
			unregisterListener: (_event: string, listenerId: number) =>
				this.unlisten(listenerId),
		};
	}

	invoke(
		cmd: string,
		args: Record<string, unknown> = {},
		options?: InvokeOptions,
	): Promise<unknown> {
		if (cmd === EVENT_LISTEN)
			return Promise.resolve(
				this.listen({
					event: args.event as string,
					target:
						(args.target as EventTarget | undefined) ?? ANY_TARGET,
					handler: args.handler as number,
				}),
			);
		if (cmd === EVENT_UNLISTEN) {
			this.unlisten(args.eventId as number);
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

	private listen(listener: Listener): number {
		const listenerId = this.nextListenerId++;
		if (!this.isSubscribed(listener.event, listener.target))
			this.send({ subscribe: listener.event, target: listener.target });
		this.listeners.set(listenerId, listener);
		return listenerId;
	}

	private unlisten(listenerId: number): void {
		const listener = this.listeners.get(listenerId);
		if (!listener) return;
		this.listeners.delete(listenerId);
		if (!this.isSubscribed(listener.event, listener.target))
			this.send({ unsubscribe: listener.event, target: listener.target });
	}

	private isSubscribed(event: string, target: EventTarget): boolean {
		const key = subscriptionKey(event, target);
		for (const listener of this.listeners.values())
			if (subscriptionKey(listener.event, listener.target) === key)
				return true;
		return false;
	}

	private subscriptions(): Listener[] {
		const unique = new Map<string, Listener>();
		for (const listener of this.listeners.values())
			unique.set(
				subscriptionKey(listener.event, listener.target),
				listener,
			);
		return [...unique.values()];
	}

	private send(message: unknown): void {
		const text = JSON.stringify(message);
		if (this.isOpen) this.socket.send(text);
		else this.queued.push(text);
	}

	private connect(): void {
		this.socket = new WebSocket(`${this.url}/ipc`);
		this.socket.addEventListener('open', () => {
			this.isOpen = true;
			for (const { event, target } of this.subscriptions())
				this.send({ subscribe: event, target });
			for (const message of this.queued.splice(0))
				this.socket.send(message);
		});
		this.socket.addEventListener('message', event =>
			this.receive(JSON.parse(event.data as string) as Answer),
		);
		this.socket.addEventListener('close', () => {
			this.isOpen = false;
			const closed = new Error(
				'[7otion-ipc] the connection to the app closed.',
			);
			for (const call of this.pending.values()) call.reject(closed);
			this.pending.clear();
			this.queued.length = 0;
			setTimeout(() => this.connect(), 1000);
		});
	}

	private receive(answer: Answer): void {
		if (answer.hello) {
			this.metadata.currentWindow.label = answer.hello.label;
			this.metadata.currentWebview.label = answer.hello.label;
			this.plugins.path = answer.hello.path;
			return;
		}
		if (answer.event) {
			const { event, target, id, payload } = answer.event;
			const key = subscriptionKey(event, target);
			// Copied: a handler may listen for more, which this event is not for.
			const listeners = [...this.listeners.values()];
			for (const listener of listeners)
				if (subscriptionKey(listener.event, listener.target) === key)
					this.callbacks.get(listener.handler)?.({
						event,
						id,
						payload,
					});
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

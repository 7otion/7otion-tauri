/** What a command is given, as the socket carries it: JSON, or raw bytes in base64. */
export type Body = { args: unknown } | { raw: string };

export type InvokeOptions = { headers?: HeadersInit };

const BASE64_CHUNK = 0x8000;

/** Bytes given in place of the arguments go raw, as Tauri's own page sends them. */
export function bodyOf(given: unknown): Body {
	const bytes = bytesOf(given);
	return bytes ? { raw: base64(bytes) } : { args: given ?? {} };
}

export function headersOf(
	options: InvokeOptions | undefined,
): Record<string, string> {
	return Object.fromEntries(new Headers(options?.headers));
}

/** `message` as JSON, with what JSON has no form for written as Tauri's own page writes it. */
export function toJson(message: unknown): string {
	return JSON.stringify(message, (_key, value: unknown) => {
		if (value instanceof Map) return Object.fromEntries(value);
		if (value instanceof ArrayBuffer)
			return Array.from(new Uint8Array(value));
		return value instanceof Uint8Array ? Array.from(value) : value;
	});
}

export function fromBase64(raw: string): ArrayBuffer {
	return Uint8Array.from(atob(raw), letter => letter.charCodeAt(0)).buffer;
}

function bytesOf(given: unknown): Uint8Array | null {
	if (given instanceof ArrayBuffer) return new Uint8Array(given);
	if (ArrayBuffer.isView(given))
		return new Uint8Array(given.buffer, given.byteOffset, given.byteLength);
	return Array.isArray(given) ? Uint8Array.from(given as number[]) : null;
}

function base64(bytes: Uint8Array): string {
	let binary = '';
	for (let at = 0; at < bytes.length; at += BASE64_CHUNK)
		binary += String.fromCharCode(...bytes.subarray(at, at + BASE64_CHUNK));
	return btoa(binary);
}

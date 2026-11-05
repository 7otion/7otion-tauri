export const installed: {
	files: unknown[];
	readable: Record<string, unknown>;
	copied: string[];
} = { files: [], readable: {}, copied: [] };

export function resetInstalled(): void {
	installed.files = [];
	installed.readable = {};
	installed.copied = [];
}

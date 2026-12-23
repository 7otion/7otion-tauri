import type { StoredValue } from '../database/statement';
import type { WriteKind } from '../query/live';
import type { OnDelete } from '../relations/on-delete';

/** A value as it crosses to the crate and back. */
export type Wire = null | boolean | number | string | { blob: string };

export type WireRow = Readonly<Record<string, Wire>>;

/** Where a file's history stands. */
export interface Position {
	/** Rises with every one the crate takes, so of two the later is known. */
	order: number;
	current: number;
	undoable: boolean;
	redoable: boolean;
}

export interface WireRowRef {
	table: string;
	key: WireRow;
}

/** A row written by anyone but the ORM of this page. */
export interface WireWritten extends WireRowRef {
	kind: WriteKind;
	/** The columns an update changed; none when it is not known which. */
	columns: string[];
}

/** What the crate tells every open page of a write. */
export interface WireNotice {
	database: string;
	/** The handle of the page that made it, which its own answer tells; null for Rust. */
	by: number | null;
	rows: WireWritten[];
	position: Position | null;
}

export interface WireClash extends WireRowRef {
	id: string;
	reason: 'changed' | 'taken' | 'missing' | 'used';
	column: string | null;
	now: Wire | WireRow;
	step: Wire | WireRow;
	others: WireRowRef[];
}

export interface WireMoved {
	rows: WireWritten[];
	clashes: WireClash[];
	position: Position | null;
}

export interface WireDifference extends WireRowRef {
	kind: WriteKind;
	before: WireRow | null;
	after: WireRow | null;
}

/** A relation as the crate follows it: rows of `child` point at rows of `parent`. */
export interface WirePointer {
	child: string;
	columns: readonly string[];
	parent: string;
	parentColumns: readonly string[];
	/** The columns `nullify` empties. */
	emptied: readonly string[];
	/** The column naming the table pointed at, and its value for `parent`. */
	kind: readonly [column: string, value: string] | null;
	onDelete: OnDelete;
}

/** What the models know of the tables and the file does not say. */
export interface WireRelations {
	pointers: WirePointer[];
	/** By table, the columns stamped on every write. */
	stamps: Record<string, string[]>;
}

export type Destination = 'undo' | 'redo' | { step: number };

export type Direction = 'takeBack' | 'bringBack';

export type Keep = 'now' | 'step';

/** Bytes per `String.fromCharCode` call, under every engine's argument limit. */
const BASE64_CHUNK = 0x8000;

export function encodeBytes(bytes: Uint8Array): Wire {
	let binary = '';
	for (let at = 0; at < bytes.length; at += BASE64_CHUNK) {
		binary += String.fromCharCode(...bytes.subarray(at, at + BASE64_CHUNK));
	}
	return { blob: btoa(binary) };
}

export function decodeWire(value: Wire): StoredValue {
	if (typeof value === 'object' && value !== null) {
		const binary = atob(value.blob);
		const bytes = new Uint8Array(binary.length);
		for (let at = 0; at < binary.length; at++) {
			bytes[at] = binary.charCodeAt(at);
		}
		return bytes;
	}
	return typeof value === 'boolean' ? Number(value) : value;
}

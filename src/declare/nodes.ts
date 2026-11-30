/**
 * Recognition of the nodes a pipe is declared with. Nodes are object literals told apart by key:
 * a function; a pipe; { pipe, from?, undo? }; { run, ...policy, undo? }; { when, run, ...policy } (or the deprecated
 * { when, then }); { strategy, cases, otherwise? }; { map, run, concurrency?, settle?, ...policy };
 * { wait: { data?, validate?, deadline? } }.
 * A stage is a record with one key, or { parallel: { ...branches }, concurrency?, settle? }.
 * Layer: declare.
 */
import type { DeclarationCode } from "../domain/errors";
import type { Codec, Mode } from "../types";

/** @internal Runtime key of the definition carried by every pipe object. */
export const DEF = "~esteira";

/** @internal Runtime definition of a pipe. */
export interface PipeDef {
	readonly kind: "pipe";
	readonly name: string;
	readonly mode: Mode;
	readonly stages: readonly StageDef[];
}
/** @internal One stage of a pipe definition. */
export type StageDef =
	| { readonly kind: "step"; readonly name: string; readonly value: unknown }
	| {
			readonly kind: "parallel";
			readonly branches: readonly (readonly [name: string, value: unknown])[];
			readonly concurrency?: number;
			readonly settle?: true;
	  };

/** @internal What a node value is, by its shape. */
export type NodeShape =
	| "function"
	| "pipe"
	| "mount"
	| "run"
	| "when"
	| "strategy"
	| "map"
	| "wait";

/** @internal A shape written as an object literal, told apart by one key. */
export type LiteralShape = Exclude<NodeShape, "function" | "pipe">;

const RUN_KEYS = [
	"run",
	"retry",
	"timeout",
	"capture",
	"encode",
	"decode",
	"codec",
	"snapshot",
	"undo",
] as const;

/** What recognition knows about a literal shape: the key that tells it apart and the keys it accepts. */
interface LiteralDef {
	readonly key: string;
	readonly accepts: readonly string[];
}

/**
 * @internal The literal shapes, in the order messages list their keys. Exhaustive over LiteralShape, so a new
 * shape fails to compile until its key is given. A when accepts the keys of a run; the deprecated
 * { when, then } only these two.
 */
export const LITERAL_SHAPES: { readonly [S in LiteralShape]: LiteralDef } = {
	run: { key: "run", accepts: RUN_KEYS },
	when: { key: "when", accepts: ["when", ...RUN_KEYS] },
	strategy: { key: "strategy", accepts: ["strategy", "cases", "otherwise"] },
	mount: { key: "pipe", accepts: ["pipe", "from", "undo"] },
	map: {
		key: "map",
		accepts: [
			"map",
			"run",
			"concurrency",
			"settle",
			"retry",
			"timeout",
			"capture",
		],
	},
	wait: { key: "wait", accepts: ["wait"] },
};
const WHEN_THEN_KEYS: readonly string[] = ["when", "then"];

const isLiteralShape = (name: string): name is LiteralShape =>
	Object.hasOwn(LITERAL_SHAPES, name);

/** Each shape key with its shape, in declaration order. */
const SHAPE_BY_KEY: ReadonlyMap<string, LiteralShape> = new Map(
	Object.keys(LITERAL_SHAPES)
		.filter(isLiteralShape)
		.map((shape) => [LITERAL_SHAPES[shape].key, shape]),
);
const SHAPE_KEYS: readonly string[] = [...SHAPE_BY_KEY.keys()];

/** "a, b or c": the keys of a message, joined with the last word given. */
function listKeys(keys: readonly string[], last: "or" | "and"): string {
	return keys.length < 2
		? keys.join("")
		: `${keys.slice(0, -1).join(", ")} ${last} ${keys.at(-1)}`;
}

/** Shapes whose run key is their target, not a shape of its own. */
const TAKES_RUN: readonly string[] = ["when", "map"];

/** The keys that tell a literal node apart; in a when or a map, run is the target, not a shape of its own. */
function shapeKeys(value: Record<string, unknown>): string[] {
	const found = SHAPE_KEYS.filter((key) => Object.hasOwn(value, key));
	return found.some((key) => TAKES_RUN.includes(key))
		? found.filter((key) => key !== "run")
		: found;
}

/** Keys a node of this shape accepts, given the value (a when written with then keeps the old two keys). */
function allowedKeys(
	shape: LiteralShape,
	value: Record<string, unknown>,
): readonly string[] {
	return shape === "when" && Object.hasOwn(value, "then")
		? WHEN_THEN_KEYS
		: LITERAL_SHAPES[shape].accepts;
}

/** @internal A plain object: created by a literal, Object.create(null) or new Object. */
export function isPlainObject(
	value: unknown,
): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** @internal The definition of a pipe object, or undefined. */
export function pipeDefOf(value: unknown): PipeDef | undefined {
	if (!isObjectOrFunction(value) || !(DEF in value)) return undefined;
	const def: unknown = Reflect.get(value, DEF);
	return isPipeDef(def) ? def : undefined;
}

function isObjectOrFunction(value: unknown): value is object {
	return (
		(typeof value === "object" && value !== null) || typeof value === "function"
	);
}

function isPipeDef(value: unknown): value is PipeDef {
	return (
		isPlainObject(value) && value.kind === "pipe" && Array.isArray(value.stages)
	);
}

/** @internal The shape of a node value, or a reason why it is not a node. */
export function shapeOf(
	value: unknown,
): NodeShape | { readonly code: DeclarationCode; readonly message: string } {
	if (typeof value === "function") return "function";
	if (pipeDefOf(value)) return "pipe";
	if (!isPlainObject(value)) {
		return {
			code: "invalid-node",
			message: "a node is a function, a pipe or an object literal node",
		};
	}
	const found = shapeKeys(value);
	const [only] = found;
	const shape = only === undefined ? undefined : SHAPE_BY_KEY.get(only);
	if (found.length !== 1 || shape === undefined) {
		return {
			code: "invalid-node",
			message:
				found.length === 0
					? `an object node needs one of the keys ${listKeys(SHAPE_KEYS, "or")}`
					: `an object node has only one of the keys ${listKeys(SHAPE_KEYS, "and")} (found ${found.join(", ")})`,
		};
	}
	if (
		shape === "when" &&
		Object.hasOwn(value, "then") &&
		Object.hasOwn(value, "run")
	) {
		return {
			code: "invalid-node",
			message:
				"a when node has run or then, not both (then is deprecated: use run)",
		};
	}
	const allowed = allowedKeys(shape, value);
	const unknownKeys = Object.keys(value).filter(
		(key) => !allowed.includes(key),
	);
	if (unknownKeys.length > 0) {
		return {
			code: "invalid-option",
			message: `unknown key ${unknownKeys.map((k) => JSON.stringify(k)).join(", ")} (a ${found[0]} node accepts ${allowed.join(", ")})`,
		};
	}
	return shape;
}

const refs = new WeakMap<object, string>();

/**
 * @internal Part 4 (JSON): marks a node with its registry name. Returns a new frozen node; a function is
 * wrapped as { run: fn }, which keeps its identity.
 */
export function setRef<N extends object>(node: N, ref: string): N {
	const copy: object =
		typeof node === "function"
			? Object.freeze({ run: node })
			: pipeDefOf(node)
				? Object.freeze({ pipe: node })
				: Object.freeze({ ...node });
	refs.set(copy, ref);
	return copy as N;
}

/** @internal The registry name set by setRef, if any. */
export function refOf(node: unknown): string | undefined {
	return typeof node === "object" && node !== null ? refs.get(node) : undefined;
}

/**
 * Pairs the encode and decode of a step output, for { run, codec: codec(encode, decode) }: the type of
 * decode is inferred from encode. Snapshots store what encode returns; resume gives what decode returns.
 * @throws TypeError when encode or decode is not a function.
 * @example
 * { createdAt: { run: () => new Date(), codec: codec((d) => d.toISOString(), (iso) => new Date(iso)) } }
 */
export function codec<Out, Encoded>(
	encode: (value: Out) => Encoded,
	decode: (data: Encoded) => Out,
): Codec<Out, Encoded> {
	if (typeof encode !== "function" || typeof decode !== "function") {
		throw new TypeError("esteira: codec(encode, decode) needs two functions");
	}
	return Object.freeze({ encode, decode });
}

/**
 * JSON Pointer (RFC 6901) over plain JSON: parse, format, read and replace without touching the original.
 * Layer: ui-model
 */

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const escapeToken = (token: string) =>
	token.replaceAll("~", "~0").replaceAll("/", "~1");
const unescapeToken = (token: string) =>
	token.replaceAll("~1", "/").replaceAll("~0", "~");

/** "/stages/0/a" -> ["stages", "0", "a"]; "" -> []; undefined when it is not a pointer. */
export function parsePointer(pointer: string): string[] | undefined {
	if (pointer === "") return [];
	if (!pointer.startsWith("/")) return undefined;
	return pointer.slice(1).split("/").map(unescapeToken);
}

/** The pointer of a child of the block at pointer. */
export const childPointer = (pointer: string, key: string | number): string =>
	`${pointer}/${escapeToken(String(key))}`;

export function formatPointer(tokens: readonly (string | number)[]): string {
	return tokens.map((token) => `/${escapeToken(String(token))}`).join("");
}

/** The child of an object or an array by token; undefined when there is none. */
export function child(value: unknown, token: string | undefined): unknown {
	if (token === undefined) return undefined;
	if (Array.isArray(value))
		return /^(0|[1-9][0-9]*)$/.test(token) ? value[Number(token)] : undefined;
	return isRecord(value) && Object.hasOwn(value, token)
		? value[token]
		: undefined;
}

export function getAt(root: unknown, tokens: readonly string[]): unknown {
	let value = root;
	for (const token of tokens) value = child(value, token);
	return value;
}

function withChild(container: unknown, token: string, next: unknown): unknown {
	if (Array.isArray(container)) return container.with(Number(token), next);
	return isRecord(container) ? { ...container, [token]: next } : undefined;
}

/** The root with fn applied to the value at tokens; the path is copied, the rest shared. */
function replaceAt(
	root: unknown,
	tokens: readonly string[],
	fn: (current: unknown) => unknown,
): unknown {
	const [token, ...rest] = tokens;
	if (token === undefined) return fn(root);
	const current = child(root, token);
	if (current === undefined) return undefined;
	const next = replaceAt(current, rest, fn);
	return next === undefined ? undefined : withChild(root, token, next);
}

/**
 * A copy of root with the value at tokens given by fn; the path is copied, the rest is shared. Undefined
 * when the path does not exist, or when the copy is not a T (isRoot says what a T is).
 */
export function updateAt<T>(
	root: T,
	tokens: readonly string[],
	fn: (current: unknown) => unknown,
	isRoot: (value: unknown) => value is T,
): T | undefined {
	const next = replaceAt(root, tokens, fn);
	return isRoot(next) ? next : undefined;
}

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
export const at = (pointer: string, key: string | number): string =>
	pointer + "/" + escapeToken(String(key));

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
	if (Array.isArray(container)) {
		const copy = container.slice();
		copy[Number(token)] = next;
		return copy;
	}
	return { ...(container as Record<string, unknown>), [token]: next };
}

/**
 * A copy of root with the value at tokens given by fn; the path is copied, the rest is shared. Undefined
 * when the path does not exist. The one cast is the type of the copy: it has the shape of root.
 */
export function updateAt<T>(
	root: T,
	tokens: readonly string[],
	fn: (current: unknown) => unknown,
): T | undefined {
	const [token, ...rest] = tokens;
	if (token === undefined) return fn(root) as T;
	const current = child(root, token);
	if (current === undefined) return undefined;
	const next = updateAt(current, rest, fn);
	return next === undefined ? undefined : (withChild(root, token, next) as T);
}

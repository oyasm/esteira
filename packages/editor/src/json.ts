/**
 * Plain JSON helpers of the editor: records, JSON Pointers and immutable replacement at a pointer, so a
 * field edit gives a new spec and leaves the one it got untouched. Layer: editor
 */
import type { PipeSpec } from "esteira/spec";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A pipe spec as far as the editor reads one: a name and a list of stages (the root or an inline pipe). */
export const isPipeSpec = (value: unknown): value is PipeSpec =>
	isRecord(value) &&
	typeof value.name === "string" &&
	Array.isArray(value.stages);

const escapeToken = (token: string) =>
	token.replaceAll("~", "~0").replaceAll("/", "~1");
const unescapeToken = (token: string) =>
	token.replaceAll("~1", "/").replaceAll("~0", "~");

/** The pointer of a child of the value at pointer. */
export const childPointer = (pointer: string, key: string | number): string =>
	`${pointer}/${escapeToken(String(key))}`;

function tokensOf(pointer: string): string[] {
	return pointer === "" ? [] : pointer.slice(1).split("/").map(unescapeToken);
}

/** The value at pointer; undefined when there is none. */
export function valueAt(root: unknown, pointer: string): unknown {
	let value = root;
	for (const token of tokensOf(pointer)) {
		if (Array.isArray(value)) value = value[Number(token)];
		else value = isRecord(value) ? value[token] : undefined;
	}
	return value;
}

function replaced(
	container: unknown,
	tokens: string[],
	next: unknown,
): unknown {
	const [token, ...rest] = tokens;
	if (token === undefined) return next;
	if (Array.isArray(container)) {
		const index = Number(token);
		return container.with(index, replaced(container[index], rest, next));
	}
	const record = isRecord(container) ? container : {};
	const value = replaced(record[token], rest, next);
	if (value !== undefined) return { ...record, [token]: value };
	const { [token]: _removed, ...others } = record;
	return others;
}

/**
 * A copy of the spec with next at pointer (undefined removes the key); the path is copied, the rest is
 * shared. The spec is given back unchanged when the result would not be a pipe spec.
 */
export function setAt(
	spec: PipeSpec,
	pointer: string,
	next: unknown,
): PipeSpec {
	const result = replaced(spec, tokensOf(pointer), next);
	return isPipeSpec(result) ? result : spec;
}

/** The record with one key renamed, the keys in the same order. */
export function renameKey(
	record: Record<string, unknown>,
	from: string,
	to: string,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(record).map(([key, value]) => [
			key === from ? to : key,
			value,
		]),
	);
}

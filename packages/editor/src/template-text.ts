/**
 * The text form of a template (from, value, wait data): a path as it is ($user.id), anything else as JSON.
 * Layer: editor
 */

/** What reading the text of a template gives. */
export type ReadTemplate =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly message: string };

const PATH = /^\$\S*$/;

/** The text a template field shows; "" for a missing template. */
export function templateText(value: unknown): string {
	if (value === undefined) return "";
	return typeof value === "string" && PATH.test(value)
		? value
		: JSON.stringify(value);
}

/** Reads a template: "" is no template, a bare $path is a path, anything else is JSON. */
export function readTemplate(text: string): ReadTemplate {
	const trimmed = text.trim();
	if (trimmed === "") return { ok: true, value: undefined };
	if (PATH.test(trimmed)) return { ok: true, value: trimmed };
	try {
		return { ok: true, value: JSON.parse(trimmed) };
	} catch (error) {
		return {
			ok: false,
			message: error instanceof Error ? error.message : String(error),
		};
	}
}

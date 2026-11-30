/**
 * The only output of the editor, the JSON spec: as text, on the clipboard and as a file to download.
 * Layer: editor
 */
import type { PipeSpec } from "@esteira/core/spec";

/** The spec as the editor hands it out: JSON with tabs. */
export const specJSON = (spec: PipeSpec): string =>
	JSON.stringify(spec, null, "\t");

/** Puts the JSON of the spec on the clipboard; false when the page has no clipboard. */
export async function copySpec(spec: PipeSpec): Promise<boolean> {
	const clipboard = globalThis.navigator?.clipboard;
	if (clipboard === undefined) return false;
	await clipboard.writeText(specJSON(spec));
	return true;
}

/** Offers the JSON of the spec as a file named after the pipe. */
export function downloadSpec(spec: PipeSpec): void {
	const url = URL.createObjectURL(
		new Blob([specJSON(spec)], { type: "application/json" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = `${spec.name || "pipe"}.json`;
	link.click();
	URL.revokeObjectURL(url);
}

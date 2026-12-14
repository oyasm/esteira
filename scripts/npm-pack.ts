/**
 * The entry of one package in the output of `npm pack --json`: npm ≤ 11 prints an array of entries, npm 12 an
 * object keyed by package name. Layer: tooling (not shipped).
 */
export function packedEntry<T>(json: string): T {
	const parsed: unknown = JSON.parse(json);
	const entries = Array.isArray(parsed)
		? parsed
		: Object.values(parsed as Record<string, unknown>);
	if (entries.length !== 1)
		throw new Error(
			`npm pack --json gave ${entries.length} packages, expected 1`,
		);
	return entries[0] as T;
}

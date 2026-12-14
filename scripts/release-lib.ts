/**
 * The pure parts of releasing, kept apart from the scripts that read and write files so they can be tested:
 * the next version of a group, the range a package declares on another, the version constant of a source file
 * and the changelog operations. Layer: tooling (not shipped).
 */

export type Bump = "major" | "minor" | "patch";

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;

/** The version after `current` (a stable x.y.z), with `-next.N` when `pre` is given. */
export function nextVersion(current: string, bump: Bump, pre?: number): string {
	const match = STABLE.exec(current);
	if (!match) throw new Error(`not a stable version: ${current}`);
	const [major, minor, patch] = match.slice(1).map(Number) as [
		number,
		number,
		number,
	];
	const next =
		bump === "major"
			? `${major + 1}.0.0`
			: bump === "minor"
				? `${major}.${minor + 1}.0`
				: `${major}.${minor}.${patch + 1}`;
	if (pre === undefined) return next;
	if (!Number.isInteger(pre) || pre < 0)
		throw new Error(`the prerelease number must be a natural number: ${pre}`);
	return `${next}-next.${pre}`;
}

/**
 * The bump the `next` channel previews for a group: the stable group previews 1.0.0 while it is in 0.x (the
 * version it freezes at), then the next minor; the experimental group always previews the next minor.
 */
export function pendingBump(group: string, current: string): Bump {
	if (group === "stable" && current.startsWith("0.")) return "major";
	return "minor";
}

export function isPrerelease(version: string): boolean {
	return version.includes("-");
}

/**
 * The range a package declares on another package of the repository at `version`: `^x.y.z` for a release,
 * the exact version for a prerelease (`^1.0.0` does not accept `1.0.0-next.3`, and a preview must pin the
 * preview it was built with).
 */
export function rangeFor(version: string): string {
	return isPrerelease(version) ? version : `^${version}`;
}

/** The source with its `VERSION = "..."` constant set to `version`; throws when there is none. */
export function withVersionConstant(source: string, version: string): string {
	const pattern = /(\bVERSION\s*=\s*")[^"]*(")/;
	if (!pattern.test(source)) throw new Error("no VERSION constant found");
	return source.replace(pattern, `$1${version}$2`);
}

const UNRELEASED = /^## Unreleased[ \t]*$/m;

/** The body of a section that starts at `start` (after its heading line), up to the next `## ` heading. */
function bodyFrom(text: string, start: number): string {
	const rest = text.slice(start);
	const next = rest.search(/^## /m);
	return next === -1 ? rest : rest.slice(0, next);
}

/**
 * The changelog with its `## Unreleased` heading renamed to `## version (date)`. Throws when there is no
 * `## Unreleased` section or when it is empty: a release always says what changed.
 */
export function closeChangelog(
	text: string,
	version: string,
	date: string,
): string {
	const match = UNRELEASED.exec(text);
	if (!match) throw new Error('no "## Unreleased" section in the changelog');
	const start = match.index + match[0].length;
	if (bodyFrom(text, start).trim() === "")
		throw new Error('the "## Unreleased" section is empty');
	return `${text.slice(0, match.index)}## ${version} (${date})${text.slice(start)}`;
}

/** The body of the section of `version`, trimmed; throws when the changelog has none. */
export function changelogSection(text: string, version: string): string {
	const heading = new RegExp(
		`^## ${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\(.*\\))?[ \\t]*$`,
		"m",
	);
	const match = heading.exec(text);
	if (!match) throw new Error(`no section for ${version} in the changelog`);
	return bodyFrom(text, match.index + match[0].length).trim();
}

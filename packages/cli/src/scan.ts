/**
 * Which files of a directory look like they hold pipes, read as text and never imported (importing runs a
 * module's top-level code): a module that imports esteira and exports a pipe it declares, in its own code,
 * not in a template string or a comment; or a JSON spec. Pure but for the reads. Layer: cli
 */
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** The code of a module with its template strings and comments blanked (quoted strings stay: import paths). */
export function codeOnly(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const ch = text[i] as string;
		const next = text[i + 1];
		if (ch === "/" && next === "/") {
			while (i < text.length && text[i] !== "\n") i++;
		} else if (ch === "/" && next === "*") {
			const end = text.indexOf("*/", i + 2);
			i = end < 0 ? text.length : end + 2;
		} else if (ch === "`") {
			i++;
			while (i < text.length && text[i] !== "`") i += text[i] === "\\" ? 2 : 1;
			i++;
			out += '""';
		} else if (ch === '"' || ch === "'") {
			const start = i++;
			while (i < text.length && text[i] !== ch && text[i] !== "\n")
				i += text[i] === "\\" ? 2 : 1;
			i++;
			out += text.slice(start, i);
		} else {
			out += ch;
			i++;
		}
	}
	return out;
}

/** An import of esteira (or of this repository's sources, for its examples), at the start of a line. */
const IMPORTS_ESTEIRA =
	/^\s*import\b[^;]*?\bfrom\s*["'](?:@esteira\/core(?:\/[^"']*)?|(?:\.\.?\/)+src(?:\/index(?:\.[jt]s)?)?)["']/m;
/** A pipe declared and exported, at the start of a line. */
const DECLARES_PIPE =
	/^\s*export\s+(?:const\s+[\w$]+\s*(?::[^=]+)?=|default)\s*pipe(?:\.sync)?\s*[<(]/m;

/** True for the text of a module that imports esteira and exports a pipe it declares. */
export function looksLikePipeModule(text: string): boolean {
	const code = codeOnly(text);
	return IMPORTS_ESTEIRA.test(code) && DECLARES_PIPE.test(code);
}

const MODULE = /\.(?:[cm]?[jt]s|tsx)$/;
const SKIP = new Set(["node_modules", "dist", ".git", ".tmp", "coverage"]);

/**
 * JSON files that can be the input of a run of a module: next to it and in the folders below it (two levels),
 * relative to cwd. Specs, package.json, tsconfig and lock files are left out.
 */
export async function inputFiles(
	cwd: string,
	module: string,
): Promise<string[]> {
	const base = module.includes("/")
		? module.slice(0, module.lastIndexOf("/"))
		: "";
	const found: string[] = [];
	const scan = async (dir: string, left: number) => {
		let entries: Dirent[];
		try {
			entries = await readdir(join(cwd, dir), { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (found.length >= 30) return;
			const rel = dir ? `${dir}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (left > 0 && !SKIP.has(entry.name) && !entry.name.startsWith("."))
					await scan(rel, left - 1);
				continue;
			}
			if (!entry.name.toLowerCase().endsWith(".json")) continue;
			if (
				/^(package|package-lock|tsconfig.*|bunfig|biome|jsconfig|composer)\.json$/.test(
					entry.name,
				)
			)
				continue;
			const text = await readFile(join(cwd, rel), "utf8").catch(() => "");
			if (/"stages"\s*:/.test(text)) continue;
			found.push(rel);
		}
	};
	await scan(base, 2);
	return found;
}

/** Files of cwd (and `depth` levels below) that look like they hold pipes, sorted. */
export async function pipeFiles(
	cwd: string,
	depth = 4,
	limit = 40,
): Promise<string[]> {
	const found: string[] = [];
	const scan = async (dir: string, left: number) => {
		let entries: Dirent[];
		try {
			entries = await readdir(join(cwd, dir), { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (found.length >= limit) return;
			const rel = dir ? `${dir}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (left > 0 && !SKIP.has(entry.name) && !entry.name.startsWith("."))
					await scan(rel, left - 1);
				continue;
			}
			if (/\.(test|spec|d)\.[cm]?[jt]sx?$/.test(entry.name)) continue;
			const json = entry.name.toLowerCase().endsWith(".json");
			if (!MODULE.test(entry.name) && !json) continue;
			const text = await readFile(join(cwd, rel), "utf8").catch(() => "");
			if (
				json
					? /"stages"\s*:/.test(text) &&
						!/"(dependencies|compilerOptions)"\s*:/.test(text)
					: looksLikePipeModule(text)
			)
				found.push(rel);
		}
	};
	await scan("", depth);
	return found.sort();
}

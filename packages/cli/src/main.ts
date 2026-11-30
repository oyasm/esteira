#!/usr/bin/env bun
/**
 * The esteira executable: the real Io (process streams, os.tmpdir, the system opener) around cli().
 * Runs on Bun (TypeScript modules as they are) and on Node >= 22.18 for modules Node can load. Layer: cli
 */
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { cli } from "./cli";
import type { Io } from "./io";

const opener = (file: string): [string, string[]] => {
	if (process.platform === "darwin") return ["open", [file]];
	if (process.platform === "win32") return ["cmd", ["/c", "start", "", file]];
	return ["xdg-open", [file]];
};

/** The machine's language: on macOS the first system language (AppleLanguages), else what Intl reports. */
function machineLocale(): string | undefined {
	if (process.platform === "darwin" && !process.env.ESTEIRA_LANG) {
		const read = spawnSync("defaults", ["read", "-g", "AppleLanguages"], {
			encoding: "utf8",
			timeout: 500,
		});
		const first = /"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?/.exec(
			read.stdout?.replace(/[()\s]/g, "") ?? "",
		)?.[1];
		if (first) return first;
	}
	return Intl.DateTimeFormat().resolvedOptions().locale;
}

const io: Io = {
	out: (text) => process.stdout.write(`${text}\n`),
	err: (text) => process.stderr.write(`${text}\n`),
	raw: (text) => process.stdout.write(text),
	isTTY: process.stdout.isTTY === true,
	cwd: process.cwd(),
	tmpdir: tmpdir(),
	open: (file) => {
		const [command, args] = opener(file);
		spawn(command, args, { stdio: "ignore", detached: true }).unref();
	},
	env: process.env,
	locale: machineLocale(),
	stdin: process.stdin,
	stdout: process.stdout,
	stderr: process.stderr,
	columns: process.stdout.columns,
};

process.exitCode = await cli(process.argv.slice(2), io);

#!/usr/bin/env bun
/**
 * The esteira executable: the real Io (process streams, os.tmpdir, the system opener) around cli().
 * Runs on Bun (TypeScript modules as they are) and on Node >= 22.18 for modules Node can load. Layer: cli
 */
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { cli } from "./cli";
import type { Io } from "./io";

const opener = (file: string): [string, string[]] => {
	if (process.platform === "darwin") return ["open", [file]];
	if (process.platform === "win32") return ["cmd", ["/c", "start", "", file]];
	return ["xdg-open", [file]];
};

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
};

process.exitCode = await cli(process.argv.slice(2), io);

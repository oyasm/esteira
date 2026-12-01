# @esteira/mcp

An MCP server ([Model Context Protocol](https://modelcontextprotocol.io)) for an AI to write [Esteira](../../README.md) pipes as JSON specs: it gives the model the syntax, the names it may use, the issues of what it wrote, the drawing and the TypeScript, and, when you allow it, runs the pipes of your project. Install: `npm install @esteira/mcp`; peer of `@esteira/core`.

## Start it

The executable is `esteira-mcp`, over stdio. In the configuration of an MCP client:

```json
{
	"mcpServers": {
		"esteira": {
			"command": "npx",
			"args": ["esteira-mcp", "--manifest", "esteira.manifest.json"]
		}
	}
}
```

| Flag                     | What it does                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--manifest <file.json>` | a `RegistryManifest` (`@esteira/ui-model`): the names, descriptions and JSON Schemas of what your project registered. No code of the project is run |
| `--registry <module>`    | a module that exports `registry` (or a default object), imported once when the server starts. Specs are checked and drawn against the real registry |
| `--allow-run`            | adds the project tools (`list`, `run`, `resume`, `snapshot`), which import and run code of the project                                              |
| `--cwd <dir>`            | the project directory (default: the current one)                                                                                                    |
| `--timeout <ms>`         | how long a command of a project tool may take before it is killed (default: 120000)                                                                 |

With neither `--manifest` nor `--registry` the server still works: a spec is checked and drawn over ghosts of the names it uses, `validate` answers `namesChecked: false` and lists those names as `requiredNames`. With both, the registry checks and the manifest describes it.

The executable runs on Node >= 22. A registry or a module written in TypeScript needs a runtime that loads it: start the server with Bun (`bunx --bun esteira-mcp ...`) or on Node >= 22.18.

## Authoring tools

Always there. They read and run nothing of the project.

| Tool            | Input                                              | Answer                                                                                                                                   |
| --------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `guide`         | none                                               | how to write a spec: node forms, paths, expressions, policies, issue codes (also the resource `esteira://guide`)                         |
| `schema`        | none                                               | the JSON Schema of the shape of a spec (also `esteira://spec-schema`)                                                                    |
| `registry`      | none                                               | `{ source: "none" \| "manifest" \| "module", manifest?, loadedAt? }`                                                                     |
| `validate`      | `{ spec }`                                         | `{ valid, namesChecked, issues, requiredNames? }`; each issue is `{ code, pointer, path?, message }`                                     |
| `draw`          | `{ spec, format?: "tree" \| "mermaid" \| "both" }` | the tree and/or the Mermaid diagram; an invalid spec is an error with its issues                                                         |
| `parse_expr`    | `{ text }`                                         | the JSON tree of `"$total > 100 && $user.vip"`                                                                                           |
| `to_typescript` | `{ spec, imports?, typeNames?, exportName? }`      | the TypeScript declaration (`toTypeScript` of `@esteira/codegen`); `imports` must name the module of every registered name the spec uses |

An object goes out as structured content and as the same JSON in text; a guide, a drawing and code go out as text.

A registered pipe drawn without `--registry` is a placeholder (one step, `ghost`): only the real registry knows its steps.

## Project tools

Only with `--allow-run`. Each one runs the `esteira` command (`@esteira/cli`) with `--json` in a child process and answers the document it printed.

| Tool       | Input                                                             | Answer                                                                          |
| ---------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `list`     | `{ target, registry? }`                                           | `{ pipes: [{ key, name, mode, stages }] }`                                      |
| `run`      | `{ target, pipe?, registry?, input?, parent?, runId?, capture? }` | `{ status, runId, durationMs, counts, snapshot?, output \| waits \| error }`    |
| `resume`   | `{ target, snapshot, pipe?, registry?, rerun?, signals? }`        | as `run`                                                                        |
| `snapshot` | `{ snapshot, state?, target?, pipe?, registry? }`                 | `{ pipe, runId, version, status, at, waits, statePaths, state?, trail, text? }` |

- `target` is a module that exports pipes, or a `spec.json` (which needs `registry` to run).
- A run that fails or suspends saves its snapshot in a session directory (removed when the server ends) and answers its path as `snapshot`; pass it to `resume` or to `snapshot`.
- What the project prints comes back as `logs`. A value larger than 64 kB is answered as `{ truncated: true, bytes, head }`.
- A failed run is an answer (`status: "error"`), not an error of the tool. A mistake in the call (an unknown pipe, a path outside the project) is.

Why a child process: the module is imported fresh on every call (an edit is seen without restarting the server), a `console.log` of the project cannot corrupt the protocol on stdout, and a `process.exit` or an endless loop ends the child, not the server.

**This is not a sandbox.** Targets, registries and snapshots must be inside the project directory, but the modules imported are your code: they run with your permissions and with their side effects. Leave `--allow-run` out when the model should only write specs.

## Limits

- The module of `--registry` is imported when the server starts, in the server's process: after it changes, restart the server (`registry` answers `loadedAt`). The server sends `console.log`, `info` and `debug` to stderr before importing it, but a module that writes to `process.stdout` directly at import time corrupts the protocol.
- stdio only. For another transport, use the function.

## As a function

```ts
import { childCli, createServer } from "@esteira/mcp";

const server = createServer({
	registry, // and/or manifest
	project: { cwd, runCli: childCli({ entry, cwd }) }, // leave out for authoring only
});
await server.connect(transport); // any transport of @modelcontextprotocol/sdk
```

`createServer(options)` gives the `McpServer` of `@modelcontextprotocol/sdk`, not yet connected. `project.runCli` is `(argv) => Promise<{ code, out, err, logs }>`; `childCli({ entry, cwd, timeoutMs? })` gives one that runs `entry` (the `esteira-mcp` executable) as a child.

## Tests

`bun run test:mcp`: the names read from a spec and their ghosts, the registry sources, the authoring answers by source, every `json` block of the guide validated, the tools over a client connected in memory, the child (logs, timeout, a project that exits), the arguments of each project command, and the executable over stdio running a pipe of `src/fixtures.ts` to a wait, resuming it with a signal and reading its snapshot.

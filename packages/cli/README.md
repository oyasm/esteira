# @esteira/cli

The `esteira` command: see, run and debug [Esteira](../../README.md) pipes from the terminal. Install it next to the core: `npm install --save-dev @esteira/cli` (peer: `@esteira/core`). No other dependency (`node:util` `parseArgs`).

```sh
npx esteira <command> ...          # Node >= 22
bunx --bun esteira <command> ...   # Bun: imports TypeScript modules as they are
```

The `bin` is `dist/main.js` and starts on Node. Node loads `.js` and `.mjs` modules, and `.ts` modules it can strip the types of by itself (Node >= 22.18; no `paths` of a tsconfig, no extensionless imports): for a TypeScript project, run it with Bun (`bunx --bun esteira ...`). In this repository, `bun run esteira -- <command> ...` runs the sources (`src/main.ts`).

## Where the pipes come from

Every command takes a **module** or a **JSON spec**:

- a module (`flows.ts`, `flows.js`) is imported, and every export that is a pipe is kept, by export name. **Importing runs its top-level code**: export the pipes from a module without side effects (not from a script that runs them). `--pipe` chooses one by export name or pipe name; it is needed when the module exports several.
- a spec (`flow.json`) is built with `pipe.fromJSON`. With `--registry registry.ts` (a module that exports `registry`, or a default export) it is the real pipe; without it, functions, codecs and retry conditions are stubs: the spec can be drawn and validated (names not checked) but not run. Registered pipes always need `--registry`.

## Commands

| Command                                                  | What it does                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `list <target>`                                          | the pipes, with mode and stage count                                          |
| `tree <target> [--pipe]`                                 | `renderTree` of one pipe, or of every pipe of a module                        |
| `mermaid <target> [--pipe]`                              | `toMermaid`: the code, or `--out`, `--link`, `--open`                         |
| `run <target> [--pipe] --input <json\|@file>`            | runs it and prints the tree of the run and the outcome                        |
| `resume <target> --snapshot <file>`                      | resumes a snapshot, with `--rerun <path>` and `--signal <path=json>`          |
| `snapshot <file> [target]`                               | where a stored run stopped, its waits and state paths; its tree with the pipe |
| `validate <spec.json> [--registry]`                      | every issue of a spec                                                         |
| `json <target> [--pipe] [--registry] [--out] [--strict]` | the JSON spec of a pipe (`pipe.toJSON`)                                       |

Drawing (`mermaid`, `run`, `resume`, `snapshot`):

- `--mermaid` prints the Mermaid code; after a run, every node is painted by its status.
- `--link` prints a mermaid.live link. The diagram is compressed into the URL fragment (`#pako:...`), which the browser does not send to a server, but it is in the link: share it as you would share the diagram.
- `--open` writes an HTML page to the temporary directory and opens it in the browser. The page loads Mermaid from jsDelivr and shows the text tree under the diagram.
- `--out file` writes `.html` (the page), `.md` (a `mermaid` fence) or the plain code for any other extension.

Running (`run`, `resume`): `--watch` redraws the tree while it runs (in a terminal), `--events` prints each event as a JSON line (`--capture` adds inputs and outputs: they are printed, so mind sensitive data), `--save file` writes the last snapshot (a failed or suspended run resumes from it), `--parent` gives the parent state of a pipe that declares one, `--run-id` the run id, `--no-output` hides the output and `--stack` prints the stack of the error.

## A pipe as a JSON spec

`esteira json flows.ts --pipe checkout` prints `pipe.toJSON({ registry })`. The registry is `--registry <module>` or, without it, the `registry` export of the module itself: every step function, wait `validate`, retry condition, codec and undo it holds is written by its name, so a pipe declared in TypeScript with registered functions becomes a spec that `pipe.fromJSON` (and `esteira run flow.json --registry ...`) loads. What JSON cannot say stays an opaque node, and each one is listed on stderr with the reason (an inline function, a selector or predicate written as a function, ...); `--strict` exits 1 when there is any, and `--out flow.json` writes the file.

```sh
$ esteira json flows.ts --pipe registered --out flow.json --strict
$ esteira validate flow.json --registry flows.ts
✓ valid
```

## A debugging session

```sh
$ esteira run flows.ts --pipe checkout --input '{"id":"o2","method":"card","declined":true}' --save last.json
checkout  ✗ error 3ms CardDeclined: insufficient funds
├─ validate  ✓ ok 0ms
├─ payment [strategy]  ✗ error 2ms → card CardDeclined: insufficient funds
│  ├─ pix  – skipped
│  └─ card  retry=1  ✗ error 2ms attempts=2 CardDeclined: insufficient funds
└─ receipt  · pending
✗ CardDeclined: insufficient funds
  at: checkout › payment:card  attempt 2  phase step

$ esteira snapshot last.json flows.ts --open      # the same run, drawn in the browser
$ esteira resume flows.ts --snapshot last.json    # after fixing the step
```

A run that stops at a `wait` lists its waits (path, token, data); answer one with `esteira resume flows.ts --snapshot s.json --signal 'approval={"approved":true}'`. A payload the `validate` of the wait refuses prints its error with `phase signal`, and the snapshot stays valid.

Exit codes: 0 ok (a suspended run too), 1 a failed run or an invalid spec, 2 a mistake in the command line.

## As a function

`cli(argv, io)` (from `src/index.ts`) runs the command line with an `Io` of your own (output, cwd, temporary directory, opener) and resolves the exit code; the tests use it.

## Tests

`bun run test:cli`: the commands over `src/fixtures.ts` (a checkout that fails at the card, an approval that waits, a sync pipe and a registry) and two JSON specs, with a fake `Io`.

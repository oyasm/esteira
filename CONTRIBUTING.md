# Contributing

Esteira is in 0.x on its way to 1.0, when the surface of the stable packages freezes; until then changes may break things between 0.x versions: say so in the [CHANGELOG](CHANGELOG.md). Code, comments and documentation are in English.

## Setup

```sh
bun install && (cd tests/vitest && bun install)
```

Bun 1.4.4 (`mise.toml`), TypeScript 7, Biome with tabs. The core has **zero runtime dependencies** and **no `node:` imports in `src/`**: it must run on Bun, Node >= 22 and in the browser. Tests are `*.test.ts` files next to what they test.

## The gate

Every commit passes all of this:

```sh
bun test && bun check && bun run lint && bun run test:golden && bun run test:api \
  && bun run test:bundle && bun run test:type-perf && bun run smoke \
  && bun run test:otel && bun run test:http && bun run test:ui-model && bun run test:codegen \
  && bun run test:dashboard && bun run test:editor && bun run test:cli && bun run test:mcp \
  && bun run test:vitest \
  && bun run example -- all --plain --fast && bun run example:workflows && bun run example:errors && bun run example:long
```

Before a release, `bun run release:check` runs the gate (without the examples) and then what ships: `check:packages`, `pack:check` and `smoke:tarball` for `@esteira/core`, and `pack:check:packages` and `smoke:packages`, which build every `packages/*` (`scripts/build-package.ts`), check each tarball (files, `exports` and `bin` targets, real version ranges, the exports against `packages/<name>/api.snapshot.txt`) and install all of them from their tarballs in an empty project, on Node and on Bun.

## Releasing

The packages are released in two groups (`scripts/groups.ts`), each with one version for all its packages:

- **stable**: `@esteira/core`, `@esteira/http`, `@esteira/otel`, `@esteira/codegen` and `@esteira/cli`. Semver applies; changes go under `## Unreleased` in [CHANGELOG.md](CHANGELOG.md).
- **experimental**: `@esteira/ui-model`, `@esteira/dashboard`, `@esteira/editor` and `@esteira/mcp`, in 0.x. Changes go under `## Unreleased` in [packages/CHANGELOG.md](packages/CHANGELOG.md).

No stable package depends on an experimental one (`scripts/release.test.ts` checks it). Everything is published by `.github/workflows/publish.yml`, which authenticates to npm by trusted publishing (no token in the repository) and publishes with provenance:

- **Every push to `main`** publishes a prerelease of both groups on the dist-tag `next`: `1.0.0-next.<run>` for the stable group while it is in 0.x, the next minor after that, and the next minor for the experimental group. Nothing is committed; install it with `npm install @esteira/core@next`.
- **A release** is the manual run of that workflow (Actions, "publish", "Run workflow") with a group and a bump. It sets the version (`scripts/set-version.ts`), closes the changelog section (`scripts/changelog.ts`), runs `release:check`, commits `chore(release): <group> <version>`, tags it (`v<version>` for the stable group, `experimental-v<version>` for the experimental one), publishes on `latest`, pushes and creates the GitHub release. `dry_run` stops before publishing and pushing.

The same scripts run by hand: `bun scripts/next-version.ts stable major --pre 1`, `bun scripts/set-version.ts stable 1.0.0-next.1`, `bun scripts/publish.ts stable --tag next --dry-run`. A version already in the registry is skipped, so a publish that failed halfway can run again. Publish the stable group before the experimental one, whose packages depend on it.

`bun run fmt` formats. `bun run bench` is separate: run it on a quiet machine, and a commit must not lose more than the agreed margin against `bench.baseline.json`. The type-perf ceilings in `tests/type-perf` do not go up without a justification in the commit. `tests/golden/` holds old snapshots and real specs that must keep loading and resuming.

## Layers

Dependencies point inward; a layer never imports a more external one.

```
domain  <-  declare  <-  exec  <-  persist | spec | observe  <-  durable  <-  packages/*
```

- `src/domain`: pure rules and the node model (`CompiledNode` is a discriminated union; one definition per node kind). No I/O, no clock.
- `src/declare`: the TypeScript entry (`pipe`, node shapes, compile, public declaration types).
- `src/exec`: running a pipe (engine, drivers async and sync, policy, parallel, map, scope).
- `src/persist`, `src/spec`, `src/observe`: snapshots and resume, the JSON adapter, presenters (events, monitor, render, Mermaid).
- `src/durable`: the ports and the engine over them.
- `src/testing`: helpers and contract suites.
- `packages/*`: external adapters (otel, http, ui-model, codegen, dashboard, editor, cli, mcp); they use only the public entries of `@esteira/core`.

`src/layers.test.ts` reads the imports of every file and fails when one points outward. Every module starts with a header comment saying its responsibility and its layer.

## Clean Code rules, summarized

1. One responsibility per module, about 300 lines at most (the overload files of `declare/types` are the exception, split by subject).
2. Small functions, one level of abstraction each, about 40 lines. No boolean control argument: two functions with their own names instead.
3. No casts to get around the model (`as unknown as`, non-null assertions). The only place for one is the public-type boundary, with a justified `biome-ignore`.
4. Names that say the intention; no new abbreviations.
5. Comments explain **why**; the module header says what and where.
6. Errors of the user rise unwrapped; failures of the library are `EsteiraError` with a `code`.
7. Every change comes with a test. A refactor moves code and changes no assertion, only imports.
8. No duplicated rule: a node kind is defined once.

## API budget

The public surface is small on purpose, and a test guards it.

| Entry | Values | Types |
| --- | --- | --- |
| `@esteira/core` | 4: `pipe`, `codec`, `failureOf`, `EsteiraError` | at most 12 |
| `@esteira/core/observe` | `monitor`, `renderTree`, `toMermaid` | few |
| `@esteira/core/spec` | `validateSpec`, `parseExpr`, `specSchema` | few |
| `@esteira/core/durable` | `createEngine` | the ports and `RunRecord` |
| `@esteira/core/testing` | the test helpers | their own types |

`tests/api/api.test.ts` builds the export list of each entry from `dist/*.d.ts` and compares it with `tests/api/api.snapshot.txt`; it fails when an export appears without the snapshot being updated, or when the budget is exceeded. A new export needs a line in the commit explaining why it does not fit as an option of an export that exists. New nodes are object literals, not helper functions (helpers break the inference of `s`); anything internal is marked `@internal` and stripped from the `.d.ts`.

## TSDoc

Every public export has TSDoc: a one-sentence summary; `@param` and `@returns` only when not obvious; `@throws` with the possible `EsteiraError` codes; `@deprecated` with the alternative; `@see` pointing at the README section. `pipe`, `run`, `start`, `resume`, `fromJSON`, `monitor` and `createEngine` have an `@example`. The keys of the node literals (`retry`, `timeout`, `capture`, `encode`, `map`, `wait`, `undo`, `concurrency`, `settle`) are documented on the type, because the editor hover is their documentation. `tests/api/tsdoc.test.ts` fails when a public export or property has no comment. Internal code needs only the module header and comments on why.

## Documentation

Code in the README and the guides must run against the current API: when you change behaviour, update the text and the example that shows it. Report security problems as described in [SECURITY.md](SECURITY.md).

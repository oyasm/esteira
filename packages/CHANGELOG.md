# Changelog of the experimental packages

`@esteira/ui-model`, `@esteira/dashboard`, `@esteira/editor` and `@esteira/mcp` share one version, in 0.x and separate from the stable packages (`@esteira/core`, `cli`, `otel`, `http` and `codegen`, in [CHANGELOG.md](../CHANGELOG.md)). Their API may change in any minor version. Up to 0.9.0 every package shared one version and one changelog: see [CHANGELOG.md](../CHANGELOG.md) for that history.

Add what changes under `## Unreleased`; the release workflow renames that section to the version it publishes.

## 0.10.0 (2026-12-14)

- `@esteira/editor`: the retry panel edits `retry.until`, an expression over `$output` (polling). `@esteira/ui-model`: `PolicyPatch["retry"]` takes `until`.
- `@esteira/mcp`: the guide documents `retry.until`, with an example the tests validate.
- Standard Schemas: `RegistryManifest` gains `schemas` (`{ [name]: SchemaManifest }`, with `title`, `description` and `jsonSchema`), and the ghost registry of `@esteira/ui-model` accepts any value for each. `@esteira/editor` offers the schemas next to the functions for `wait.validate`. `@esteira/mcp` reads the JSON Schema of each registered schema when its library implements Standard JSON Schema (zod 4 does), lists schema names in `requiredNames`, takes `imports.schemas` in `to_typescript`, and its guide documents `"input"`, `"output"` and a schema in `wait.validate`.
- `settle` on a node: `policyKeysOf` gives `settle` for a use, a pipe and a when (from the spec schema), and the policy panel of `@esteira/editor` has a switch for it (a map keeps editing its own settle on the block).
- `sleep`: `@esteira/ui-model` knows the shape `sleep`; `@esteira/editor` adds a sleep block (ms, or until a time from the state with the expression editor); `@esteira/dashboard` shows a sleep as "Sleeps until …" with a Wake now button (a signal); the guide of `@esteira/mcp` documents it.

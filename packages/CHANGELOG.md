# Changelog of the experimental packages

`@esteira/ui-model`, `@esteira/dashboard`, `@esteira/editor` and `@esteira/mcp` share one version, in 0.x and separate from the stable packages (`@esteira/core`, `cli`, `otel`, `http` and `codegen`, in [CHANGELOG.md](../CHANGELOG.md)). Their API may change in any minor version. Up to 0.9.0 every package shared one version and one changelog: see [CHANGELOG.md](../CHANGELOG.md) for that history.

Add what changes under `## Unreleased`; the release workflow renames that section to the version it publishes.

## Unreleased

- `@esteira/editor`: the retry panel edits `retry.until`, an expression over `$output` (polling). `@esteira/ui-model`: `PolicyPatch["retry"]` takes `until`.
- `@esteira/mcp`: the guide documents `retry.until`, with an example the tests validate.

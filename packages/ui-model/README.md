# @esteira/ui-model

The model behind an esteira editor or dashboard, with no framework: everything is a pure function over the
JSON spec (`PipeSpec`), so any UI can render it.

- `RegistryManifest`: what the editor knows of the registry without the functions (names, titles, JSON Schemas).
- `validateSpecWith(spec, manifest)`: `validateSpec` of the core against a ghost registry made from the manifest.
- `scopeAt(spec, pointer, manifest)`: the `$paths` a block can read, with their schema when known.
- Block operations, immutable and total (an invalid one gives `{ spec, issues }`, never throws): `insertStage`,
  `moveStage`, `removeStage`, `renameStep`, `wrapInParallel`, `unwrapParallel`, `convertToMap`, `setPolicy`, `setNeeds` (the `needs` of a parallel group; renaming or removing a branch
  keeps them right, and a group with needs cannot be unwrapped);
  `selectBlock` reads a block by JSON Pointer.
- `blocksOf(spec)`: the flat list of blocks of the vertical column (parallel and strategy become lanes).
- `liveTree(description, events)`: the run tree of a stream of events, by the reducer of `@esteira/core/observe`.

Install: `npm install @esteira/ui-model`. Peer dependency: `@esteira/core`.

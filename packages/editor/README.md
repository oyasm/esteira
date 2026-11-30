# esteira-editor

A React block editor of esteira JSON specs (`PipeSpec`), built on `esteira-ui-model`. It is controlled:
the spec is the state, and every change reaches `onChange` as a new spec. Its only output is the JSON spec.

```tsx
import { SpecEditor } from "esteira-editor";

<SpecEditor spec={spec} manifest={manifest} onChange={setSpec} />;
```

- `spec`: the `PipeSpec` being edited (it may be invalid; it stays editable).
- `manifest`: a `RegistryManifest` of `esteira-ui-model` (function, pipe, codec and retry condition names,
  with titles and JSON Schemas): what the pickers list and what validation checks names against.
- `onChange(spec)`: gets every new spec.

## What it draws

- One block per node, 1:1 with the spec, in a vertical column: `use` (function picker, `from` template), `value`,
  `when` (condition and run), `strategy` (one lane per case, plus `otherwise`), `parallel` (one lane per branch,
  `concurrency` and `settle`), `map` (items expression, `concurrency` and `settle`, nested run), `wait` (`data`,
  `validate`, `deadline`), `pipe` (registered or inline, whose stages are a column of their own) and `opaque`
  (read only). The `undo` of a step sits on its block.
- Expressions (`when`, `strategy`, the items of a `map`): a text field read with `parseExpr` (a syntax error shows
  where it is and the spec keeps the last valid expression) over a builder of operators and operands. Paths are
  suggested from `scopeAt`.
- Templates (`from`, `value`, wait `data`): a bare `$path` or JSON.
- The policy panel of the selected block (its "policy" button): `retry`, `timeout`, `capture`, `codec`,
  `snapshot`, each shown only when the block takes it.
- Stages are reordered by drag and drop (or the arrows) and have buttons to insert, remove, wrap with the next
  one in parallel, unwrap a parallel stage and convert a step to a map. Renaming a step renames what reads it.
- Live validation: the issues of `validateSpecWith` show on the block their pointer is in; an operation the
  model refuses shows its issues and leaves the spec as it was.
- "copy JSON" and "download" give the spec; `specJSON`, `copySpec` and `downloadSpec` are exported too.

Every structural change is an operation of `esteira-ui-model` (`insertStage`, `moveStage`, `removeStage`,
`renameStep`, `wrapInParallel`, `unwrapParallel`, `convertToMap`, `setPolicy`); the editor repeats none of
their rules. The blocks carry class names (`block`, `block-<kind>`, `invalid`, `selected`, `lane`, ...) and no
styles: `app/styles.css` is an example.

## Example app

`bun run editor:dev` (from the root) serves `app/index.html` with Bun's HTML bundler: the editor with an
example manifest, the live JSON of the spec, and a "run" button that builds the spec with `pipe.fromJSON` over
an in-memory registry and prints `renderTree` of the run (the example suspends at its `wait`).

## Tests

`bun run test:editor`: `bun:test` with happy-dom (`src/dom.ts`, preloaded by `bunfig.toml`).

Peer dependencies: `esteira`, `react` and `react-dom` ^19.

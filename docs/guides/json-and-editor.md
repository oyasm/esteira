# JSON definitions and the block editor

A pipe can be written as data: a JSON spec whose nodes name functions registered in your code. That is what lets a UI edit flows, a database store them and a reviewer diff them, while the logic stays in code you test.

## Loading a spec

`fromJSON(spec, registry)`, from `@esteira/core/spec`, builds a pipe from a JSON spec whose nodes reference functions registered by name. The selector of a strategy and the predicate of a `when` are a path into the state (`"$orders.method"`) or a safe expression written as a JSON tree (no `eval`, no dependencies); see below.

```json
{
	"name": "checkout",
	"mode": "async",
	"stages": [
		{ "user": { "use": "findUser", "from": "$input.userId" } },
		{
			"parallel": {
				"profile": { "pipe": "enrich", "from": "$user" },
				"orders": { "use": "fetchOrders" }
			},
			"concurrency": 2
		},
		{
			"review": { "when": "$profile.flagged", "run": { "use": "awaitReview" } }
		},
		{
			"payment": {
				"strategy": "$orders.method",
				"cases": {
					"pix": { "use": "payPix" },
					"card": {
						"pipe": "pay",
						"from": "$orders",
						"retry": { "times": 3, "delay": 200 },
						"timeout": 2000
					}
				}
			}
		}
	]
}
```

- The registry is `{ functions?, pipes?, codecs?, retryWhen? }`, each a record by name. A `use` node without `from` gets `(state, ctx)`; with `from` (a path or a template with `$paths` and `{ "$literal": x }`) it gets the resolved value.
- **Computed values in templates**: `{ "$expr": expression }` is a value computed by an expression (below), allowed anywhere a template (`from`, `value`, the `data` of a wait) takes a value, at any depth, and always the whole value of its key (no interpolation inside strings): `{ "label": { "$expr": { "coalesce": ["$input.label", "$next.label"] } }, "current": { "$expr": { "eq": ["$input.makeCurrent", true] } } }`. It is computed when the node runs, against the state at that point, like a path; it never throws, and `undefined` is passed as `undefined`. `validateSpec` checks the paths inside it against the steps before the node (`unknown_path`, `invalid_expr` with its pointer), `{ "$expr" }` with another key is `invalid_shape`, and `toJSON()` writes it back as read. In the editor, every key of an object template has a button that turns it into an expression (and back).
- **Expressions** (`when`, `strategy`, and `{ "$expr" }` in templates): a string that starts with `$` is a path, a number, boolean, `null` or any other string stands for itself, `{ "$literal": v }` is a value as it is, and the operators are `eq ne lt lte gt gte` (`[left, right]`), `in` (`[item, arrayOrObject]`), `and` `or` (a list), `not`, `exists` (a path) and `coalesce` (a list: the value of the first operand that is neither `undefined` nor `null`, else `undefined`; `false`, `0` and `""` are kept). A missing path is `undefined`; `eq` is strict deep equality; the order operators only compare two numbers or two strings (else `false`); every operator gives a boolean except `coalesce`, whose value a `when` reads as truthy or falsy and a `strategy` selects the case by; an expression never throws. At most 32 levels and 1000 nodes; a bad one is an `invalid_expr` issue with a pointer. `toJSON()` writes the tree as it was read. For people, `parseExpr(text)` from `@esteira/core/spec` turns `"$total > 100 && $user.vip"` into `{ "and": [{ "gt": ["$total", 100] }, "$user.vip"] }` (`|| ?? && == != < <= > >= in !`, parentheses, numbers, quoted strings, `true`, `false`, `null`); `"$input.label ?? $version.label ?? 'untitled'"` is one `coalesce` of three, and, as in JavaScript, `??` next to `&&` or `||` needs parentheses; a syntax error throws `EsteiraError` `"invalid-spec"` with an `invalid_expr` issue that names the position.
- A `when` node is `{ "when": "$path", "run": node }` (or `{ "when": { "gt": ["$total", 100] }, "run": node }`); the policy goes on the inner node. `"then"` was removed in 0.8: a spec that has it is an `invalid_shape` issue that points at the key; write the target as `"run"`.
- The spec is validated when loaded: unregistered names, paths to steps that do not exist at that point, and repeated keys throw `EsteiraError` with code `"invalid-spec"`, whose `details.issues` lists every problem found. To list the issues without building the pipe, use `validateSpec(spec, registry)` from `@esteira/core/spec`, which returns them (`[]` when the spec is valid).
- `pipe.toJSON()` returns the spec when every node is a registered reference; a node that is not (an inline function, say) comes out as an opaque node, `{ "opaque": "step", "path": "a", "reason": "function" }`, which `fromJSON` rejects.
- **A pipe declared in TypeScript as a spec:** `pipe.toJSON({ registry })` writes by its name in the registry every step function, wait `validate`, retry condition (`retry.when`), codec (`codec`, or the same `encode` and `decode`) and undo that the registry holds, by identity. A pipe whose steps are registered functions (not inline lambdas) then becomes a spec that `fromJSON` loads over the same registry, with the same `describe()` and snapshot `version`. What stays opaque: an inline function; the selector of a `strategy`, the predicate of a `when`, the list of a `map` and a `from` written as functions (JSON writes those as paths and expressions); and an undo that declares more than one parameter (JSON calls an undo with `(output, ctx)`, not `(output, state, ctx)`). A mounted pipe is written inline. From the terminal: `esteira json flows.ts --pipe checkout` (see `packages/cli`).
- A pipe built from JSON has **no static types**: its state, entry and output are `unknown`. It has no 12-stage limit.
- Pass the parsed object, not the JSON text.

## Typed declaration or JSON?

- A pipe written in TypeScript has full static types: the state of every step, the entry and the output. A pipe from `fromJSON` has none (all `unknown`), because the spec is data; the checks are the ones of `validateSpec`, at load time.
- Everything the JSON can say, TypeScript can say; the reverse is not true (an inline function is an opaque node in `toJSON()`; `toJSON({ registry })` names the functions the registry holds).
- `@esteira/codegen` closes the loop: `toTypeScript(spec, { imports, ... })` writes the TypeScript declaration of a spec, with the semantics of `fromJSON`, so a flow drawn in the editor can become reviewed, type-checked code.

## Validating without building

```ts
import { specSchema, validateSpec } from "@esteira/core/spec";

const issues = validateSpec(spec, registry); // [] when valid; each issue has a code and a JSON pointer
```

`specSchema` is the JSON Schema (draft 2020-12) of the spec's shape, for checking it outside the library. It does not know registries: names, paths and expressions are checked by `validateSpec`.

## The block editor

Two packages build the editor:

- `@esteira/ui-model` (`packages/ui-model`): no framework. A `RegistryManifest` (the names, titles and JSON Schemas of the registry, without the functions), `validateSpecWith(spec, manifest)`, `scopeAt(spec, pointer, manifest)` (the `$paths` a block can read), immutable and total block operations (`insertStage`, `moveStage`, `removeStage`, `renameStep`, `wrapInParallel`, `unwrapParallel`, `convertToMap`, `setPolicy`: an invalid one returns `{ spec, issues }` and never throws), `blocksOf` and `liveTree`.
- `@esteira/editor` (`packages/editor`): React 19. `<SpecEditor spec manifest onChange />` is controlled: the state is the JSON spec, one block per node in a vertical column, with an expression builder, a policy panel and drag and drop. Its only output is the spec.

```tsx
import { SpecEditor } from "@esteira/editor";

<SpecEditor spec={spec} manifest={manifest} onChange={setSpec} />;
```

An invalid spec stays editable: the issues show on the block they point at. `bun run editor:dev` opens an example app that shows the live JSON and runs it with `fromJSON` over an in-memory registry. See [packages/editor/README.md](../../packages/editor/README.md) and [packages/ui-model/README.md](../../packages/ui-model/README.md).

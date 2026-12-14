# @esteira/codegen

Generates the TypeScript declaration of an [Esteira](../../README.md) pipe from its JSON spec: the pipe a block editor (or `pipe.toJSON()`) wrote, as code you can read, review, type-check and keep. Install: `npm install @esteira/codegen`; peer of `esteira`, no other dependency.

```ts
import { toTypeScript } from "@esteira/codegen";

const source = toTypeScript(spec, {
	imports: {
		functions: {
			findUser: { from: "./users" },
			build: { from: "./receipts", export: "buildReceipt" },
		},
		pipes: { enrich: { from: "./enrich" } },
		codecs: { receipt: { from: "./receipts" } },
		retryWhen: { transient: { from: "./errors", export: "isTransient" } },
		types: { Order: { from: "./types" }, Receipt: { from: "./types" } },
	},
	typeNames: { entry: "Order", output: "Receipt" },
	exportName: "checkout",
});
await Bun.write("src/checkout.generated.ts", source);
```

For the golden checkout spec it writes (helpers elided):

```ts
export const checkout = pipe<Order, Receipt>("checkout")(
	{ user: (s, ctx) => call(findUser, at(s, "input", "userId"), ctx) },
	{
		parallel: {
			profile: { pipe: enrich, from: (s) => at(s, "user") },
			orders: (s, ctx) =>
				call(fetchOrders, { userId: at(s, "user", "id"), limit: 10 }, ctx),
		},
		concurrency: 2,
	},
	{
		review: {
			when: (s) => Boolean(at(s, "profile", "flagged")),
			run: (s, ctx) => call(awaitReview, at(s), ctx),
		},
	},
	// ...
);
```

## What each node becomes

| Spec                                         | TypeScript                                                                                                                                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ "use": f, "from": T }`                    | `(s, ctx) => call(f, <T>, ctx)`; without `from` the function gets the whole state                                                                                                       |
| `{ "value": T }`                             | `(s) => <T>`                                                                                                                                                                            |
| `{ "pipe": "name", "from": T }`              | `{ pipe: name, from: (s) => <T> }` (the imported pipe); an inline pipe is a `const` declared before it. In the run of a map, a pipe without `from` is the run itself (it gets the item) |
| `{ "strategy": src, "cases", "otherwise" }`  | `{ strategy: (s) => caseKey(<src>, ...), cases, otherwise }`; without `otherwise` the key is typed as the union of the cases                                                            |
| `{ "when": src, "run": node, ...policy }`    | `{ when: (s) => Boolean(<src>), run, ...policy }`                                                                                                                                       |
| `{ "map": src, "run": node, ... }`           | `{ map: (s) => <src>, run, concurrency, settle, ...policy }`, the run written for an item (`$input` the item, `$parent` the state around the map)                                       |
| `{ "wait": { data, validate, deadline } }`   | `{ wait: { data: (s) => <data>, validate: (raw) => call(validate, raw, undefined), deadline } }`                                                                                        |
| `{ "parallel": {...}, concurrency, settle }` | the same keys, each branch a node                                                                                                                                                       |
| `retry`, `timeout`, `capture`, `snapshot`    | the same keys; `retry.when` calls the imported condition                                                                                                                                |
| `codec`                                      | `encode` and `decode` calling the imported codec                                                                                                                                        |
| `undo: { use }`                              | `undo: (output, _s, ctx) => call(fn, output, ctx)`                                                                                                                                      |

Templates become the literal they build (`"$a.b"` reads `at(s, "a", "b")`, `$parent` reads `ctx.parent`, `{ "$literal": v }` is `v`, `{ "$expr": e }` is the inline code of the expression `e`). Expressions are inline code with the semantics of the evaluator of `@esteira/core/spec`: a path read that never throws, `eq`/`ne` by strict deep equality, `lt`/`lte`/`gt`/`gte` only between two numbers or two strings, `in` on an array or the keys of an object, `and`/`or`/`not` over truthiness, `exists`, `coalesce` as `??`. The comparisons are small helpers written into the generated file (only those it calls), so the file needs nothing from `esteira` but `pipe`, and the public API of the core does not grow.

## Types

`pipe<Entry, Output>` takes `unknown` for both by default, or the names in `typeNames` (imported with `import type` when `imports.types` has them). The registered functions keep their own types: `call` passes the value as `any`, and the output of each step is the return type of its function, so the state is inferred as far as the functions are typed. The parameters of the run of a map are typed `any` (pipe() does not infer the item); a run of a map that the TypeScript types do not describe (a mount with `from`, a strategy, a when, a wait, a map) runs the same but is written `as never`.

## More than 12 stages

The overloads of `pipe()` type 12 stages per call, and `.pipe(...stages)` continues a pipe with 1 to 12 more. A spec with more than 12 stages is written as one chain, 12 stages per link:

```ts
export const demo = pipe<Order>("demo")(
	{ s1: (s) => 1 },
	// ... 12 stages
).pipe(
	{ s13: (s) => 13 },
	{ s14: (s) => at(s, "s13") },
) satisfies Pipe<Order, Receipt>;
```

The chained pipe is the pipe of all the stages declared in one call, so nothing about the spec changes: nodes run at the paths of the spec, every stage reads the state as in a flat pipe, the snapshot `version` is the same, and there is no limit of stages. A chain infers its Output from its last stage; when `typeNames.output` is set the pipe ends in `satisfies Pipe<Entry, Output>` (with the other type names imported), and without it the output stays inferred. A spec of 12 stages or fewer is still the single call `pipe<Entry, Output>(name)(...)`.

## Limits

- The spec is expected to be one `pipe.fromJSON` accepts (run `validateSpec` first); `toTypeScript` does not resolve the registry.
- A name with no entry in `options.imports` is a `TypeError` that names it; an `opaque` node (what `toJSON` writes for a TypeScript function) has no code and is a `TypeError` too.
- A `$literal` is a fresh object on every call, where `fromJSON` shares one.
- Every `use` declares `ctx`, so a run of the generated pipe records `ctx.trail` even when no function reads it.

## Equivalence test

`bun run test:codegen` generates the module of every golden spec (`tests/golden/specs`) and of the example specs (those of the `@esteira/core/spec` tests, one with every policy key, every operator of an expression, and one of 27 stages, written as a chain), type-checks them with the `tsc` of the repository, imports them and runs each next to the pipe `fromJSON` builds with the same registry, inputs and signals: output, status, waits, failure path, the calls the registry recorded and the path of every event must be the same.

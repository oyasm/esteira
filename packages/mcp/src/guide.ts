/**
 * The guide an AI reads before writing a spec: the shape of a spec, every node form, paths, expressions,
 * policies, the issue codes and the order to use the tools in. Every json block is a whole spec, and
 * guide.test.ts validates each one, so the guide cannot drift from validateSpec. Layer: mcp
 */

/** The authoring guide, in Markdown. */
export const GUIDE = `# Writing Esteira pipes as JSON

An Esteira pipe is a list of named steps. Each step adds its output to the state under its name, and every
later step can read it. A pipe written as JSON (a "spec") names functions that the project registered in
code; the spec itself holds no code.

## How to work

1. Call \`registry\` to see which functions, pipes, codecs and retry conditions the project registered. A spec
   can only name those. With no registry known, write the spec anyway: \`validate\` returns \`requiredNames\`,
   the names the project must register.
2. Write the spec and call \`validate\`. Each issue has a \`code\`, a \`pointer\` (JSON Pointer into the spec) and
   a \`message\`. Fix and validate again until \`valid\` is true.
3. Call \`draw\` to check the structure as a tree or a Mermaid diagram.
4. Deliver the spec as JSON (loaded with \`fromJSON(spec, registry)\` from \`@esteira/core/spec\`), or call \`to_typescript\` for a typed
   TypeScript declaration of the same pipe.
5. When the server was started with \`--allow-run\`: \`list\` the pipes of a module, \`run\` one with an input,
   \`resume\` a run that failed or is waiting, and read a \`snapshot\`.

## The spec

\`{ "name": string, "mode"?: "async" | "sync", "version"?: string, "input"?: name, "output"?: name, "stages": Stage[] }\`

\`input\` and \`output\` name Standard Schemas in \`registry.schemas\` (zod, valibot, arktype, ...): the input of a
run goes through the first before anything runs, its output through the second after the last stage. A value
a schema refuses fails the run with the error code \`"invalid-value"\`. Only the root spec takes them.

A stage is an object with **exactly one key**, the step name, whose value is a node; or a parallel group,
\`{ "parallel": { name: node, ... }, "concurrency"?: number, "settle"?: true, "needs"?: { branch: [branch, ...] } }\`.

\`\`\`json
{
	"name": "checkout",
	"stages": [
		{ "user": { "use": "findUser", "from": "$input.userId" } },
		{
			"parallel": {
				"profile": { "pipe": "enrich", "from": "$user" },
				"orders": {
					"use": "fetchOrders",
					"retry": { "times": 2, "delay": 200 },
					"timeout": 2000
				}
			},
			"concurrency": 2
		},
		{
			"review": {
				"when": { "lt": ["$profile.score", 50] },
				"run": { "use": "awaitReview" }
			}
		},
		{
			"payment": {
				"strategy": "$orders.method",
				"cases": {
					"pix": { "use": "payPix" },
					"card": { "use": "payCard", "undo": { "use": "refund" } }
				},
				"otherwise": { "use": "payLater" }
			}
		},
		{ "receipt": { "value": { "user": "$user.id", "payment": "$payment" } } }
	]
}
\`\`\`

Step names cannot be empty, contain \`/ : + ( )\`, start with \`$\` or \`~\`, or be \`input\`, \`parallel\`,
\`__proto__\`, \`constructor\` or \`prototype\`. A name is used once per pipe.

## Nodes

| Node | Form | Output in the state |
| --- | --- | --- |
| Function | \`{ "use": name, "from"?: template }\` | what the function returns |
| Value | \`{ "value": template }\` | the resolved template |
| Pipe | \`{ "pipe": name or inline spec, "from"?: template }\` | the output of that pipe |
| Conditional | \`{ "when": path or expression, "run": node }\` | the output of \`run\`, or undefined when skipped |
| Strategy | \`{ "strategy": path or expression, "cases": { key: node }, "otherwise"?: node }\` | the output of the chosen case |
| Map | \`{ "map": path or expression, "run": node, "concurrency"?, "settle"? }\` | the list of results |
| Wait | \`{ "wait": { "data"?: template, "validate"?: name, "deadline"?: ms } }\` | the payload of the signal |
| Sleep | \`{ "sleep": { "for": ms } }\` or \`{ "sleep": { "until": path or expression } }\` | the time it woke up (ms) |

- **Function.** Without \`from\` the function receives the whole state and the context; with \`from\` it
  receives the resolved value.
- **Pipe.** A name in \`registry.pipes\`, or a spec written inline (\`{ "name", "stages" }\`). Inside it,
  \`$input\` is what \`from\` gave and \`$parent\` is the state of the pipe around it.
- **Conditional.** The policy keys go on the node inside \`run\`. There is no \`then\` key.
- **Strategy.** The selector is read as a string and picks the case of that key. Add \`otherwise\` unless the
  cases cover every value.
- **Map.** \`run\` runs once per item. Inside \`run\`, \`$input\` is the item and \`$parent\` is the state around
  the map. With \`"settle": true\` each result is \`{ "ok": true, "value" }\` or \`{ "ok": false, "error" }\` and
  one failure does not stop the others.
- **Wait.** The run stops there (status \`suspended\`) until it is resumed with a signal for that step. The
  function named in \`validate\` receives the payload and returns the output, or throws to refuse it. A name
  that is not a function but a schema in \`registry.schemas\` checks the payload with that schema.
- **Sleep.** A durable sleep: the run suspends with the time it wakes up (\`until\` in its waits). Resumed from
  that time on, with no signal, it goes on; resumed before, it suspends again. A signal for that step wakes it
  early. \`until\` reads the state like a \`when\` and must give ms or a date.
- **Parallel group.** Every branch reads the state from before the group and adds its own key. With
  \`"settle": true\` each branch adds \`{ "ok", "value" }\` or \`{ "ok": false, "error" }\`.
- **Needs.** \`"needs": { "test": ["build"] }\` makes a branch wait for sibling branches. Inside it, \`$build\`
  (and the branches \`build\` itself needs) are readable. Names must be siblings, with no cycle. With
  \`"settle": true\`, a branch whose dependency failed is skipped and enters the state as
  \`{ "ok": false, "error" }\` with the error code \`"dependency"\`; the ancestors it reads (\`$build\`) are then
  outcomes (\`{ "ok", "value" }\`), so read them as \`$build.value\`. The example below has no \`settle\`, so \`$build\` is the output.

\`\`\`json
{
	"name": "ci",
	"stages": [
		{
			"parallel": {
				"build": { "use": "build", "from": "$input" },
				"lint": { "use": "lint", "from": "$input" },
				"test": { "use": "test", "from": "$build" }
			},
			"needs": { "test": ["build"] }
		}
	]
}
\`\`\`

\`\`\`json
{
	"name": "invoices",
	"stages": [
		{
			"sent": {
				"map": "$input.customers",
				"run": { "use": "sendInvoice", "from": "$input" },
				"concurrency": 4,
				"settle": true
			}
		},
		{ "report": { "value": { "results": "$sent" } } }
	]
}
\`\`\`

\`\`\`json
{
	"name": "refund",
	"stages": [
		{
			"approval": {
				"wait": {
					"data": { "order": "$input.orderId" },
					"validate": "decision",
					"deadline": 86400000
				}
			}
		},
		{
			"result": {
				"use": "refund",
				"from": { "order": "$input.orderId", "decision": "$approval" }
			}
		}
	]
}
\`\`\`

\`\`\`json
{
	"name": "report",
	"stages": [
		{ "tenant": { "use": "findTenant" } },
		{
			"rows": {
				"pipe": {
					"name": "load",
					"stages": [
						{ "raw": { "use": "loadRows", "from": "$input" } },
						{ "clean": { "use": "cleanRows", "from": "$raw" } }
					]
				},
				"from": "$input.range"
			}
		}
	]
}
\`\`\`

## Paths and templates

A string that starts with \`$\` is a path into the state: \`$input\` (the entry of the pipe), \`$input.id\`,
\`$user.address.0\`, \`$parent.tenant\`. A path may only name a step that ran **before** the node (a branch
of a parallel group cannot read its siblings). A missing field is undefined.

A template is any JSON value whose strings that start with \`$\` are replaced by what the path gives:
\`{ "id": "$user.id", "tags": ["$input.tag", "new"] }\`. To pass a string that starts with \`$\` as it is, write
\`{ "$literal": "$5.00" }\`. A value computed by an expression (see below) is \`{ "$expr": expression }\`, the whole value
of its key, at any depth: \`{ "label": { "$expr": { "coalesce": ["$input.label", "$next.label"] } }, "current":
{ "$expr": { "eq": ["$input.makeCurrent", true] } } }\`. It is computed when the node runs, never throws, and
passes undefined as undefined. Templates are \`from\`, \`value\` and the \`data\` of a wait.

## Expressions

\`when\`, \`strategy\` and \`map\` take a path or an expression, and a template takes one as \`{ "$expr": ... }\`. An
expression is a JSON tree:

- a path (\`"$total"\`), a number, a boolean, null, any other string, or \`{ "$literal": value }\`;
- \`{ "eq": [a, b] }\`, \`ne\`, \`lt\`, \`lte\`, \`gt\`, \`gte\` (two operands);
- \`{ "in": [item, listOrObject] }\`;
- \`{ "and": [a, b, ...] }\`, \`{ "or": [a, b, ...] }\`, \`{ "not": a }\`, \`{ "exists": "$path" }\`;
- \`{ "coalesce": [a, b, ...] }\`: the value of the first operand that is neither undefined nor null (a default:
  \`{ "coalesce": ["$input.label", "$version.label", "untitled"] }\`).

An expression never throws. \`eq\` is strict deep equality; the order operators compare two numbers or two
strings, and give false otherwise. Every operator gives a boolean except \`coalesce\`, which gives a value: in a
\`when\` it is read as truthy or falsy, in a \`strategy\` it selects the case by that value. The tool
\`parse_expr\` turns text such as \`$total > 100 && $user.vip\` or \`$order.method ?? $account.defaultMethod\` into
the tree (\`??\` next to \`&&\` or \`||\` needs parentheses).

## Policy

Keys a function, pipe or value node may carry next to its own:

| Key | Meaning |
| --- | --- |
| \`"retry": { "times": n, "delay"?: ms, "when"?: name, "until"?: path or expr }\` | n extra attempts; \`when\` names a condition in \`registry.retryWhen\`; \`until\` polls: an output for which it is falsy is retried, and the node fails with \`"unmet"\` when no attempt is left |
| \`"timeout": ms\` or \`{ "ms": n, "settle": true }\` | the attempt fails after that time |
| \`"codec": name\` | a codec in \`registry.codecs\` that makes the output plain data in snapshots |
| \`"snapshot": false\` | the output stays out of snapshots; the step runs again on resume |
| \`"capture": false\` | the values of the step stay out of events |
| \`"undo": { "use": name }\` | compensation: called with the output when the run fails later |
| \`"settle": true\` | on a function, pipe or when node: its outcome \`{ "ok": true, "value" }\` or \`{ "ok": false, "error" }\` enters the state and the run goes on (later steps read \`$name.ok\`); not with \`undo\` |

\`until\` reads only \`$output\`, the output of the attempt:

\`\`\`json
{
	"name": "export",
	"stages": [
		{ "job": { "use": "startExport", "from": "$input" } },
		{
			"status": {
				"use": "exportStatus",
				"from": "$job.id",
				"retry": { "times": 30, "delay": 2000, "until": { "eq": ["$output.state", "done"] } }
			}
		}
	]
}
\`\`\`

A value node takes only \`codec\`, \`snapshot\`, \`capture\` and \`undo\`. A map takes \`retry\`, \`timeout\` and
\`capture\` for the whole map; the policy of each item goes on its \`run\`.

## Sync pipes

\`"mode": "sync"\` makes a pipe that returns its output directly. It refuses \`timeout\`, \`retry.delay\`,
\`concurrency\` and async pipes mounted in it.

\`\`\`json
{
	"name": "totals",
	"mode": "sync",
	"stages": [
		{ "subtotal": { "use": "sum", "from": "$input.items" } },
		{ "total": { "value": { "subtotal": "$subtotal", "currency": "BRL" } } }
	]
}
\`\`\`

## Issue codes

| Code | Fix |
| --- | --- |
| \`invalid_shape\` | the value at the pointer has the wrong form: check the node table |
| \`invalid_name\`, \`reserved_name\`, \`duplicate_key\` | rename the step |
| \`unknown_function\`, \`unknown_pipe\`, \`unknown_codec\`, \`unknown_retry_when\`, \`unknown_schema\` | use a name the registry has, or ask for it to be registered |
| \`invalid_path\`, \`unknown_path\` | the path is malformed, or names a step that has not run at that point |
| \`invalid_expr\` | the expression is malformed, deeper than 32 levels or larger than 1000 nodes |
| \`invalid_policy\` | a policy key the node does not take, or a bad value |
| \`mode_mismatch\` | something async in a sync pipe |
| \`opaque_node\` | an \`opaque\` node (written by toJSON for inline code) cannot be loaded: replace it |

## Running

- A step may run more than once (a retry, or a resume after a crash): the functions must be idempotent.
- A run that fails or suspends leaves a snapshot. \`run\` and \`resume\` return its path as \`snapshot\`; pass it
  to \`resume\` (with \`signals\` for a wait, or \`rerun\` to run steps again) or to \`snapshot\` to read it.
- Steps restored from a snapshot are not run again.
- The registry is loaded when the server starts: after the project's registry changes, restart the server.
`;

# Security

## Reporting a vulnerability

Do not open a public issue for a security problem. Use the private vulnerability reporting of the repository (a security advisory at https://github.com/Hoyasumii/esteira/security/advisories/new). Include the version or commit, a minimal reproduction, and the impact you see. Expect an acknowledgement, a fix or a mitigation, and a note in the [CHANGELOG](CHANGELOG.md) when it is released.

Supported versions: only the latest 0.x. The API is still in testing and changes between 0.x versions.

## What the library guarantees

- **No `eval`, no dynamic code.** The core has no runtime dependencies and never evaluates strings as code. A JSON spec only names functions that **you** registered (`registry.functions`, `pipes`, `codecs`, `retryWhen`); a spec cannot reach anything that is not in the registry.
- **Expressions are total and bounded.** The `when` and `strategy` expressions of a spec are a JSON tree (or text read by `parseExpr`) with a closed set of operators. An expression never throws, a missing path is `undefined`, and it is limited to 32 levels and 1000 nodes; a bigger one is an `invalid_expr` issue.
- **Specs are validated before they run.** `fromJSON` and `validateSpec` reject unregistered names, paths to steps that do not exist at that point and repeated keys, with a list of issues. Path segments named `__proto__`, `constructor` or `prototype` are not valid step names.
- **Values are not captured by default.** No event carries an input or an output unless a run (or the durable engine) is given `capture`, and then only after your `redact`. Errors cross the ports as `{ name, code?, message }`, never as objects. `@esteira/otel` never puts a value, or an error message, in a span.
- **Errors of yours are not rewritten.** They rise unwrapped, so nothing of the library is mixed into them.

## What it does not guarantee: your part

- **Snapshots hold step outputs in clear text, even with `capture` off.** `capture` governs events only. A snapshot is stored by you (and the durable `RunStore` keeps it in the `RunRecord`). Mask or drop sensitive fields with `encode` (and `decode`) on the step, or keep a step out of the snapshot with `snapshot: false` (it then runs again on resume). The input of the run is stored too: do not put secrets in the input; fetch them in a step instead.
- **`capture` and `redact`:** values kept by `monitor()` are held by reference in memory; the `EventStore` stores what an observer would see. Redact before enabling capture where events are stored or shown.
- **Registered functions are your code.** A spec chooses which of them run and with which data; it is only as trusted as its source. Treat a spec from an untrusted editor or user as untrusted input: validate it, and register only functions that are safe to call with arbitrary data from the state.
- **`@esteira/http` has no authentication or authorization.** Put yours in front. The body is limited (`maxBodyBytes`, 1 MiB by default), but any client that can reach the endpoint can start, signal, retry or cancel runs. Wait tokens are random and are a capability: treat them as secrets.
- **`@esteira/mcp` with `--allow-run` runs your code for an AI.** Its `list`, `run`, `resume` and `snapshot` tools import modules of the project and run its pipes, with their side effects, in a child process. Paths are kept inside the project directory, but that is not a sandbox. Without the flag (the default) the server reads and runs nothing of the project, except the module given to `--registry`, imported once when it starts.
- **At-least-once.** A step can run twice; guard effects with an idempotency key.
- **`ctx.signal` is cooperative.** A step that ignores it keeps running after a timeout or a cancel.

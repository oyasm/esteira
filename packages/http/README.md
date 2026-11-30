# @esteira/http

The HTTP binding of an [Esteira](../../README.md) durable engine (`@esteira/core/durable`): `fetchHandler` serves an engine, `httpTransport` is the `Transport` that talks to it. Install: `npm install @esteira/http`; peer of `@esteira/core`. Standard Web APIs only (`Request`, `Response`, `fetch`, streams).

## Server

```ts
import { createEngine } from "@esteira/core/durable";
import { fetchHandler } from "@esteira/http";

const engine = createEngine({ pipes: { refunds }, store, events, scheduler });

Bun.serve({ fetch: fetchHandler(engine, { basePath: "/esteira" }) });
```

`fetchHandler(engine, options?)` is `(req: Request) => Promise<Response>`, so anything that takes a fetch handler can mount it: Bun, Deno, Cloudflare Workers, and frameworks such as Hono (`app.mount("/esteira", handler)`) or Elysia. On Node, use an adapter that turns `http.IncomingMessage` into a `Request` (or a framework that does).

Options: `basePath` (default `""`), `maxBodyBytes` (default 1 MiB, bigger is `413`), `heartbeatMs` (default 15000).

- `POST {base}/commands`: body is a `Command` as JSON (`start`, `signal`, `retry`, `cancel`, `get`, `list`, `history`, `describe`, `spec`); the answer is the `Reply` of `engine.handle`.
- `GET {base}/events?runId=&pipe=`: `text/event-stream` of the events `engine.subscribe` delivers (one `data:` line of JSON each), a `: heartbeat` comment every 15 s, closed when the request aborts.

| Reply                                      | Status |
| ------------------------------------------ | ------ |
| not an error                               | 200    |
| `conflict`, `details.reason` `"missing"`   | 404    |
| `conflict`, `"revision"` or `"status"`     | 409    |
| `snapshot-mismatch`                        | 422    |
| `details.phase` `"signal"` or `"snapshot"`  | 422    |
| `invalid-spec`, `TypeError` (unknown pipe) | 400    |
| invalid body (not JSON, not a command)     | 400    |
| body over `maxBodyBytes`                   | 413    |
| anything else                              | 500    |

Errors are plain `{ name, code?, message, details? }`; stack traces are never sent.

## Client

```ts
import { httpTransport } from "@esteira/http";

const transport = httpTransport("https://api.example.com/esteira", {
	headers: { authorization: `Bearer ${token}` },
});
const reply = await transport.request({
	type: "start",
	pipe: "refunds",
	input: { orderId: "o1" },
});
const stop = transport.subscribe({ runId: "r1" }, (event) =>
	console.log(event.type),
);
```

`request` never rejects: a network failure is a reply of type `"error"` (`name: "FetchError"`). `subscribe` reads the stream with `fetch` (no `EventSource`, so it works in Bun and Node), reconnects with backoff (`backoff: { initialMs, maxMs }`) and returns the function that stops it. Events recorded while the connection was down are not replayed: read them with a `history` command, passing the count you already have.

## Security

There is no authentication or authorization here, and no CORS. The host puts them in front of the handler (a reverse proxy, or a wrapper that checks the request and then calls the handler) and gives the transport the matching `headers`. Anyone who can reach `/commands` can start, signal, retry and cancel runs, so never expose it unauthenticated.

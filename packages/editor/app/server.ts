/**
 * The example server: the editor app at / and its API (engine, commands, events, pipes) under /api, over an
 * in-memory engine. Run with `bun run editor:dev`. Layer: editor (example)
 */
import { createApi } from "./api";
import html from "./index.html";

const server = Bun.serve({
	port: Number(Bun.env.PORT ?? 3000),
	routes: { "/": html, "/api/*": createApi() },
});
console.log(`esteira editor on ${server.url}`);

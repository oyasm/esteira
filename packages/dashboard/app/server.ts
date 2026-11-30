/**
 * The standalone dashboard: an in-memory engine with three example pipes, its HTTP binding under /api and the
 * React app at /. Run with `bun run dashboard:dev`. Layer: dashboard (app)
 */
import { createEngine } from "@esteira/core/durable";
import { memoryEvents, memoryStore } from "@esteira/core/testing";
import { fetchHandler } from "@esteira/http";
import html from "./index.html";
import { booking, refund, thumbnails } from "./pipes";
import { seed } from "./seed";

const engine = createEngine({
	pipes: { refund, thumbnails, booking },
	store: memoryStore(),
	events: memoryEvents(),
});
await seed(engine);

const api = fetchHandler(engine, { basePath: "/api" });

const server = Bun.serve({
	port: Number(Bun.env.PORT ?? 3000),
	routes: {
		"/": html,
		"/api/*": api,
	},
});
console.log(`esteira dashboard on ${server.url}`);

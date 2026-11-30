/**
 * The HTTP side of the example app: @esteira/http under /api over the in-memory host, plus POST /api/pipes,
 * which registers the pipe of a JSON spec built with pipe.fromJSON over the example registry (an invalid
 * spec is answered 422 with its issues). Layer: editor (example)
 */
import { pipe } from "@esteira/core";
import { validateSpec } from "@esteira/core/spec";
import { fetchHandler } from "@esteira/http";
import { isPipeSpec } from "@esteira/ui-model";
import { createHost } from "./host";
import { registry } from "./registry";

const reply = (status: number, body: unknown) =>
	Response.json(body, { status });

/** The handler of every /api route: a fetch function to give to Bun.serve. */
export function createApi(): (req: Request) => Promise<Response> {
	const host = createHost();
	const commands = fetchHandler(host.engine, { basePath: "/api" });

	async function register(req: Request): Promise<Response> {
		const body: unknown = await req.json().catch(() => undefined);
		const issues = validateSpec(body, registry);
		if (issues.length > 0 || !isPipeSpec(body)) return reply(422, { issues });
		host.register(pipe.fromJSON(body, registry));
		return reply(200, { name: body.name });
	}

	return (req) => {
		if (new URL(req.url).pathname !== "/api/pipes") return commands(req);
		if (req.method !== "POST") return Promise.resolve(reply(405, {}));
		return register(req);
	};
}

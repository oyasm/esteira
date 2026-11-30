import { afterEach, describe, expect, test } from "bun:test";
import { context, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
	BasicTracerProvider,
	InMemorySpanExporter,
	type ReadableSpan,
	SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { pipe } from "@esteira/core";
import { ESTEIRA_TRACER_NAME, otelObserver, otelTracing } from "./index";

function setup() {
	const exporter = new InMemorySpanExporter();
	const provider = new BasicTracerProvider({
		spanProcessors: [new SimpleSpanProcessor(exporter)],
	});
	return {
		exporter,
		provider,
		observer: otelObserver(provider.getTracer("test")),
	};
}

/** "name < parent name" for every span, sorted. */
function tree(spans: readonly ReadableSpan[]): string[] {
	const names = new Map(spans.map((s) => [s.spanContext().spanId, s.name]));
	return spans
		.map((s) => {
			const parent = s.parentSpanContext?.spanId;
			return parent ? `${s.name} < ${names.get(parent) ?? "?"}` : s.name;
		})
		.sort();
}

const byName = (spans: readonly ReadableSpan[], name: string) => {
	const found = spans.find((s) => s.name === name);
	if (!found) throw new Error(`no span named ${name}`);
	return found;
};

const SECRETS = ["secret-input-7", "secret-output-9", "secret-message-3"];

type User = { id: string; token: string };
const enrich = pipe<User, { score: number }, { user: User }>("enrich")(
	{ raw: (s) => ({ n: s.input.id.length }) },
	{ profile: (s) => ({ score: s.raw.n }) },
);
const pay = pipe<{ method: string }, { ok: boolean }>("pay")(
	{ auth: () => true },
	{ capture: (s) => ({ ok: s.auth }) },
);

function checkout() {
	return pipe<{ userId: string }, { id: string }>("checkout")(
		{ user: (s) => ({ id: s.input.userId, token: "secret-output-9" }) },
		{
			parallel: {
				profile: { pipe: enrich, from: (s) => s.user },
				orders: async () => ({ method: "card" }),
			},
			concurrency: 2,
		},
		{ review: { when: (s) => s.profile.score < 50, run: async () => 1 } },
		{
			payment: {
				strategy: (s) => s.orders.method,
				otherwise: async () => ({ ok: false }),
				cases: {
					pix: async () => ({ ok: true }),
					card: { run: { pipe: pay, from: (s) => s.orders } },
				},
			},
		},
		{ receipt: (s) => ({ id: s.user.id }) },
	);
}

describe("otelObserver", () => {
	afterEach(() => {
		context.disable();
		trace.disable();
	});

	test("one span per node, nested as the pipe is", async () => {
		const { exporter, observer } = setup();
		await checkout().run({ userId: "u1" }, { observers: [observer] });
		expect(tree(exporter.getFinishedSpans())).toEqual([
			"parallel (profile+orders) < pipe checkout",
			"pipe checkout",
			"pipe profile < parallel (profile+orders)",
			"step orders < parallel (profile+orders)",
			"step payment:card < strategy payment",
			"step payment:card/auth < step payment:card",
			"step payment:card/capture < step payment:card",
			"step profile/profile < pipe profile",
			"step profile/raw < pipe profile",
			"step receipt < pipe checkout",
			"step user < pipe checkout",
			"strategy payment < pipe checkout",
			"when review < pipe checkout",
		]);
	});

	test("a single trace id per run", async () => {
		const { exporter, observer } = setup();
		await checkout().run({ userId: "u1" }, { observers: [observer] });
		const ids = new Set(
			exporter.getFinishedSpans().map((s) => s.spanContext().traceId),
		);
		expect(ids.size).toBe(1);
	});

	test("attributes: esteira.pipe, esteira.path, esteira.kind, esteira.attempt, esteira.outcome, esteira.choice", async () => {
		const { exporter, observer } = setup();
		await checkout().run({ userId: "u1" }, { observers: [observer] });
		const spans = exporter.getFinishedSpans();
		expect(byName(spans, "strategy payment").attributes).toEqual({
			"esteira.pipe": "checkout",
			"esteira.path": "payment",
			"esteira.kind": "strategy",
			"esteira.attempt": 1,
			"esteira.outcome": "ok",
			"esteira.choice": "card",
		});
		expect(byName(spans, "pipe checkout").attributes).toMatchObject({
			"esteira.pipe": "checkout",
			"esteira.resumed": false,
			"esteira.outcome": "ok",
		});
		expect(byName(spans, "step user").status.code).toBe(SpanStatusCode.UNSET);
	});

	test("unchosen strategy cases make no span", async () => {
		const { exporter, observer } = setup();
		await checkout().run({ userId: "u1" }, { observers: [observer] });
		const names = exporter.getFinishedSpans().map((s) => s.name);
		expect(names.some((n) => n.includes("payment:pix"))).toBe(false);
	});

	test("a failure sets status ERROR with the error name and esteira.error.name", async () => {
		class PaymentDeclined extends Error {
			override readonly name = "PaymentDeclined";
		}
		const { exporter, observer } = setup();
		const p = pipe<number, number>("boom")({
			a: () => {
				throw new PaymentDeclined("secret-message-3");
			},
		});
		await expect(p.run(1, { observers: [observer] })).rejects.toThrow();
		const spans = exporter.getFinishedSpans();
		const a = byName(spans, "step a");
		expect(a.status).toEqual({
			code: SpanStatusCode.ERROR,
			message: "PaymentDeclined",
		});
		expect(a.attributes["esteira.outcome"]).toBe("error");
		expect(a.attributes["esteira.error.name"]).toBe("PaymentDeclined");
		const run = byName(spans, "pipe boom");
		expect(run.status.code).toBe(SpanStatusCode.ERROR);
		expect(run.attributes["esteira.outcome"]).toBe("error");
	});

	test("a timeout sets outcome timeout and status ERROR with the error name", async () => {
		const { exporter, observer } = setup();
		const p = pipe<number, number>("slow")({
			a: {
				run: (_s, ctx) =>
					new Promise<number>((_, reject) => {
						ctx.signal.addEventListener("abort", () =>
							reject(ctx.signal.reason),
						);
					}),
				timeout: 10,
			},
		});
		await expect(p.run(1, { observers: [observer] })).rejects.toThrow();
		const a = byName(exporter.getFinishedSpans(), "step a");
		expect(a.attributes["esteira.outcome"]).toBe("timeout");
		expect(a.status).toEqual({
			code: SpanStatusCode.ERROR,
			message: "EsteiraError:timeout",
		});
	});

	test("retries keep one span per node, with retry events and the final attempt", async () => {
		const { exporter, observer } = setup();
		let calls = 0;
		const p = pipe<number, number>("flaky")({
			a: {
				run: () => {
					calls++;
					if (calls < 3) throw new RangeError("secret-message-3");
					return 1;
				},
				retry: { times: 2, delay: 0 },
			},
		});
		await p.run(1, { observers: [observer] });
		const spans = exporter.getFinishedSpans();
		expect(spans.filter((s) => s.name === "step a")).toHaveLength(1);
		const a = byName(spans, "step a");
		expect(a.attributes["esteira.attempt"]).toBe(3);
		expect(a.attributes["esteira.outcome"]).toBe("ok");
		expect(a.events.map((e) => e.name)).toEqual(["retry", "retry"]);
		expect(a.events[0]?.attributes).toEqual({
			"esteira.attempt": 1,
			"esteira.delay": 0,
			"esteira.error.name": "RangeError",
		});
	});

	test("aborted siblings end with outcome aborted", async () => {
		const { exporter, observer } = setup();
		const p = pipe<number, number>("race")(
			{
				parallel: {
					bad: async () => {
						throw new Error("secret-message-3");
					},
					slow: (_s, ctx) =>
						new Promise<number>((_, reject) => {
							ctx.signal.addEventListener("abort", () =>
								reject(ctx.signal.reason),
							);
						}),
				},
			},
			{ done: () => 1 },
		);
		await expect(p.run(1, { observers: [observer] })).rejects.toThrow();
		const spans = exporter.getFinishedSpans();
		expect(byName(spans, "step slow").attributes["esteira.outcome"]).toBe(
			"aborted",
		);
		expect(byName(spans, "step slow").status.code).toBe(SpanStatusCode.UNSET);
		expect(byName(spans, "step bad").attributes["esteira.outcome"]).toBe(
			"error",
		);
	});

	test("skipped nodes make no span; restored nodes make zero-length spans on resume", async () => {
		const { exporter, observer } = setup();
		let fail = true;
		const p = pipe<number, number>("resumable")(
			{ a: (s) => s.input + 1 },
			{ b: (s) => s.a + 1 },
			{
				c: (s) => {
					if (fail) throw new Error("secret-message-3");
					return s.b + 1;
				},
			},
		);
		let snapshot: unknown;
		try {
			await p.run(1, { onSnapshot: () => {} });
		} catch (error) {
			const { failureOf } = await import("@esteira/core");
			snapshot = failureOf(error)?.snapshot;
		}
		// onSnapshot without a store: the failure carries the snapshot.
		expect(snapshot).toBeDefined();
		fail = false;
		await p.resume(snapshot as never, { observers: [observer] });
		const spans = exporter.getFinishedSpans();
		const a = byName(spans, "step a");
		expect(a.attributes["esteira.outcome"]).toBe("restored");
		expect(a.attributes["esteira.attempt"]).toBe(0);
		expect(a.attributes["esteira.kind"]).toBe("step");
		// Zero length: nothing ran, the span opens and closes at once.
		expect(a.duration[0]).toBe(0);
		expect(a.duration[1]).toBeLessThan(5_000_000);
		expect(byName(spans, "step b").attributes["esteira.outcome"]).toBe(
			"restored",
		);
		expect(byName(spans, "step c").attributes["esteira.outcome"]).toBe("ok");
		expect(byName(spans, "pipe resumable").attributes["esteira.resumed"]).toBe(
			true,
		);
		expect(tree(spans)).toContain("step a < pipe resumable");
	});

	test("no value appears in any span, even with capture on", async () => {
		const { exporter, observer } = setup();
		const p = pipe<{ secret: string }, string>("leaky")(
			{ a: (s) => ({ out: "secret-output-9", in: s.input.secret }) },
			{
				b: () => {
					throw new TypeError("secret-message-3");
				},
			},
		);
		await expect(
			p.run(
				{ secret: "secret-input-7" },
				{ observers: [observer], capture: true },
			),
		).rejects.toThrow();
		const spans = exporter.getFinishedSpans();
		expect(spans.length).toBe(3);
		const dump = JSON.stringify(
			spans.map((s) => [s.name, s.attributes, s.status, s.events, s.links]),
		);
		for (const secret of SECRETS) expect(dump).not.toContain(secret);
		expect(dump).toContain("TypeError");
		for (const s of spans)
			for (const key of Object.keys(s.attributes))
				expect(key.startsWith("esteira.")).toBe(true);
	});

	test("the run span is a child of the active span with a context manager", async () => {
		const { exporter, provider, observer } = setup();
		const manager = new AsyncLocalStorageContextManager().enable();
		context.setGlobalContextManager(manager);
		const http = provider.getTracer("http").startSpan("POST /checkout");
		await context.with(trace.setSpan(context.active(), http), () =>
			checkout().run({ userId: "u1" }, { observers: [observer] }),
		);
		http.end();
		const spans = exporter.getFinishedSpans();
		expect(tree(spans)).toContain("pipe checkout < POST /checkout");
		expect(new Set(spans.map((s) => s.spanContext().traceId)).size).toBe(1);
	});

	test('the default tracer is trace.getTracer("@esteira/otel")', async () => {
		const exporter = new InMemorySpanExporter();
		trace.setGlobalTracerProvider(
			new BasicTracerProvider({
				spanProcessors: [new SimpleSpanProcessor(exporter)],
			}),
		);
		const p = pipe<number, number>("default")({ a: (s) => s.input });
		await p.run(1, { observers: [otelObserver()] });
		const spans = exporter.getFinishedSpans();
		expect(spans).toHaveLength(2);
		for (const s of spans)
			expect(s.instrumentationScope.name).toBe(ESTEIRA_TRACER_NAME);
		expect(ESTEIRA_TRACER_NAME).toBe("@esteira/otel");
	});

	test("concurrent runs do not mix spans", async () => {
		const { exporter, observer } = setup();
		const p = pipe<number, number>("twice")(
			{
				a: async (s) => {
					await Promise.resolve();
					return s.input;
				},
			},
			{
				b: async (s) => {
					await new Promise((r) => setTimeout(r, 5));
					return s.a;
				},
			},
		);
		await Promise.all([
			p.run(1, { observers: [observer] }),
			p.run(2, { observers: [observer] }),
		]);
		const spans = exporter.getFinishedSpans();
		expect(spans).toHaveLength(6);
		const traces = new Map<string, string[]>();
		for (const s of spans) {
			const id = s.spanContext().traceId;
			traces.set(id, [...(traces.get(id) ?? []), s.name]);
		}
		expect(traces.size).toBe(2);
		for (const names of traces.values())
			expect(names.sort()).toEqual(["pipe twice", "step a", "step b"]);
	});

	test("map items get a span each, under the map span, which carries esteira.items", async () => {
		const { exporter, observer } = setup();
		const line = pipe<number, number>("line")({ x: (s) => s.input * 2 });
		const p = pipe<number[]>("fan")({
			items: { map: (s) => s.input, run: line },
		});
		await p.run([1, 2], { observers: [observer] });
		const spans = exporter.getFinishedSpans();
		expect(tree(spans)).toEqual([
			"map items < pipe fan",
			"pipe fan",
			"pipe items/~0 < map items",
			"pipe items/~1 < map items",
			"step items/~0/x < pipe items/~0",
			"step items/~1/x < pipe items/~1",
		]);
		expect(byName(spans, "map items").attributes["esteira.items"]).toBe(2);
	});

	test("a suspended run ends its spans with outcome suspended and no error status", async () => {
		const { exporter, observer } = setup();
		const p = pipe<number>("approve")(
			{ a: (s) => s.input },
			{ approval: { wait: {} } },
		);
		await p.run(1, { observers: [observer] }).catch(() => {});
		const spans = exporter.getFinishedSpans();
		expect(tree(spans)).toEqual([
			"pipe approve",
			"step a < pipe approve",
			"wait approval < pipe approve",
		]);
		for (const name of ["pipe approve", "wait approval"]) {
			const span = byName(spans, name);
			expect(span.attributes["esteira.outcome"]).toBe("suspended");
			expect(span.status.code).toBe(SpanStatusCode.UNSET);
		}
	});

	test("a compensated run gets an undo span per undo under the run span, with its outcome", async () => {
		const { exporter, observer } = setup();
		const p = pipe<number>("saga")(
			{ a: { run: (s) => s.input, undo: () => undefined } },
			{
				b: {
					run: () => 2,
					undo: () => {
						throw new TypeError("secret-message-3");
					},
				},
			},
			{
				c: () => {
					throw new Error("ship");
				},
			},
		);
		await p.run(1, { observers: [observer] }).catch(() => {});
		const spans = exporter.getFinishedSpans();
		expect(tree(spans)).toEqual([
			"pipe saga",
			"step a < pipe saga",
			"step b < pipe saga",
			"step c < pipe saga",
			"undo a < pipe saga",
			"undo b < pipe saga",
		]);
		const undone = byName(spans, "undo a");
		expect(undone.attributes["esteira.outcome"]).toBe("undone");
		expect(undone.status.code).toBe(SpanStatusCode.UNSET);
		const failed = byName(spans, "undo b");
		expect(failed.attributes["esteira.outcome"]).toBe("error");
		expect(failed.attributes["esteira.error.name"]).toBe("TypeError");
		expect(failed.status.code).toBe(SpanStatusCode.ERROR);
		expect(JSON.stringify(failed.attributes)).not.toContain("secret");
	});

	test("an undo span has the duration of the undo", async () => {
		const { exporter, observer } = setup();
		const p = pipe<number>("saga")(
			{
				a: {
					run: (s) => s.input,
					undo: () => new Promise<void>((r) => setTimeout(r, 30)),
				},
			},
			{
				b: () => {
					throw new Error("x");
				},
			},
		);
		await p.run(1, { observers: [observer] }).catch(() => {});
		const undo = byName(exporter.getFinishedSpans(), "undo a");
		const [s, n] = undo.duration;
		expect(s * 1000 + n / 1e6).toBeGreaterThanOrEqual(20);
	});

	test("the undos of pipe.cancel appear under a resumed run span", async () => {
		const { exporter, observer } = setup();
		const p = pipe<number>("book")(
			{ a: { run: (s) => s.input, undo: () => undefined } },
			{ approval: { wait: {} } },
		);
		const outcome = await p.start(1);
		if (outcome.status !== "suspended") throw new Error("expected suspended");
		await p.cancel(outcome.snapshot, { observers: [observer] });
		const spans = exporter.getFinishedSpans();
		expect(tree(spans)).toEqual(["pipe book", "undo a < pipe book"]);
		expect(byName(spans, "pipe book").attributes["esteira.resumed"]).toBe(true);
	});

	test("an observer fed a broken sequence never throws", () => {
		const { observer } = setup();
		expect(() =>
			observer({
				type: "node:end",
				runId: "nope",
				path: "x",
				status: "ok",
				attempt: 1,
				duration: 0,
				at: 0,
			}),
		).not.toThrow();
	});
});

describe("otelTracing", () => {
	afterEach(() => {
		context.disable();
		trace.disable();
	});

	test("a span created inside a step is a child of the node span", async () => {
		context.setGlobalContextManager(
			new AsyncLocalStorageContextManager().enable(),
		);
		const exporter = new InMemorySpanExporter();
		const provider = new BasicTracerProvider({
			spanProcessors: [new SimpleSpanProcessor(exporter)],
		});
		const tracer = provider.getTracer("test");
		const p = pipe<number, number>("traced")(
			{
				a: async () => {
					await Promise.resolve();
					tracer.startSpan("inside a").end();
					return 1;
				},
			},
			{
				parallel: {
					b: () => {
						tracer.startSpan("inside b").end();
						return 2;
					},
				},
			},
			{ done: () => 1 },
		);
		await p.run(1, otelTracing(tracer));
		expect(tree(exporter.getFinishedSpans())).toEqual(
			expect.arrayContaining([
				"inside a < step a",
				"inside b < step b",
				"step b < parallel (b)",
			]),
		);
	});

	test("without a context manager the run still works and spans nest as before", async () => {
		const exporter = new InMemorySpanExporter();
		const provider = new BasicTracerProvider({
			spanProcessors: [new SimpleSpanProcessor(exporter)],
		});
		const p = pipe<number, number>("plain")({ a: () => 1 });
		expect(await p.run(1, otelTracing(provider.getTracer("test")))).toBe(1);
		expect(tree(exporter.getFinishedSpans())).toContain("step a < pipe plain");
	});
});

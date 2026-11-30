/**
 * Composition root: wires the use cases of every layer into the pipe factory. declare cannot import exec,
 * persist, spec or observe, so the outermost module does it, without module state: `pipe` is built here by
 * createPipeFactory(useCases) and every pipe it declares carries those use cases. index.ts and the test
 * helpers import `pipe` from here, so a bundler that drops unused modules cannot leave it unconfigured.
 * Layer: composition (unrestricted).
 */
import { createPipeFactory, type PipeUseCases } from "./declare/pipe";
import { execute } from "./exec/driver-async";
import { executeSync } from "./exec/driver-sync";
import { makePrepare } from "./exec/prepare";
import { createSink } from "./observe/events";
import { createCancel } from "./persist/cancel";
import { createResume } from "./persist/resume";
import { createCheckpoint } from "./persist/snapshot";
import { createSuspend } from "./persist/suspend";
import { fromJSON } from "./spec/build";
import { toJSON } from "./spec/serialize";

/** @internal Builds the hooks of a run (sink and checkpoint included): run, runFrom, resume and the test walker use it. */
export const prepare = makePrepare(createSink, createCheckpoint, createSuspend);

/** @internal The use cases every pipe of `pipe` runs with. */
export const useCases: PipeUseCases = {
	execute,
	executeSync,
	prepare,
	resume: createResume(prepare),
	cancel: createCancel(prepare),
	toJSON,
	fromJSON,
};

/**
 * Declares a pipe of named steps: pipe<Entry, Output, Parent>(name)(stage1, ..., stage12). Each stage is a
 * record with one key (the step name, also its key in the state) or { parallel: {...}, concurrency }.
 * A node is a function `(state, ctx) => output`, a pipe, { pipe, from }, { run, ...policy },
 * { when, run, ...policy } or { strategy, cases, otherwise }. pipe.sync declares a pipe whose run returns
 * the output directly; pipe.fromJSON builds one from a JSON spec.
 * @throws EsteiraError "declaration" (details.code says why) when the declaration cannot run: a repeated
 * or reserved name, a malformed node or option, an async node in a sync pipe.
 * @example
 * const checkout = pipe<{ userId: string }, Receipt>("checkout")(
 *   { user: (s) => findUser(s.input.userId) },
 *   { parallel: { profile: (s) => loadProfile(s.user), orders: (s) => loadOrders(s.user) } },
 *   { payment: { strategy: (s) => s.orders.method, cases: { pix: payPix, card: { run: payCard, retry: { times: 2 } } } } },
 *   { receipt: { when: (s) => s.payment.ok, run: (s) => issueReceipt(s.payment) } },
 * );
 * const receipt = await checkout.run({ userId: "u1" });
 */
export const pipe = createPipeFactory(useCases);

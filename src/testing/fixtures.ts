/**
 * Fixtures for the tests of this library only (not exported by esteira/testing): the description of the
 * reference checkout pipe and of a small order pipe, the run views the monitor would build for them, and
 * makeCheckout(deps), the real checkout pipe with injectable functions.
 */

import { pipe } from "../declare/pipe";
import type { Description } from "../domain/node";
import type { MonitorNode, RunView } from "../observe/monitor";
import type { NodeKind, NodeStatus } from "../types";

export class CardDeclined extends Error {
	override name = "CardDeclined";
}

function d(
	name: string,
	kind: NodeKind,
	path: string,
	children: Description[] = [],
	extra: Partial<Description> = {},
): Description {
	return { name, kind, path, mode: "async", ...extra, children };
}

/** describe() of the checkout pipe (see makeCheckout in src/checkout.fixtures.ts), written by hand. */
export const checkoutDescription: Description = d("checkout", "pipe", "", [
	d("user", "step", "user"),
	d(
		"(profile+orders)",
		"parallel",
		"(profile+orders)",
		[
			d(
				"profile",
				"pipe",
				"profile",
				[
					d("raw", "step", "profile/raw"),
					d("profile", "step", "profile/profile"),
				],
				{ pipe: "enrich" },
			),
			d("orders", "step", "orders"),
		],
		{ policy: { concurrency: 2 } },
	),
	d("review", "when", "review", [d("review", "step", "review")]),
	d(
		"payment",
		"strategy",
		"payment",
		[
			d("pix", "step", "payment:pix"),
			d(
				"card",
				"step",
				"payment:card",
				[
					d(
						"card",
						"pipe",
						"payment:card",
						[
							d("auth", "step", "payment:card/auth"),
							d("capture", "step", "payment:card/capture"),
						],
						{ pipe: "pay" },
					),
				],
				{ policy: { retry: 3, timeout: 2000 } },
			),
		],
		{ cases: ["pix", "card"] },
	),
	d("receipt", "step", "receipt"),
]);

/** describe() of a small pipe: a step, a strategy with two cases and a `when`. */
export const orderDescription: Description = d("order", "pipe", "", [
	d("load", "step", "load"),
	d(
		"pay",
		"strategy",
		"pay",
		[d("pix", "step", "pay:pix"), d("card", "step", "pay:card")],
		{ cases: ["pix", "card"] },
	),
	d("notify", "when", "notify", [d("notify", "step", "notify")]),
]);

function node(
	path: string,
	name: string,
	kind: NodeKind,
	status: NodeStatus,
	extra: Partial<MonitorNode> = {},
	children: MonitorNode[] = [],
): MonitorNode {
	return {
		path,
		name,
		kind,
		mode: "async",
		status,
		attempts: status === "pending" || status === "skipped" ? 0 : 1,
		...extra,
		children,
	};
}

/** The checkout run that failed at the card: capture threw CardDeclined on the 3 attempts. */
export const checkoutFailedRun: RunView = (() => {
	const error = new CardDeclined("insufficient funds");
	const root = node(
		"",
		"checkout",
		"pipe",
		"error",
		{ duration: 1234, error },
		[
			node("user", "user", "step", "ok", { duration: 12 }),
			node(
				"(profile+orders)",
				"(profile+orders)",
				"parallel",
				"ok",
				{ duration: 230 },
				[
					node("profile", "profile", "pipe", "ok", { duration: 230 }, [
						node("profile/raw", "raw", "step", "ok", { duration: 180 }),
						node("profile/profile", "profile", "step", "ok", { duration: 50 }),
					]),
					node("orders", "orders", "step", "ok", { duration: 95 }),
				],
			),
			node("review", "review", "when", "skipped", { duration: 0 }),
			node(
				"payment",
				"payment",
				"strategy",
				"error",
				{ duration: 910, choice: "card", cases: ["pix", "card"] },
				[
					node("payment:pix", "pix", "step", "skipped", { duration: 0 }),
					node(
						"payment:card",
						"card",
						"step",
						"error",
						{ duration: 905, attempts: 3, error },
						[
							node("payment:card/auth", "auth", "step", "ok", {
								duration: 100,
							}),
							node("payment:card/capture", "capture", "step", "error", {
								duration: 200,
								error,
							}),
						],
					),
				],
			),
			node("receipt", "receipt", "step", "pending"),
		],
	);
	return {
		runId: "run-1",
		pipe: "checkout",
		mode: "async",
		status: "error",
		resumed: false,
		startedAt: 1000,
		endedAt: 2234,
		duration: 1234,
		root,
		error,
		failedAt: "payment:card/capture",
		current: [],
	};
})();

/** The order run that finished ok: pix chosen, card and notify skipped. */
export const orderOkRun: RunView = {
	runId: "run-2",
	pipe: "order",
	mode: "async",
	status: "ok",
	resumed: false,
	startedAt: 0,
	endedAt: 40,
	duration: 40,
	root: node("", "order", "pipe", "ok", { duration: 40 }, [
		node("load", "load", "step", "ok", { duration: 10 }),
		node(
			"pay",
			"pay",
			"strategy",
			"ok",
			{ duration: 25, choice: "pix", cases: ["pix", "card"] },
			[
				node("pay:pix", "pix", "step", "ok", { duration: 24 }),
				node("pay:card", "card", "step", "skipped", { duration: 0 }),
			],
		),
		node("notify", "notify", "when", "skipped", { duration: 0 }),
	]),
	current: [],
};

export interface User {
	id: string;
	tenant: string;
	cardNumber: string;
}
export interface Orders {
	method: "pix" | "card";
	total: number;
}
export interface Profile {
	score: number;
}
export interface Payment {
	id: string;
	via: "pix" | "card";
}

type Maybe<T> = T | Promise<T>;

/** The functions of the checkout pipe; each one has a default that answers at once. */
export interface CheckoutDeps {
	findUser?: (id: string) => Maybe<User>;
	raw?: (user: User, tenant: string) => Maybe<{ score: number }>;
	fetchOrders?: (user: User) => Maybe<Orders>;
	awaitReview?: (user: User) => Maybe<{ by: string }>;
	payPix?: (orders: Orders) => Maybe<Payment>;
	auth?: (orders: Orders) => Maybe<string>;
	capture?: (orders: Orders, token: string) => Maybe<Payment>;
}

/**
 * The checkout pipe of the master plan, whose describe() is checkoutDescription: a step, a parallel stage
 * with a nested pipe, a when, a strategy whose card case runs a nested pipe with retry and timeout, and a
 * last step. Every function can be replaced through deps.
 */
export function makeCheckout(deps: CheckoutDeps = {}) {
	const {
		findUser = (id: string): User => ({
			id,
			tenant: "t1",
			cardNumber: "4111111111111111",
		}),
		raw = () => ({ score: 80 }),
		fetchOrders = (): Orders => ({ method: "pix", total: 10 }),
		awaitReview = (user: User) => ({ by: user.id }),
		payPix = (): Payment => ({ id: "pix-1", via: "pix" }),
		auth = () => "token",
		capture = (): Payment => ({ id: "card-1", via: "card" }),
	} = deps;
	const enrich = pipe<User, Profile, { user: User }>("enrich")(
		{ raw: (s, ctx) => raw(s.input, ctx.parent.user.tenant) },
		{ profile: (s) => ({ score: s.raw.score }) },
	);
	const pay = pipe<Orders, Payment>("pay")(
		{ auth: (s) => auth(s.input) },
		{ capture: (s) => capture(s.input, s.auth) },
	);
	return pipe<{ userId: string }, { receipt: string }>("checkout")(
		{ user: (s) => findUser(s.input.userId) },
		{
			parallel: {
				profile: { pipe: enrich, from: (s) => s.user },
				orders: (s) => fetchOrders(s.user),
			},
			concurrency: 2,
		},
		{
			review: {
				when: (s) => s.profile.score < 50,
				then: (s) => awaitReview(s.user),
			},
		},
		{
			payment: {
				strategy: (s) => s.orders.method,
				cases: {
					pix: (s) => payPix(s.orders),
					card: {
						run: { pipe: pay, from: (s) => s.orders },
						retry: { times: 3, delay: 200 },
						timeout: 2_000,
					},
				},
			},
		},
		{ receipt: (s) => ({ receipt: `${s.user.id}:${s.payment.id}` }) },
	);
}

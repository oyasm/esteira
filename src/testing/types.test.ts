/**
 * Type tests of @esteira/core/testing, monitor and renderTree: checked by `bun check`, never run.
 */
import { test } from "bun:test";
import { monitor } from "../observe/monitor";
import { renderTree } from "../observe/render";
import type { Clock, Observer } from "../types";
import { makeCheckout, type Orders, type User } from "./fixtures";
import {
	deferred,
	manualClock,
	recordEvents,
	type WalkStep,
	walker,
} from "./index";

function expectType<T>(_: T): void {}

const checkout = makeCheckout();

function _types() {
	const w = walker(checkout, { userId: "u1" });
	expectType<{ userId: string }>(w.state.input);
	expectType<User | undefined>(w.state.user);
	expectType<Orders | undefined>(w.state.orders);
	// @ts-expect-error unknown key
	w.state.nope;
	w.until("profile/raw");
	w.until("payment:card/capture");
	// @ts-expect-error unknown path
	w.until("nope");
	// @ts-expect-error input of the wrong type
	walker(checkout, { wrong: true });
	expectType<Promise<WalkStep<typeof checkout>>>(w.next());
	expectType<{ receipt: string } | undefined>(w.output);
	const c: Clock = manualClock();
	const o: Observer = monitor();
	const r: Observer = recordEvents();
	const d = deferred<number>();
	expectType<Promise<number>>(d.promise);
	renderTree(checkout.describe(), monitor().get("x"));
	return [c, o, r];
}

test("type tests compile", () => {
	expectType<typeof _types>(_types);
});

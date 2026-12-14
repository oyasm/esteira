import { describe, expect, test } from "bun:test";
import { manifest, spec } from "./fixtures";
import {
	addBranch,
	getAt,
	isPipeSpec,
	parsePointer,
	policyKeysOf,
	removeBranch,
	renameCase,
	replaceNode,
	setAt,
	updateAt,
} from "./index";
import { validateSpecWith } from "./manifest";

function freeze<T>(value: T): T {
	if (typeof value === "object" && value !== null) {
		for (const inner of Object.values(value)) freeze(inner);
		Object.freeze(value);
	}
	return value;
}

const base = freeze(structuredClone(spec));
const codes = (result: { issues: { code: string }[] }) =>
	result.issues.map((issue) => issue.code);

describe("pointer helpers", () => {
	test("parsePointer and getAt read a pointer; updateAt copies only the path", () => {
		const tokens = parsePointer("/stages/0/user/use") ?? [];
		expect(tokens).toEqual(["stages", "0", "user", "use"]);
		expect(getAt(base, tokens)).toBe("findUser");
		expect(parsePointer("nope")).toBeUndefined();
		const next = updateAt(base, tokens, () => "other", isPipeSpec);
		expect(getAt(next, tokens)).toBe("other");
		expect(next?.stages[1]).toBe(base.stages[1]);
		expect(
			updateAt(base, ["stages", "99"], () => 1, isPipeSpec),
		).toBeUndefined();
		expect(updateAt(base, ["name"], () => 1, isPipeSpec)).toBeUndefined();
	});

	test("setAt writes, removes a key with undefined and ignores a path that does not exist", () => {
		const written = setAt(base, "/stages/0/user/from", "$input.id");
		expect(getAt(written, ["stages", "0", "user", "from"])).toBe("$input.id");
		const removed = setAt(base, "/stages/0/user/from", undefined);
		expect(getAt(removed, ["stages", "0", "user"])).toEqual({
			use: "findUser",
		});
		expect(setAt(base, "/stages/99/user/from", "x")).toBe(base);
		expect(setAt(base, "/name", "renamed").name).toBe("renamed");
		expect(base.name).toBe("checkout");
	});
});

describe("policyKeysOf", () => {
	test("reads the keys each kind takes from the spec schema", () => {
		expect(policyKeysOf("use")).toEqual([
			"retry",
			"timeout",
			"capture",
			"codec",
			"snapshot",
			"undo",
			"settle",
		]);
		expect(policyKeysOf("value")).toEqual([
			"capture",
			"codec",
			"snapshot",
			"undo",
		]);
		expect(policyKeysOf("map")).toEqual([
			"retry",
			"timeout",
			"capture",
			"concurrency",
			"settle",
		]);
		expect(policyKeysOf("parallel")).toEqual(["concurrency", "settle"]);
		for (const kind of ["strategy", "wait", "stage", "root", "opaque"] as const)
			expect(policyKeysOf(kind)).toEqual([]);
	});
});

describe("branches", () => {
	test("addBranch adds a null-value branch under a free name", () => {
		const first = addBranch(base, 1);
		expect(first.issues).toEqual([]);
		expect(
			Object.keys(getAt(first.spec, ["stages", "1", "parallel"]) as object),
		).toEqual(["profile", "orders", "branch"]);
		expect(getAt(first.spec, ["stages", "1", "concurrency"])).toBe(2);
		const second = addBranch(first.spec, 1, { use: "payPix" });
		expect(getAt(second.spec, ["stages", "1", "parallel", "branch2"])).toEqual({
			use: "payPix",
		});
		expect(validateSpecWith(second.spec, manifest)).toEqual([]);
		expect(base.stages).toHaveLength(6);
	});

	test("addBranch refuses a stage that is not parallel or does not exist", () => {
		expect(codes(addBranch(base, 0))).toEqual(["invalid_shape"]);
		expect(codes(addBranch(base, 99))).toEqual(["invalid_shape"]);
		expect(addBranch(base, 0).spec).toBe(base);
	});

	test("removeBranch removes one, and keeps at least one", () => {
		const removed = removeBranch(base, 1, "profile");
		expect(removed.issues).toEqual([]);
		expect(getAt(removed.spec, ["stages", "1", "parallel"])).toEqual({
			orders: { use: "fetchOrders", from: { userId: "$user.id" } },
		});
		expect(codes(removeBranch(removed.spec, 1, "orders"))).toEqual([
			"invalid_shape",
		]);
		expect(codes(removeBranch(base, 1, "nope"))).toEqual(["unknown_path"]);
		expect(codes(removeBranch(base, 0, "user"))).toEqual(["invalid_shape"]);
	});
});

describe("renameCase", () => {
	const at = "/stages/3/payment";

	test("renames the key only, in place", () => {
		const { spec: next, issues } = renameCase(base, at, "pix", "instant");
		expect(issues).toEqual([]);
		const payment = getAt(next, ["stages", "3", "payment"]) as {
			cases: object;
			otherwise: unknown;
			strategy: unknown;
		};
		expect(Object.keys(payment.cases)).toEqual(["instant", "card"]);
		expect(payment.cases).toEqual({
			instant: { use: "payPix" },
			card: { pipe: "pay", from: "$orders" },
		});
		expect(payment.otherwise).toEqual({ use: "payManual" });
		expect(payment.strategy).toBe("$orders.method");
	});

	test("refuses a taken or empty name, a missing case and a block that is not a strategy", () => {
		expect(codes(renameCase(base, at, "pix", "card"))).toEqual([
			"invalid_shape",
		]);
		expect(codes(renameCase(base, at, "pix", ""))).toEqual(["invalid_shape"]);
		expect(codes(renameCase(base, at, "nope", "x"))).toEqual(["unknown_path"]);
		expect(codes(renameCase(base, "/stages/0/user", "a", "b"))).toEqual([
			"invalid_shape",
		]);
		expect(renameCase(base, at, "pix", "pix").spec).toBe(base);
	});
});

describe("replaceNode", () => {
	test("swaps the node at a pointer, in a step, a branch and a case", () => {
		for (const pointer of [
			"/stages/0/user",
			"/stages/1/parallel/orders",
			"/stages/3/payment/cases/pix",
			"/stages/3/payment/otherwise",
		]) {
			const { spec: next, issues } = replaceNode(base, pointer, { value: 1 });
			expect(issues).toEqual([]);
			expect(getAt(next, parsePointer(pointer) ?? [])).toEqual({ value: 1 });
		}
		expect(base.stages[0]).toEqual({
			user: { use: "findUser", from: "$input.userId" },
		});
	});

	test("refuses what is not a node, and a replacement that is not a node", () => {
		expect(codes(replaceNode(base, "/stages/1", { value: 1 }))).toEqual([
			"invalid_shape",
		]);
		expect(codes(replaceNode(base, "/stages/0", { value: 1 }))).toEqual([
			"invalid_shape",
		]);
		expect(codes(replaceNode(base, "", { value: 1 }))).toEqual([
			"invalid_shape",
		]);
		expect(codes(replaceNode(base, "/stages/9/x", { value: 1 }))).toEqual([
			"invalid_shape",
		]);
		const notNode = { retry: { times: 1 } } as never;
		expect(codes(replaceNode(base, "/stages/0/user", notNode))).toEqual([
			"invalid_shape",
		]);
	});
});

import { afterEach, describe, expect, test } from "bun:test";
import type { PipeSpec } from "@esteira/core/spec";
import { blocksOf } from "@esteira/ui-model";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { manifest, spec } from "./fixtures";
import { SpecEditor } from "./SpecEditor";

interface Mounted {
	readonly container: HTMLElement;
	readonly current: () => PipeSpec;
	readonly changes: () => number;
}

let root: Root | undefined;
afterEach(() => {
	act(() => root?.unmount());
	root = undefined;
	document.body.innerHTML = "";
});

/** What the harness saw: the last spec it rendered and how many times onChange ran. */
interface Seen {
	latest: PipeSpec;
	count: number;
}

function Harness(props: { readonly initial: PipeSpec; readonly seen: Seen }) {
	const [value, setValue] = useState(props.initial);
	props.seen.latest = value;
	return (
		<SpecEditor
			spec={value}
			manifest={manifest}
			onChange={(next) => {
				props.seen.count++;
				setValue(next);
			}}
		/>
	);
}

function mount(initial: PipeSpec): Mounted {
	const container = document.createElement("div");
	document.body.append(container);
	const seen: Seen = { latest: initial, count: 0 };
	const created = createRoot(container);
	root = created;
	act(() => created.render(<Harness initial={initial} seen={seen} />));
	return {
		container,
		current: () => seen.latest,
		changes: () => seen.count,
	};
}

function find<T extends Element>(scope: ParentNode, selector: string): T {
	const element = scope.querySelector<T>(selector);
	if (element === null) throw new Error(`no ${selector}`);
	return element;
}

const block = (mounted: Mounted, pointer: string) =>
	find<HTMLElement>(mounted.container, `section[data-pointer="${pointer}"]`);

function fire(
	element: Element,
	type: string,
	init: Record<string, unknown> = {},
) {
	act(() => {
		element.dispatchEvent(new window.Event(type, { bubbles: true, ...init }));
	});
}

function type(input: HTMLInputElement, text: string) {
	const setter = Object.getOwnPropertyDescriptor(
		window.HTMLInputElement.prototype,
		"value",
	)?.set;
	act(() => {
		setter?.call(input, text);
		input.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
}

function choose(select: HTMLSelectElement, value: string) {
	act(() => {
		select.value = value;
		select.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
}

function press(element: Element, key: string) {
	act(() => {
		element.dispatchEvent(
			new window.KeyboardEvent("keydown", { key, bubbles: true }),
		);
	});
}

const click = (element: Element) => fire(element, "click");
const stageNames = (value: PipeSpec) =>
	value.stages.map((stage) =>
		Object.keys("parallel" in stage ? stage.parallel : stage).join("+"),
	);

describe("SpecEditor", () => {
	test("draws one block per node of the spec, every kind included, with no issues", () => {
		const mounted = mount(spec);
		const pointers = [
			...mounted.container.querySelectorAll("section[data-pointer]"),
		].map((element) => element.getAttribute("data-pointer"));
		expect(pointers.toSorted()).toEqual(
			blocksOf(spec)
				.map((entry) => entry.pointer)
				.toSorted(),
		);
		const kinds = new Set(
			[...mounted.container.querySelectorAll(".block-head .kind")].map(
				(element) => element.textContent,
			),
		);
		expect([...kinds].toSorted()).toEqual([
			"map",
			"parallel",
			"pipe",
			"strategy",
			"use",
			"value",
			"wait",
			"when",
		]);
		expect(mounted.container.querySelector(".spec-issues")).toBeNull();
		expect(
			find<HTMLSelectElement>(block(mounted, "/stages/0/user"), "select").value,
		).toBe("findUser");
	});

	test("inserts, moves (buttons and drag and drop) and removes stages", () => {
		const mounted = mount(spec);
		choose(
			find(mounted.container, 'select[aria-label="kind to insert at 1"]'),
			"value",
		);
		click(find(mounted.container, 'button[aria-label="insert at 1"]'));
		expect(stageNames(mounted.current()).slice(0, 3)).toEqual([
			"user",
			"value",
			"profile+orders",
		]);
		click(find(mounted.container, 'button[aria-label="move value down"]'));
		expect(stageNames(mounted.current()).slice(0, 3)).toEqual([
			"user",
			"profile+orders",
			"value",
		]);
		fire(
			find(mounted.container, 'li[data-stage="2"] > .drag-handle'),
			"dragstart",
		);
		fire(find(mounted.container, 'li[data-stage="0"]'), "drop");
		expect(stageNames(mounted.current()).slice(0, 3)).toEqual([
			"value",
			"user",
			"profile+orders",
		]);
		click(find(mounted.container, 'button[aria-label="remove value"]'));
		expect(stageNames(mounted.current())).toEqual(stageNames(spec));
	});

	test("a refused operation shows its issue and leaves the spec as it was", () => {
		const one: PipeSpec = { name: "one", stages: [{ only: { value: 1 } }] };
		const mounted = mount(one);
		click(find(mounted.container, 'button[aria-label="remove only"]'));
		expect(mounted.current()).toBe(one);
		expect(find(mounted.container, ".refused").textContent).toContain(
			"at least one stage",
		);
	});

	test("an expression that does not parse shows where; a valid one is written to the spec", () => {
		const mounted = mount(spec);
		const input = find<HTMLInputElement>(
			block(mounted, "/stages/2/reviewed"),
			'input[aria-label="expression"]',
		);
		expect(input.value).toBe("$profile.score > 1");
		type(input, "$profile.score > ");
		const error = find(block(mounted, "/stages/2/reviewed"), ".expr-error");
		expect(error.textContent).toContain("position 17");
		expect(error.textContent).toContain("^");
		expect(mounted.current()).toBe(spec);
		type(input, "$profile.score >= 2 && $user.id");
		expect(mounted.current().stages[2]).toEqual({
			reviewed: {
				when: { and: [{ gte: ["$profile.score", 2] }, "$user.id"] },
				run: { use: "review" },
			},
		});
		expect(
			block(mounted, "/stages/2/reviewed").querySelector(".expr-error"),
		).toBeNull();
	});

	test("the builder changes an operator and keeps its operands", () => {
		const mounted = mount(spec);
		const reviewed = block(mounted, "/stages/2/reviewed");
		choose(find(reviewed, '.expr-node select[aria-label="operator"]'), "lte");
		expect(mounted.current().stages[2]).toEqual({
			reviewed: {
				when: { lte: ["$profile.score", 1] },
				run: { use: "review" },
			},
		});
	});

	test("the builder makes, edits and removes a coalesce", () => {
		const mounted = mount(spec);
		const reviewed = () => block(mounted, "/stages/2/reviewed");
		const when = () =>
			(
				mounted.current().stages[2] as unknown as {
					reviewed: { when: unknown };
				}
			).reviewed.when;
		choose(
			find(reviewed(), '.expr-node select[aria-label="operator"]'),
			"coalesce",
		);
		const gt = { gt: ["$profile.score", 1] };
		expect(when()).toEqual({ coalesce: [gt, null] });
		const text = find<HTMLInputElement>(
			reviewed(),
			'input[aria-label="expression"]',
		);
		expect(text.value).toBe("$profile.score > 1 ?? null");
		click(
			[...reviewed().querySelectorAll(".expr-coalesce > button")].find(
				(button) => button.textContent === "add operand",
			) as Element,
		);
		expect(when()).toEqual({ coalesce: [gt, null, null] });
		click(
			find(reviewed(), ".expr-coalesce > .expr-operand:nth-child(2) > button"),
		);
		expect(when()).toEqual({ coalesce: [gt, null] });
		type(text, "$profile.score ?? $user.id ?? 1");
		expect(when()).toEqual({ coalesce: ["$profile.score", "$user.id", 1] });
		choose(
			find(reviewed(), '.expr-node select[aria-label="operator"]'),
			"path",
		);
		expect(when()).toBe("$profile.score");
	});

	test("a key of a template switches to an expression, is edited as one and switches back", () => {
		const mounted = mount(spec);
		const orders = () => block(mounted, "/stages/1/parallel/orders");
		const from = () =>
			(
				mounted.current().stages[1] as unknown as {
					parallel: { orders: { from: unknown } };
				}
			).parallel.orders.from;
		click(find(orders(), 'button[aria-label="userId: as expression"]'));
		expect(from()).toEqual({ userId: { $expr: "$user.id" } });
		const text = find<HTMLInputElement>(
			orders(),
			'.template-keys input[aria-label="expression"]',
		);
		expect(text.value).toBe("$user.id");
		type(text, "$user.id ?? $input.userId");
		expect(from()).toEqual({
			userId: { $expr: { coalesce: ["$user.id", "$input.userId"] } },
		});
		expect(orders().getAttribute("data-issues")).toBe("0");
		click(find(orders(), 'button[aria-label="userId: as value"]'));
		expect(from()).toEqual({ userId: "$user.id" });
	});

	test("renaming a step renames what reads it", () => {
		const mounted = mount(spec);
		const name = find<HTMLInputElement>(
			block(mounted, "/stages/0/user"),
			'input[aria-label="step name"]',
		);
		type(name, "customer");
		expect(mounted.changes()).toBe(0);
		press(name, "Enter");
		const next = mounted.current();
		expect(Object.keys(next.stages[0] ?? {})).toEqual(["customer"]);
		expect(next.stages.at(-1)).toEqual({
			result: { value: { id: "$customer.id", paid: "$payment" } },
		});
		expect(next.stages[1]).toMatchObject({
			parallel: { orders: { from: { userId: "$customer.id" } } },
		});
	});

	test("issues show on the block they point at, and the spec stays editable", () => {
		const mounted = mount(spec);
		const from = find<HTMLInputElement>(
			block(mounted, "/stages/0/user"),
			"label.template input",
		);
		type(from, "$later");
		const user = block(mounted, "/stages/0/user");
		expect(user.getAttribute("data-issues")).not.toBe("0");
		expect(user.classList.contains("invalid")).toBe(true);
		expect(find(user, ".block-issues").textContent).toContain("later");
		type(from, "$input.id");
		expect(block(mounted, "/stages/0/user").getAttribute("data-issues")).toBe(
			"0",
		);
	});

	test("the policy panel writes retry through setPolicy, only with the keys the block takes", () => {
		const mounted = mount(spec);
		click(find(block(mounted, "/stages/5/approval"), "button"));
		expect(find(mounted.container, "aside.policy").textContent).toContain(
			"takes no policy",
		);
		click(find(block(mounted, "/stages/0/user"), ".block-head button"));
		const times = find<HTMLInputElement>(
			mounted.container,
			"aside.policy fieldset input",
		);
		type(times, "3");
		expect(mounted.current().stages[0]).toMatchObject({
			user: { retry: { times: 3 } },
		});
	});

	test("the retry panel adds and removes an until over $output", () => {
		const mounted = mount(spec);
		click(find(block(mounted, "/stages/0/user"), ".block-head button"));
		type(
			find<HTMLInputElement>(mounted.container, "aside.policy fieldset input"),
			"3",
		);
		const add = [
			...mounted.container.querySelectorAll("aside.policy button"),
		].find((button) => button.textContent === "retry until the output…");
		click(add ?? document.body);
		expect(mounted.current().stages[0]).toMatchObject({
			user: { retry: { times: 3, until: "$output" } },
		});
		const remove = [
			...mounted.container.querySelectorAll("aside.policy button"),
		].find((button) => button.textContent === "remove until");
		click(remove ?? document.body);
		expect(
			(mounted.current().stages[0] as unknown as { user: { retry: object } })
				.user.retry,
		).toEqual({ times: 3 });
	});

	test("wraps two stages in parallel and converts a step to a map", () => {
		const mounted = mount(spec);
		click(
			find(
				mounted.container,
				'li[data-stage="6"] .stage-actions button:nth-of-type(4)',
			),
		);
		expect(mounted.current().stages[6]).toHaveProperty("parallel");
		click(
			[
				...mounted.container.querySelectorAll(
					'li[data-stage="0"] .stage-actions button',
				),
			].find((button) => button.textContent === "convert to map") ??
				document.body,
		);
		expect(mounted.current().stages[0]).toMatchObject({
			user: { map: "$input", run: { use: "findUser" } },
		});
	});

	test("labels name the step, the policy button reports its state and issues are described", () => {
		const mounted = mount(spec);
		find(mounted.container, 'button[aria-label="move user down"]');
		find(mounted.container, 'button[aria-label="remove profile+orders"]');
		const policy = find(
			block(mounted, "/stages/0/user"),
			'button[aria-label="policy of user"]',
		);
		expect(policy.getAttribute("aria-pressed")).toBe("false");
		click(policy);
		expect(
			find(block(mounted, "/stages/0/user"), "button").getAttribute(
				"aria-pressed",
			),
		).toBe("true");
		const from = find<HTMLInputElement>(
			block(mounted, "/stages/0/user"),
			"label.template input",
		);
		type(from, "$later");
		const user = block(mounted, "/stages/0/user");
		const issues = find(user, '[role="status"]');
		expect(user.getAttribute("aria-describedby")).toBe(issues.id);
	});

	test("only the handle of a stage is draggable", () => {
		const mounted = mount(spec);
		const row = find(mounted.container, 'li[data-stage="0"]');
		expect(row.getAttribute("draggable")).toBeNull();
		expect(find(row, ".drag-handle").getAttribute("draggable")).toBe("true");
	});

	test("chooses the needs of a branch through setNeeds", () => {
		const mounted = mount(spec);
		const group = block(mounted, "/stages/1");
		const boxes = group.querySelectorAll<HTMLInputElement>(
			'fieldset[aria-label="needs of orders"] input',
		);
		expect(boxes).toHaveLength(1);
		const check = () =>
			act(() => {
				find(
					group,
					'fieldset[aria-label="needs of orders"] input',
				).dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
			});
		check();
		const stage = mounted.current().stages[1] as { needs?: unknown };
		expect(stage.needs).toEqual({ orders: ["profile"] });
		check();
		expect(mounted.current().stages[1]).not.toHaveProperty("needs");
	});

	test("adds and removes branches, renames a case and swaps the kind through the model", () => {
		const mounted = mount(spec);
		const group = block(mounted, "/stages/1");
		click(find(group, ".block-head button"));
		expect(stageNames(mounted.current())[1]).toBe("profile+orders+branch");
		click(find(mounted.container, 'button[aria-label="remove branch branch"]'));
		expect(stageNames(mounted.current())[1]).toBe("profile+orders");
		const pix = find<HTMLInputElement>(
			mounted.container,
			'input[aria-label="case pix"]',
		);
		type(pix, "instant");
		press(pix, "Enter");
		const cases = Object.entries(mounted.current().stages[3] ?? {}).flatMap(
			([, node]) => Object.keys(node.cases ?? {}),
		);
		expect(cases).toEqual(["instant", "card"]);
		choose(
			find(
				block(mounted, "/stages/3/payment/cases/instant"),
				'select[aria-label="kind"]',
			),
			"value",
		);
		expect(JSON.stringify(mounted.current().stages[3])).toContain(
			'"instant":{"value":null}',
		);
	});
});

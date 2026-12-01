import { describe, expect, test } from "bun:test";
import { makeCheckout } from "../checkout.fixtures";
import type { Description } from "../domain/node";
import {
	checkoutDescription,
	orderDescription,
	orderOkRun,
} from "../testing/fixtures";
import { toMermaid } from "./mermaid";
import type { MonitorNode, RunView } from "./monitor";

const staticChart = `flowchart TD
  n0(["checkout"])
  n1["user"]
  subgraph s1 ["profile"]
    n2["raw"]
    n3["profile"]
  end
  n4["orders"]
  n5{"review?"}
  n6["review"]
  n7{"payment"}
  n8["pix"]
  subgraph s2 ["card<br/>retry=3 timeout=2000ms"]
    n9["auth"]
    n10["capture"]
  end
  n11["receipt"]
  n0 --> n1
  n2 --> n3
  n1 --> n2
  n1 --> n4
  n5 -->|"yes"| n6
  n3 --> n5
  n4 --> n5
  n7 -->|"pix"| n8
  n9 --> n10
  n7 -->|"card"| n9
  n6 --> n7
  n5 -->|"no"| n7
  n8 --> n11
  n10 --> n11`;

const runChart = `flowchart TD
  n0(["order<br/>ok 40ms"])
  n1["load<br/>ok 10ms"]
  n2{"pay<br/>ok 25ms → pix"}
  n3["pix<br/>ok 24ms"]
  n4["card<br/>skipped"]
  n5{"notify?<br/>skipped"}
  n6["notify<br/>skipped"]
  n0 --> n1
  n2 -->|"pix"| n3
  n2 -->|"card"| n4
  n1 --> n2
  n5 -->|"yes"| n6
  n3 --> n5
  n4 --> n5
  classDef ok fill:#e8f5e9,stroke:#43a047
  classDef skipped fill:#fafafa,stroke:#bdbdbd,stroke-dasharray:4 2,color:#9e9e9e
  class n0,n1,n2,n3 ok
  class n4,n5,n6 skipped
  linkStyle 1 stroke-width:3px`;

function d(
	name: string,
	kind: Description["kind"],
	path: string,
	children: Description[] = [],
): Description {
	return { name, kind, path, mode: "async", children };
}

describe("toMermaid", () => {
	test("renders the static checkout flowchart", () => {
		expect(toMermaid(checkoutDescription)).toBe(staticChart);
	});

	test("renders statuses, classes and the chosen edge", () => {
		expect(toMermaid(orderDescription, orderOkRun)).toBe(runChart);
	});

	test("escapes quotes and angle brackets in labels", () => {
		const tree = d("p", "pipe", "", [d('a"<b>', "step", "a")]);
		expect(toMermaid(tree)).toBe(
			[
				"flowchart TD",
				'  n0(["p"])',
				'  n1["a#quot;#lt;b#gt;"]',
				"  n0 --> n1",
			].join("\n"),
		);
	});

	test("sync root gets [sync] in the start label", () => {
		const tree = {
			...d("p", "pipe", "", [d("a", "step", "a")]),
			mode: "sync" as const,
		};
		expect(toMermaid(tree).split("\n")[1]).toBe('  n0(["p [sync]"])');
	});

	test("parallel followed by parallel connects every exit to every entry", () => {
		const tree = d("p", "pipe", "", [
			d("(a+b)", "parallel", "(a+b)", [
				d("a", "step", "a"),
				d("b", "step", "b"),
			]),
			d("(c+e)", "parallel", "(c+e)", [
				d("c", "step", "c"),
				d("e", "step", "e"),
			]),
		]);
		expect(toMermaid(tree)).toBe(
			[
				"flowchart TD",
				'  n0(["p"])',
				'  n1["a"]',
				'  n2["b"]',
				'  n3["c"]',
				'  n4["e"]',
				"  n0 --> n1",
				"  n0 --> n2",
				"  n1 --> n3",
				"  n1 --> n4",
				"  n2 --> n3",
				"  n2 --> n4",
			].join("\n"),
		);
	});

	test("the otherwise case is chosen when the key matches no case", () => {
		const tree = d("p", "pipe", "", [
			{
				...d("pay", "strategy", "pay", [
					d("pix", "step", "pay:pix"),
					d("otherwise", "step", "pay:otherwise"),
				]),
				cases: ["pix", "otherwise"],
			},
		]);
		const node = (
			path: string,
			name: string,
			extra: Partial<MonitorNode> = {},
		): MonitorNode => ({
			path,
			name,
			kind: "step",
			mode: "async",
			status: "ok",
			attempts: 1,
			children: [],
			...extra,
		});
		const run: RunView = {
			...orderOkRun,
			root: node("", "p", {
				kind: "pipe",
				children: [
					node("pay", "pay", {
						kind: "strategy",
						choice: "weird",
						children: [
							node("pay:pix", "pix", { status: "skipped", attempts: 0 }),
							node("pay:otherwise", "otherwise"),
						],
					}),
				],
			}),
		};
		expect(toMermaid(tree, run)).toContain("linkStyle 1 stroke-width:3px");
		expect(toMermaid(tree, run)).not.toContain("linkStyle 0");
	});

	test("integration: toMermaid(checkout.describe()) matches the fixture", () => {
		expect(toMermaid(makeCheckout().describe())).toBe(staticChart);
	});
});

describe("toMermaid with needs", () => {
	const tree = (policy?: Description["policy"]) =>
		d("p", "pipe", "", [
			{
				...d("(a+b+c)", "parallel", "g", [
					d("a", "step", "g:a"),
					d("b", "step", "g:b"),
					d("c", "step", "g:c"),
				]),
				...(policy ? { policy } : {}),
			},
			d("z", "step", "z"),
		]);

	test("draws an edge from each needed branch to its dependent", () => {
		expect(toMermaid(tree({ needs: { c: ["a", "b"] } }))).toBe(
			[
				"flowchart TD",
				'  n0(["p"])',
				'  n1["a"]',
				'  n2["b"]',
				'  n3["c"]',
				'  n4["z"]',
				"  n1 --> n3",
				"  n2 --> n3",
				"  n0 --> n1",
				"  n0 --> n2",
				"  n3 --> n4",
			].join("\n"),
		);
	});

	test("a group without needs is drawn as before", () => {
		const chart = toMermaid(tree());
		expect(chart).toContain("  n0 --> n1\n  n0 --> n2\n  n0 --> n3");
		expect(chart).toContain("  n1 --> n4\n  n2 --> n4\n  n3 --> n4");
	});
});

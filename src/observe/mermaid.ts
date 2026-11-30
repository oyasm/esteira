/**
 * toMermaid: the description of a pipe as a Mermaid flowchart, with the state of a run when there is one.
 * Pure. Layer: observe.
 */
import type { NodeStatus } from "../domain/context";
import type { Description } from "../domain/node";
import { index } from "./format";
import { MermaidDrawing, rootStages } from "./mermaid-draw";
import type { RunView } from "./monitor-types";

const ORDER: readonly NodeStatus[] = [
	"pending",
	"running",
	"ok",
	"error",
	"aborted",
	"timeout",
	"skipped",
	"restored",
	"suspended",
	"undone",
];

const STYLES: Record<NodeStatus, string> = {
	pending: "fill:#f5f5f5,stroke:#9e9e9e,color:#616161",
	running: "fill:#e3f2fd,stroke:#1e88e5",
	ok: "fill:#e8f5e9,stroke:#43a047",
	error: "fill:#ffebee,stroke:#e53935",
	aborted: "fill:#fff3e0,stroke:#fb8c00",
	timeout: "fill:#fff8e1,stroke:#f9a825",
	skipped: "fill:#fafafa,stroke:#bdbdbd,stroke-dasharray:4 2,color:#9e9e9e",
	restored: "fill:#ede7f6,stroke:#5e35b1",
	suspended: "fill:#e0f7fa,stroke:#00838f,stroke-dasharray:6 3",
	undone: "fill:#fce4ec,stroke:#ad1457,stroke-dasharray:2 2",
};

/** One classDef per status in use, the class assignments, and the thicker edges to chosen cases. */
function runStyles(drawing: MermaidDrawing): string[] {
	const ids = ["n0", ...drawing.nodeIds, ...drawing.groupIds];
	const used = ORDER.filter((s) =>
		ids.some((id) => drawing.statusOf.get(id) === s),
	);
	const lines = used.map((s) => `  classDef ${s} ${STYLES[s]}`);
	for (const s of used) {
		const members = ids.filter((id) => drawing.statusOf.get(id) === s);
		lines.push(`  class ${members.join(",")} ${s}`);
	}
	for (const i of drawing.thick)
		lines.push(`  linkStyle ${i} stroke-width:3px`);
	return lines;
}

/**
 * A top-down flowchart: strategy and `when` are diamonds, nested pipes are subgraphs, `parallel` branches
 * share their entries and exits. With a run, labels carry the status and nodes get a class per status; the
 * edge to the chosen case is drawn thicker.
 */
export function toMermaid(description: Description, run?: RunView): string {
	const drawing = new MermaidDrawing(run ? index(run.root) : undefined);
	drawing.addRoot(description, run);
	drawing.sequence(rootStages(description), 1, [{ id: "n0" }]);
	const lines = [
		"flowchart TD",
		...drawing.decls,
		...drawing.edges.map((e) => `  ${e}`),
	];
	if (run) lines.push(...runStyles(drawing));
	return lines.join("\n");
}

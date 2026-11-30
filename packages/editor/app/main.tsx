/**
 * The example app: the editor with the example manifest, the live JSON of the spec, and a run button
 * that builds the spec with pipe.fromJSON over an in-memory registry and shows renderTree. Layer: editor (example)
 */
import { pipe } from "esteira";
import { monitor, renderTree } from "esteira/observe";
import type { PipeSpec } from "esteira/spec";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { spec as example, manifest } from "../src/fixtures";
import { SpecEditor, specJSON } from "../src/index";
import { registry } from "./registry";

async function runSpec(spec: PipeSpec, input: unknown): Promise<string> {
	const runnable = pipe.fromJSON(spec, registry);
	const watch = monitor();
	const runId = `run-${Date.now()}`;
	const outcome = await runnable.start(input, { observers: [watch], runId });
	const tree = renderTree(runnable.describe(), watch.get(runId));
	return `${tree}\n\nstatus: ${outcome.status}`;
}

function RunPanel(props: { readonly spec: PipeSpec }) {
	const [input, setInput] = useState('{"userId": "u1"}');
	const [output, setOutput] = useState("");
	const run = () =>
		Promise.resolve()
			.then(() => runSpec(props.spec, JSON.parse(input)))
			.then(setOutput, (error: unknown) => setOutput(String(error)));
	return (
		<section className="run">
			<label className="field">
				<span>input</span>
				<input
					value={input}
					onChange={(event) => setInput(event.target.value)}
				/>
			</label>
			<button type="button" onClick={run}>
				run
			</button>
			<pre>{output}</pre>
		</section>
	);
}

function App() {
	const [spec, setSpec] = useState(example);
	return (
		<div className="app">
			<SpecEditor spec={spec} manifest={manifest} onChange={setSpec} />
			<aside className="output">
				<RunPanel spec={spec} />
				<h3>JSON</h3>
				<pre className="json">{specJSON(spec)}</pre>
			</aside>
		</div>
	);
}

const element = document.getElementById("root");
if (element)
	createRoot(element).render(
		<StrictMode>
			<App />
		</StrictMode>,
	);

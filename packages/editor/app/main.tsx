/**
 * The example app: the editor on the left and, on the right, a Run button over the dashboard components
 * (run list, actions, tree, timeline) of the server in app/server.ts. Run registers the spec (POST
 * /api/pipes) and starts it; approving the wait is done in the dashboard. Layer: editor (example)
 */
import type { PipeSpec } from "@esteira/core/spec";
import { httpTransport } from "@esteira/http";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	DashboardStyles,
	RunActions,
	RunList,
	RunTimeline,
	RunTree,
} from "../../dashboard/src";
import { spec as example, manifest } from "../src/fixtures";
import { SpecEditor } from "../src/index";

const transport = httpTransport(`${location.origin}/api`);

// The answer the wait takes (its validate is the `approve` function of the registry).
const approvalSchema = {
	type: "object",
	properties: {
		approved: { type: "boolean", title: "Approved", default: true },
	},
};

/** Registers the spec on the server and starts a run of it; resolves the run id, or throws a message. */
async function registerAndStart(spec: PipeSpec, input: unknown) {
	const registered = await fetch("/api/pipes", {
		method: "POST",
		body: JSON.stringify(spec),
	});
	if (!registered.ok) throw new Error(JSON.stringify(await registered.json()));
	const started = await transport.request({
		type: "start",
		pipe: spec.name,
		input,
	});
	if (started.type === "error") throw new Error(started.error.message);
	if (started.type !== "run" || !started.run) throw new Error("no run started");
	return started.run.runId;
}

interface RunBarProps {
	readonly spec: PipeSpec;
	readonly onStarted: (runId: string) => void;
}

function RunBar({ spec, onStarted }: RunBarProps) {
	const [input, setInput] = useState('{"userId": "u1"}');
	const [error, setError] = useState("");
	const run = () =>
		Promise.resolve()
			.then(() => registerAndStart(spec, JSON.parse(input)))
			.then(
				(runId) => {
					setError("");
					onStarted(runId);
				},
				(failure: unknown) => setError(String(failure)),
			);
	return (
		<section className="run">
			<label className="field">
				<span>input</span>
				<input value={input} onChange={(e) => setInput(e.target.value)} />
			</label>
			<button type="button" onClick={run}>
				Run
			</button>
			{error ? <p className="refused">{error}</p> : null}
		</section>
	);
}

function App() {
	const [spec, setSpec] = useState(example);
	const [runId, setRunId] = useState<string>();
	return (
		<div className="app">
			<DashboardStyles />
			<SpecEditor spec={spec} manifest={manifest} onChange={setSpec} />
			<aside className="output esteira-dash">
				<RunBar spec={spec} onStarted={setRunId} />
				<RunList transport={transport} onSelect={setRunId} />
				{runId ? (
					<>
						<RunActions
							transport={transport}
							runId={runId}
							schemas={{ approval: approvalSchema }}
						/>
						<RunTree transport={transport} runId={runId} />
						<RunTimeline transport={transport} runId={runId} />
					</>
				) : (
					<p className="hint">Run the spec, or select a run.</p>
				)}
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

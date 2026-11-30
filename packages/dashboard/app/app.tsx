/**
 * The app: the run list on the left and, for the selected run, its tree and timeline. Layer: dashboard (app)
 */

import { httpTransport } from "@esteira/http";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
	DashboardStyles,
	RunActions,
	RunList,
	RunTimeline,
	RunTree,
} from "../src";

// The answer the refund approval takes: the wait knows no schema, so the app says it.
const approvalSchema = {
	type: "object",
	required: ["reviewer"],
	properties: {
		reviewer: { type: "string", title: "Reviewer" },
		approved: { type: "boolean", title: "Approved", default: true },
	},
};

const transport = httpTransport(`${location.origin}/api`);

function App() {
	const [runId, setRunId] = useState<string>();
	return (
		<>
			<DashboardStyles />
			<main
				className="esteira-dash"
				style={{
					display: "grid",
					gridTemplateColumns: "1fr 1fr",
					gap: 16,
					padding: 16,
					minHeight: "100vh",
				}}
			>
				<RunList transport={transport} onSelect={setRunId} />
				<div>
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
						<p className="ed-muted">Select a run.</p>
					)}
				</div>
			</main>
		</>
	);
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

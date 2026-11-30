/**
 * RunActions: what an operator does with one run: answer its waits (approve or reject), retry a failed run,
 * cancel (compensate) a suspended or failed one after a confirmation. Layer: dashboard
 */
import { useState } from "react";
import type { Command, JSONSchema, RunRecord, Transport } from "./types";
import { useRunRecord } from "./use-run";
import { WaitCard } from "./wait-card";

/** Props of RunActions. */
export interface RunActionsProps {
	/** Where the run comes from and where the actions go. */
	transport: Transport;
	/** The run to act on. */
	runId: string;
	/**
	 * The JSON Schema of the answer of each wait, by wait path (a map item path may use "~" for "~3": "items/~/ok").
	 * Without one, the wait gets a JSON textarea.
	 */
	schemas?: Record<string, JSONSchema>;
	/** What Approve sends when the form or textarea gives nothing (default { approved: true }). */
	approvePayload?: unknown;
	/** What Reject sends (default { approved: false }); the form values lie under it. */
	rejectPayload?: unknown;
	/** Called with the run after each action that worked. */
	onChange?(run: RunRecord): void;
}

const schemaFor = (schemas: RunActionsProps["schemas"], path: string) =>
	schemas?.[path] ?? schemas?.[path.replace(/~\d+/g, "~")];

/**
 * The actions of one run. Approve and Reject send a signal to each wait the run is suspended at (the payload is
 * validated by the wait on the server, whose message is shown when it refuses); Retry shows for a run in error;
 * Cancel runs the undo steps of a suspended or failed run and asks for confirmation first.
 * @example
 * <RunActions transport={transport} runId="r1" schemas={{ approval: approvalSchema }} />
 */
export function RunActions({
	transport,
	runId,
	schemas,
	approvePayload = { approved: true },
	rejectPayload = { approved: false },
	onChange,
}: RunActionsProps) {
	const { record, error, setRecord } = useRunRecord(transport, runId);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string>();
	const [confirming, setConfirming] = useState(false);
	async function send(command: Command) {
		setBusy(true);
		setFailure(undefined);
		const reply = await transport.request(command);
		setBusy(false);
		setConfirming(false);
		if (reply.type === "error") return setFailure(reply.error.message);
		if (reply.type !== "run" || !reply.run) return;
		setRecord(reply.run);
		onChange?.(reply.run);
	}
	if (!record)
		return (
			<section className="esteira-dash">
				{error && (
					<p className="ed-error" role="alert">
						{error}
					</p>
				)}
			</section>
		);
	const canCancel = record.status === "suspended" || record.status === "error";
	return (
		<section className="esteira-dash" aria-label={`Actions of ${runId}`}>
			{(failure ?? error) && (
				<p className="ed-error" role="alert">
					{failure ?? error}
				</p>
			)}
			{record.status === "suspended" &&
				record.waits.map((wait) => (
					<WaitCard
						key={wait.token}
						wait={wait}
						schema={schemaFor(schemas, wait.path)}
						approvePayload={approvePayload}
						rejectPayload={rejectPayload}
						busy={busy}
						answer={(target, payload) =>
							void send({ type: "signal", token: target.token, payload })
						}
					/>
				))}
			<div className="ed-actions">
				<span className="ed-badge" data-status={record.status}>
					{record.status}
				</span>{" "}
				{record.status === "error" && record.error && (
					<span className="ed-error">{record.error.message} </span>
				)}
				{record.status === "error" && (
					<button
						type="button"
						disabled={busy}
						onClick={() => void send({ type: "retry", runId })}
					>
						Retry
					</button>
				)}
				{canCancel && !confirming && (
					<button
						type="button"
						className="ed-danger"
						disabled={busy}
						onClick={() => setConfirming(true)}
					>
						Cancel run
					</button>
				)}
				{confirming && (
					<span role="alertdialog" aria-label="Confirm cancel">
						Cancel this run and run its undo steps?{" "}
						<button
							type="button"
							className="ed-danger"
							disabled={busy}
							onClick={() => void send({ type: "cancel", runId })}
						>
							Confirm cancel
						</button>{" "}
						<button type="button" onClick={() => setConfirming(false)}>
							Keep run
						</button>
					</span>
				)}
			</div>
		</section>
	);
}

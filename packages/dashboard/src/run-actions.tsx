/**
 * RunActions: what an operator does with one run: answer its waits (approve or reject), retry a failed run,
 * cancel (compensate) a suspended or failed one after a confirmation. Layer: dashboard
 */
import { useState } from "react";
import type { Command, JSONSchema, RunRecord, Transport } from "./types";
import { useRunRecord } from "./use-run";
import { WaitCard } from "./wait-card";

type Wait = RunRecord["waits"][number];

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

/** The requests of the actions: one at a time, the failure of the last one, the refusal of each wait. */
function useActions(
	props: RunActionsProps,
	setRecord: (run: RunRecord) => void,
) {
	const { transport, onChange } = props;
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string>();
	const [refusals, setRefusals] = useState<Record<string, string>>({});
	async function request(command: Command): Promise<string | undefined> {
		setBusy(true);
		setFailure(undefined);
		const reply = await transport.request(command);
		setBusy(false);
		if (reply.type === "error") return reply.error.message;
		if (reply.type !== "run" || !reply.run) return undefined;
		setRecord(reply.run);
		onChange?.(reply.run);
	}
	const send = async (command: Command) => setFailure(await request(command));
	// A refused answer (the validate of the wait threw) stays on its card, with the form kept for a new try.
	const answer = async (wait: Wait, payload: unknown) => {
		const refusal = await request({
			type: "signal",
			token: wait.token,
			payload,
		});
		setRefusals(({ [wait.token]: _old, ...rest }) =>
			refusal === undefined ? rest : { ...rest, [wait.token]: refusal },
		);
	};
	return { busy, failure, refusals, send, answer };
}

type Actions = ReturnType<typeof useActions>;

function Alert({ message }: { message: string | undefined }) {
	if (!message) return null;
	return (
		<p className="ed-error" role="alert">
			{message}
		</p>
	);
}

/** Cancel run, then a confirmation before the undo steps run. */
function CancelControl({
	actions,
	runId,
}: {
	actions: Actions;
	runId: string;
}) {
	const [confirming, setConfirming] = useState(false);
	const confirm = async () => {
		await actions.send({ type: "cancel", runId });
		setConfirming(false);
	};
	if (!confirming)
		return (
			<button
				type="button"
				className="ed-danger"
				disabled={actions.busy}
				onClick={() => setConfirming(true)}
			>
				Cancel run
			</button>
		);
	return (
		<span role="alertdialog" aria-label="Confirm cancel">
			Cancel this run and run its undo steps?{" "}
			<button
				type="button"
				className="ed-danger"
				disabled={actions.busy}
				onClick={() => void confirm()}
			>
				Confirm cancel
			</button>{" "}
			<button type="button" onClick={() => setConfirming(false)}>
				Keep run
			</button>
		</span>
	);
}

/** The status of the run, its error, Retry for a failed run and Cancel for a suspended or failed one. */
function ActionBar({
	actions,
	record,
}: {
	actions: Actions;
	record: RunRecord;
}) {
	const failed = record.status === "error";
	const canCancel = failed || record.status === "suspended";
	return (
		<div className="ed-actions">
			<span className="ed-badge" data-status={record.status}>
				{record.status}
			</span>{" "}
			{failed && record.error && (
				<span className="ed-error">{record.error.message} </span>
			)}
			{failed && (
				<button
					type="button"
					disabled={actions.busy}
					onClick={() =>
						void actions.send({ type: "retry", runId: record.runId })
					}
				>
					Retry
				</button>
			)}
			{canCancel && <CancelControl actions={actions} runId={record.runId} />}
		</div>
	);
}

/**
 * The actions of one run. Approve and Reject send a signal to each wait the run is suspended at; the wait
 * validates the payload on the server, and when it refuses it the run stays suspended and the message shows on
 * the card of the wait, with the form kept. Retry shows for a run in error; Cancel runs the undo steps of a
 * suspended or failed run and asks for confirmation first.
 * @example
 * <RunActions transport={transport} runId="r1" schemas={{ approval: approvalSchema }} />
 */
export function RunActions(props: RunActionsProps) {
	const { runId, schemas, approvePayload = { approved: true } } = props;
	const { rejectPayload = { approved: false } } = props;
	const { record, error, setRecord } = useRunRecord(props.transport, runId);
	const actions = useActions(props, setRecord);
	if (!record)
		return (
			<section className="esteira-dash">
				<Alert message={error} />
			</section>
		);
	const waits = record.status === "suspended" ? record.waits : [];
	return (
		<section className="esteira-dash" aria-label={`Actions of ${runId}`}>
			<Alert message={actions.failure ?? error} />
			{waits.map((wait) => (
				<WaitCard
					key={wait.token}
					wait={wait}
					schema={schemaFor(schemas, wait.path)}
					approvePayload={approvePayload}
					rejectPayload={rejectPayload}
					busy={actions.busy}
					refusal={actions.refusals[wait.token]}
					answer={(target, payload) => void actions.answer(target, payload)}
				/>
			))}
			<ActionBar actions={actions} record={record} />
		</section>
	);
}

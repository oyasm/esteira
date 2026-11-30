/**
 * The interactive screens on Ink: the only module that imports ink and react. Loaded with a dynamic import
 * in an interactive terminal, so plain and colored output never load React. Every screen is mounted on the
 * Io's streams, and unmounted (raw mode off) before its promise settles. Layer: cli
 */
import { render } from "ink";
import type { ReactElement } from "react";
import type { Session } from "../session";
import type { LiveResult, Rich } from "./contract";
import { Prompt, type PromptAnswer } from "./Prompt";
import { RunScreen } from "./RunScreen";
import { Select } from "./Select";

/** Mounts a screen, waits until it exits, and gives what it answered. */
async function mount<T>(
	s: Session,
	screen: (done: (value: T) => void) => ReactElement,
): Promise<T> {
	let answer!: T;
	const app = render(
		screen((value) => {
			answer = value;
		}),
		{
			stdout: s.io.stdout as NodeJS.WriteStream,
			stdin: s.io.stdin as NodeJS.ReadStream,
			stderr: (s.io.stderr ?? s.io.stdout) as NodeJS.WriteStream,
			exitOnCtrlC: false,
			patchConsole: true,
		},
	);
	try {
		await app.waitUntilExit();
	} finally {
		app.unmount();
	}
	return answer;
}

/** The screens of a session. */
export function createRich(s: Session): Rich {
	return {
		select: (title, choices) =>
			mount<string | undefined>(s, (done) => (
				<Select s={s} title={title} choices={choices} onDone={done} />
			)),
		prompt: (title, options = {}) =>
			mount<PromptAnswer | undefined>(s, (done) => (
				<Prompt
					s={s}
					title={title}
					detail={options.detail}
					allowEmpty={options.allowEmpty}
					text={options.text}
					check={options.check}
					onDone={done}
				/>
			)),
		async runLive<T>(options: {
			readonly description: Parameters<Rich["runLive"]>[0]["description"];
			readonly monitor: Parameters<Rich["runLive"]>[0]["monitor"];
			readonly runId: string;
			readonly view: Parameters<Rich["runLive"]>[0]["view"];
			readonly go: (signal: AbortSignal) => Promise<T>;
		}): Promise<LiveResult<T>> {
			const controller = new AbortController();
			let interrupted = false;
			const running = options.go(controller.signal);
			await mount<void>(s, () => (
				<RunScreen
					s={s}
					description={options.description}
					view={options.view}
					done={running.then(
						() => undefined,
						() => undefined,
					)}
					onInterrupt={() => {
						interrupted = true;
						controller.abort();
					}}
				/>
			));
			return { outcome: await running, interrupted };
		},
	};
}

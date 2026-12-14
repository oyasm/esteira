/** Types of retry.until: the parameter is annotated and checked against the output of its node. */
import { expect, test } from "bun:test";
import { pipe } from "../compose";

type Status = { done: boolean; id: string };
declare function poll(id: string): Promise<Status>;

test("retry.until types", () => {
	pipe<string>("ok")({
		status: {
			run: (s) => poll(s.input),
			retry: { times: 3, until: (st: Status) => st.done },
		},
	});
	pipe<string>("when")({
		status: {
			when: () => true,
			run: (s) => poll(s.input),
			retry: { times: 3, until: (st: Status) => st.done },
		},
	});
	pipe<string[]>("map")({
		all: {
			map: (s) => s.input,
			run: {
				run: (s: { input: string }) => poll(s.input),
				retry: { times: 1, until: (st: Status) => st.done },
			},
		},
	});
	expect(() =>
		pipe<string[]>("map-level")({
			// @ts-expect-error a map takes no retry.until: it goes on the run of each item
			all: {
				map: (s) => s.input,
				run: (s: { input: string }) => poll(s.input),
				retry: { times: 1, until: (list: Status[]) => list.length > 0 },
			},
		}),
	).toThrow();
	pipe<string>("wrong")({
		status: {
			run: (s) => poll(s.input),
			// @ts-expect-error the parameter must accept the output (Status)
			retry: { times: 3, until: (n: number) => n > 0 },
		},
	});
	pipe<string>("unannotated")({
		status: {
			run: (s) => poll(s.input),
			// @ts-expect-error an unannotated parameter is never, which the check refuses
			retry: { times: 3, until: (st) => st.done },
		},
	});
});

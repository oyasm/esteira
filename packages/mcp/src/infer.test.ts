import { describe, expect, test } from "bun:test";
import { validateSpec } from "@esteira/core/spec";
import { ghostRegistry } from "@esteira/ui-model";
import { manifestOfNames, requiredNames } from "./infer";

const every = {
	name: "every",
	input: "order",
	stages: [
		{
			a: {
				use: "f",
				codec: "dates",
				retry: { times: 1, when: "transient" },
				undo: { use: "release" },
			},
		},
		{ b: { wait: { validate: "decision" } } },
		{ c: { pipe: "enrich", from: "$a" } },
		{ d: { map: "$input.list", run: { use: "f", from: "$input" } } },
		{ e: { when: "$a", run: { use: "g" } } },
	],
};

describe("requiredNames", () => {
	test("reads every kind of name, each once", () => {
		expect(requiredNames(every)).toEqual({
			functions: ["f", "release", "decision", "g"],
			pipes: ["enrich"],
			codecs: ["dates"],
			retryWhen: ["transient"],
			schemas: ["order"],
		});
	});

	test("a spec that is not a spec asks for nothing", () => {
		const none = {
			functions: [],
			pipes: [],
			codecs: [],
			retryWhen: [],
			schemas: [],
		};
		expect(requiredNames(null)).toEqual(none);
		expect(requiredNames({ name: "x", stages: "no" })).toEqual(none);
	});
});

describe("manifestOfNames", () => {
	test("its ghosts satisfy the spec the names came from", () => {
		const manifest = manifestOfNames(requiredNames(every));
		expect(validateSpec(every, ghostRegistry(manifest))).toEqual([]);
	});

	test("a ghost pipe mounts in a sync pipe", () => {
		const sync = {
			name: "s",
			mode: "sync",
			stages: [{ a: { pipe: "inner" } }],
		};
		const manifest = manifestOfNames(requiredNames(sync));
		expect(validateSpec(sync, ghostRegistry(manifest))).toEqual([]);
	});
});

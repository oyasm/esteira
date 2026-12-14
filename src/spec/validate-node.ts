/**
 * Validation of one node of a spec: which kind it is, the keys that kind accepts, and its body.
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import type { Mode } from "../types";
import { FORBIDDEN } from "./paths";
import { checkPolicy } from "./validate-policy";
import { checkPipeRef, checkUse } from "./validate-refs";
import {
	allowedKeys,
	at,
	CASE_FORBIDDEN,
	checkSettle,
	hasOwnKey,
	isCount,
	KINDS,
	listKeys,
	POLICY,
	SHAPE_DEFS,
	SPEC_SHAPES,
	type SpecShape,
	type Walker,
} from "./validate-shared";
import { checkCondition, checkTemplate } from "./validate-template";
import { checkSleepNode, checkWaitNode } from "./validate-wait";

/** Where a node sits: its JSON pointer, its path in the pipe, the steps it can read and its mode. */
interface Site {
	readonly pointer: string;
	readonly path: string;
	readonly avail: ReadonlySet<string>;
	readonly mode: Mode;
}

type Shape = Record<string, unknown>;

/** The one kind a node is, or undefined after reporting why it has none (or several, or is opaque). */
function kindOf(w: Walker, node: Shape, site: Site): SpecShape | undefined {
	const { pointer, path } = site;
	const kinds = KINDS.filter((kind) => Object.hasOwn(node, kind));
	if (kinds.includes("opaque")) {
		w.issue(
			"opaque_node",
			at(pointer, "opaque"),
			"an opaque node comes from toJSON() and cannot be loaded",
			path,
		);
		return undefined;
	}
	const [kind] = kinds;
	if (kinds.length === 1 && kind !== undefined && kind !== "opaque")
		return kind;
	w.issue(
		"invalid_shape",
		pointer,
		kinds.length === 0
			? `a node needs one of the keys ${listKeys(SPEC_SHAPES, "or")}`
			: `a node has only one of the keys ${listKeys(SPEC_SHAPES, "and")} (found ${kinds.join(", ")})`,
		path,
	);
	return undefined;
}

function checkKeys(w: Walker, node: Shape, kind: SpecShape, site: Site): void {
	const allowed = allowedKeys(kind);
	for (const key of Object.keys(node)) {
		if (allowed.includes(key)) continue;
		const where = at(site.pointer, key);
		if (POLICY.includes(key))
			w.issue(
				"invalid_policy",
				where,
				`${key} is not accepted on a ${kind} node`,
				site.path,
			);
		else
			w.issue(
				"invalid_shape",
				where,
				kind === "when" && key === "then"
					? 'a when has no "then" (removed): write its target as "run"'
					: `unknown key "${key}" (a ${kind} node accepts ${allowed.join(", ")})`,
				site.path,
			);
	}
}

function checkFrom(w: Walker, node: Shape, site: Site): void {
	if (Object.hasOwn(node, "from"))
		checkTemplate(
			w,
			node.from,
			at(site.pointer, "from"),
			site.path,
			site.avail,
		);
}

function checkPipeNode(w: Walker, node: Shape, site: Site): void {
	const ref = node.pipe;
	const where = at(site.pointer, "pipe");
	if (typeof ref === "string")
		checkPipeRef(w, ref, where, site.path, site.mode);
	else if (isPlainObject(ref)) w.pipe(ref, where, `${site.path}/`, site.mode);
	else
		w.issue(
			"invalid_shape",
			where,
			"pipe must be the name of a registered pipe or an inline pipe spec",
			site.path,
		);
	checkFrom(w, node, site);
}

function isForbiddenCase(name: string): boolean {
	return (
		name === "" ||
		CASE_FORBIDDEN.test(name) ||
		name.startsWith("$") ||
		name.startsWith("~") ||
		FORBIDDEN.has(name)
	);
}

function checkCases(w: Walker, cases: unknown, site: Site): void {
	const where = at(site.pointer, "cases");
	if (!isPlainObject(cases) || Object.keys(cases).length === 0) {
		w.issue(
			"invalid_shape",
			where,
			"a strategy needs at least one case",
			site.path,
		);
		return;
	}
	for (const [name, value] of Object.entries(cases)) {
		const cp = at(where, name);
		const casePath = `${site.path}:${name}`;
		if (isForbiddenCase(name))
			w.issue(
				"invalid_name",
				cp,
				`the case name "${name}" cannot be empty, contain / : + ( ) nor start with $ or ~`,
				casePath,
			);
		else w.node(value, cp, casePath, site.avail, site.mode);
	}
}

function checkStrategyNode(w: Walker, node: Shape, site: Site): void {
	checkCondition(
		w,
		node.strategy,
		at(site.pointer, "strategy"),
		site.path,
		site.avail,
	);
	checkCases(w, node.cases, site);
	if (!Object.hasOwn(node, "otherwise")) return;
	const where = at(site.pointer, "otherwise");
	if (hasOwnKey(node.cases, "otherwise"))
		w.issue(
			"invalid_shape",
			where,
			'a case named "otherwise" cannot be used with otherwise',
			site.path,
		);
	w.node(
		node.otherwise,
		where,
		`${site.path}:otherwise`,
		site.avail,
		site.mode,
	);
}

/**
 * A policy written on the when itself goes on its run target, so the target must take policy and must not
 * carry one of its own.
 */
function checkWhenPolicy(w: Walker, node: Shape, site: Site): void {
	const key = POLICY.find((name) => Object.hasOwn(node, name));
	const target = node.run;
	if (key === undefined || !isPlainObject(target)) return;
	const where = at(site.pointer, key);
	const inner = KINDS.find((kind) => Object.hasOwn(target, kind));
	if (
		inner === "opaque" ||
		(inner !== undefined && !SHAPE_DEFS[inner].takesWhenPolicy)
	)
		w.issue(
			"invalid_policy",
			where,
			`${key} on a when needs a use, pipe or value in run, not a ${inner}`,
			site.path,
		);
	else if (givenBoth(node, target))
		w.issue(
			"invalid_policy",
			where,
			"the policy is given both on the when and in its run: use one",
			site.path,
		);
	else if (
		inner === "value" &&
		(Object.hasOwn(node, "retry") || Object.hasOwn(node, "timeout"))
	)
		w.issue(
			"invalid_policy",
			where,
			`${key} is not accepted on a when that runs a value`,
			site.path,
		);
}

/**
 * Whether the policy is on both the when and its run. undo is the exception: a run may carry its own undo
 * next to a retry or a timeout on the when (as the TypeScript literal allows); only an undo on both clashes.
 */
function givenBoth(node: Shape, target: Record<string, unknown>): boolean {
	return POLICY.some(
		(name) =>
			Object.hasOwn(target, name) &&
			(name !== "undo" || Object.hasOwn(node, "undo")),
	);
}

function checkWhenNode(w: Walker, node: Shape, site: Site): void {
	checkCondition(w, node.when, at(site.pointer, "when"), site.path, site.avail);
	if (!Object.hasOwn(node, "run"))
		w.issue("invalid_shape", site.pointer, "when needs run", site.path);
	else
		w.node(node.run, at(site.pointer, "run"), site.path, site.avail, site.mode);
	checkWhenPolicy(w, node, site);
}

/** What run reads inside a map item: the item ($input) and the state around the map ($parent). */
const ITEM_ROOTS: ReadonlySet<string> = new Set(["input", "parent"]);

function checkMapNode(w: Walker, node: Shape, site: Site): void {
	checkCondition(w, node.map, at(site.pointer, "map"), site.path, site.avail);
	if (!Object.hasOwn(node, "run"))
		w.issue("invalid_shape", site.pointer, "map needs run", site.path);
	else
		w.node(
			node.run,
			at(site.pointer, "run"),
			`${site.path}/~`,
			ITEM_ROOTS,
			site.mode,
		);
	if (node.concurrency !== undefined) {
		const where = at(site.pointer, "concurrency");
		if (site.mode === "sync")
			w.issue(
				"invalid_policy",
				where,
				"a sync pipe runs items in order: concurrency is not accepted",
				site.path,
			);
		else if (!isCount(node.concurrency, 1))
			w.issue(
				"invalid_policy",
				where,
				"concurrency must be an integer > 0",
				site.path,
			);
	}
	checkSettle(w, node, site.pointer, site.path);
}

/** The body check of each spec shape. Exhaustive over SpecShape, so a new shape fails to compile until checked. */
const CHECK_BODY: {
	readonly [S in SpecShape]: (w: Walker, node: Shape, site: Site) => void;
} = {
	use(w, node, site) {
		checkUse(w, node, site.pointer, site.path);
		checkFrom(w, node, site);
	},
	pipe: checkPipeNode,
	strategy: checkStrategyNode,
	when: checkWhenNode,
	value(w, node, site) {
		checkTemplate(
			w,
			node.value,
			at(site.pointer, "value"),
			site.path,
			site.avail,
		);
	},
	map: checkMapNode,
	wait: checkWaitNode,
	sleep: checkSleepNode,
};

/** One node of a spec: its kind, its keys, its body and its policy. */
export function checkNode(
	w: Walker,
	node: unknown,
	pointer: string,
	path: string,
	avail: ReadonlySet<string>,
	mode: Mode,
): void {
	if (!isPlainObject(node)) {
		w.issue("invalid_shape", pointer, "a node must be an object", path);
		return;
	}
	const site: Site = { pointer, path, avail, mode };
	const kind = kindOf(w, node, site);
	if (kind === undefined) return;
	checkKeys(w, node, kind, site);
	CHECK_BODY[kind](w, node, site);
	checkPolicy(w, node, pointer, path, mode);
	if (
		kind === "map" &&
		isPlainObject(node.retry) &&
		node.retry.until !== undefined
	)
		w.issue(
			"invalid_policy",
			`${pointer}/retry/until`,
			"a map takes no retry.until: put it on the run of each item",
			path,
		);
}

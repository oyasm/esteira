/**
 * Validation of the body of a wait spec: { "wait": { "data"?: Template, "validate"?: name, "deadline"?: ms } }.
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import { checkFunctionName, checkSchemaName } from "./validate-refs";
import { at, hasOwnKey, type Walker } from "./validate-shared";
import { checkCondition, checkTemplate } from "./validate-template";

/** Where the wait sits: its JSON pointer, its path and the steps its data can read. */
interface Site {
	readonly pointer: string;
	readonly path: string;
	readonly avail: ReadonlySet<string>;
}

const WAIT_KEYS: readonly string[] = ["data", "validate", "deadline"];

/** { wait: { data?, validate?, deadline? } }: a template, a registered function, a number of ms >= 0. */
export function checkWaitNode(
	w: Walker,
	node: Record<string, unknown>,
	site: Site,
): void {
	const where = at(site.pointer, "wait");
	const body = node.wait;
	if (!isPlainObject(body)) {
		w.issue(
			"invalid_shape",
			where,
			"wait must be an object { data?, validate?, deadline? }",
			site.path,
		);
		return;
	}
	for (const key of Object.keys(body))
		if (!WAIT_KEYS.includes(key))
			w.issue(
				"invalid_shape",
				at(where, key),
				`unknown key "${key}" (wait accepts ${WAIT_KEYS.join(", ")})`,
				site.path,
			);
	if (Object.hasOwn(body, "data"))
		checkTemplate(w, body.data, at(where, "data"), site.path, site.avail);
	const validate = body.validate;
	if (
		typeof validate === "string" &&
		!hasOwnKey(w.registry.functions, validate) &&
		hasOwnKey(w.registry.schemas, validate)
	)
		checkSchemaName(w, validate, at(where, "validate"), site.path, "validate");
	else if (Object.hasOwn(body, "validate"))
		checkFunctionName(
			w,
			body.validate,
			at(where, "validate"),
			site.path,
			"validate",
		);
	checkDeadline(w, body.deadline, at(where, "deadline"), site.path);
}

/** { sleep: { for: ms } | { until: path or Expr } }: one key, a number of ms >= 0 or a condition over the state. */
export function checkSleepNode(
	w: Walker,
	node: Record<string, unknown>,
	site: Site,
): void {
	const where = at(site.pointer, "sleep");
	const body = node.sleep;
	const keys = isPlainObject(body) ? Object.keys(body) : [];
	if (
		!isPlainObject(body) ||
		keys.length !== 1 ||
		(keys[0] !== "for" && keys[0] !== "until")
	) {
		w.issue(
			"invalid_shape",
			where,
			"sleep must be { for: ms } or { until: path or expression }",
			site.path,
		);
		return;
	}
	if (keys[0] === "for") {
		const ms = body.for;
		if (!(typeof ms === "number" && Number.isFinite(ms) && ms >= 0))
			w.issue(
				"invalid_shape",
				at(where, "for"),
				"sleep.for must be a number of ms >= 0",
				site.path,
			);
		return;
	}
	checkCondition(w, body.until, at(where, "until"), site.path, site.avail);
}

function checkDeadline(
	w: Walker,
	deadline: unknown,
	pointer: string,
	path: string,
): void {
	if (deadline === undefined) return;
	if (
		typeof deadline === "number" &&
		Number.isFinite(deadline) &&
		deadline >= 0
	)
		return;
	w.issue(
		"invalid_shape",
		pointer,
		"deadline must be a number of ms >= 0",
		path,
	);
}

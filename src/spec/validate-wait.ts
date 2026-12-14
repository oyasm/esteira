/**
 * Validation of the body of a wait spec: { "wait": { "data"?: Template, "validate"?: name, "deadline"?: ms } }.
 * Layer: spec
 */
import { isPlainObject } from "../declare/nodes";
import { checkFunctionName, checkSchemaName } from "./validate-refs";
import { at, hasOwnKey, type Walker } from "./validate-shared";
import { checkTemplate } from "./validate-template";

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

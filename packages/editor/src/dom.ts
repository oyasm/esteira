/**
 * The DOM of the tests: a happy-dom window installed as the globals React reads, loaded before every test
 * file (bunfig.toml). Layer: editor (tests)
 */
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/" });
const globals = [
	"window",
	"document",
	"navigator",
	"Node",
	"Element",
	"HTMLElement",
	"HTMLInputElement",
	"HTMLSelectElement",
	"HTMLButtonElement",
	"Event",
	"MouseEvent",
	"KeyboardEvent",
	"FocusEvent",
	"InputEvent",
	"DragEvent",
	"MutationObserver",
	"getComputedStyle",
	"requestAnimationFrame",
	"cancelAnimationFrame",
] as const;
for (const name of globals)
	Object.defineProperty(globalThis, name, {
		value: name === "window" ? window : Reflect.get(window, name),
		configurable: true,
		writable: true,
	});
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
	value: true,
	writable: true,
});

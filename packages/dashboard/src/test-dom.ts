/**
 * Test preload: registers a happy-dom window as the globals React DOM needs, before any test imports it.
 * Layer: dashboard (tests only)
 */
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/" });
const globals: Record<string, unknown> = {
	window,
	document: window.document,
	navigator: window.navigator,
	HTMLElement: window.HTMLElement,
	HTMLInputElement: window.HTMLInputElement,
	HTMLSelectElement: window.HTMLSelectElement,
	HTMLTextAreaElement: window.HTMLTextAreaElement,
	Element: window.Element,
	Node: window.Node,
	Event: window.Event,
	MouseEvent: window.MouseEvent,
	getComputedStyle: window.getComputedStyle.bind(window),
	IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [key, value] of Object.entries(globals)) {
	Object.defineProperty(globalThis, key, {
		value,
		configurable: true,
		writable: true,
	});
}

// Live events reach components between act() calls; the warning about that is noise here.
const logError = console.error;
console.error = (...args: unknown[]) => {
	if (!String(args[0]).includes("not wrapped in act")) logError(...args);
};

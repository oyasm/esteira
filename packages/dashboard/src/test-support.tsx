/**
 * Helpers of the component tests: mount into the happy-dom document inside act(), wait for what an effect
 * will show, change a field like a user. Layer: dashboard (tests only)
 */
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

/** A mounted component and the function that removes it. */
export interface Mounted {
	container: HTMLElement;
	unmount(): Promise<void>;
}

const open: Mounted[] = [];

/** Mounts the element and returns its container; cleanup() (afterEach) removes everything rendered this way. */
export async function render(element: ReactNode): Promise<HTMLElement> {
	const mounted = await mount(element);
	open.push(mounted);
	return mounted.container;
}

/** Unmounts what render() mounted. */
export async function cleanup(): Promise<void> {
	for (const mounted of open.splice(0)) await mounted.unmount();
}

/** Renders the element into the document body and lets its first effects run. */
export async function mount(element: ReactNode): Promise<Mounted> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	await act(async () => root.render(element));
	return {
		container,
		unmount: async () => {
			await act(async () => root.unmount());
			container.remove();
		},
	};
}

/** Lets pending promises and timers settle (inside act, so React flushes the state they set). */
export async function settle(ms = 20): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
}

/** Settles until check() holds (it throws or returns false until then); fails after about a second. */
export async function waitFor(check: () => unknown): Promise<void> {
	let last: unknown;
	for (let attempt = 0; attempt < 50; attempt++) {
		try {
			if ((await check()) !== false) return;
		} catch (error) {
			last = error;
		}
		await settle(20);
	}
	throw last ?? new Error("waitFor: the condition never held");
}

/** Clicks an element inside act. */
export async function click(element: Element): Promise<void> {
	await act(async () => {
		element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
}

/** Sets the value of an input, textarea or select the way a user would, and fires the event React listens to. */
export async function change(
	field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
	value: string,
): Promise<void> {
	const proto = Object.getPrototypeOf(field);
	Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, value);
	await act(async () => {
		field.dispatchEvent(
			new Event(field instanceof HTMLSelectElement ? "change" : "input", {
				bubbles: true,
			}),
		);
	});
}

/** The first element matching the selector, or a failure that names it. */
export function need<T extends Element = HTMLElement>(
	root: ParentNode,
	selector: string,
): T {
	const found = root.querySelector<T>(selector);
	if (!found) throw new Error(`no element matches ${selector}`);
	return found;
}

/** The first button whose text is label. */
export function button(root: ParentNode, label: string): HTMLButtonElement {
	const found = [...root.querySelectorAll("button")].find(
		(b) => b.textContent === label,
	);
	if (!found) throw new Error(`no button "${label}"`);
	return found;
}

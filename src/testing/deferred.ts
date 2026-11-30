/**
 * deferred(): a promise with its resolve and reject exposed, for tests that stop a step mid-run.
 * Layer: testing.
 */

/** A promise with its resolve and reject exposed, for stopping a step mid-run and answering "where is it?". */
export interface Deferred<T> {
	/** The promise to return from a step. */
	readonly promise: Promise<T>;
	/** Resolves the promise (once). */
	resolve(value: T | PromiseLike<T>): void;
	/** Rejects the promise (once). */
	reject(reason?: unknown): void;
	/** True after the first resolve or reject; later calls are ignored. */
	readonly settled: boolean;
}

/**
 * A promise to resolve or reject from the test: a step that returns it stays running until you do.
 * @example
 * const gate = deferred<number>();
 * const running = p.run(1, { replace: { charge: () => gate.promise } });
 * // ...assert the run is at "charge"...
 * gate.resolve(42);
 */
export function deferred<T = void>(): Deferred<T> {
	let settled = false;
	let resolvePromise!: (value: T | PromiseLike<T>) => void;
	let rejectPromise!: (reason?: unknown) => void;
	const promise = new Promise<T>((resolve, reject) => {
		resolvePromise = resolve;
		rejectPromise = reject;
	});
	return {
		promise,
		resolve(value) {
			if (settled) return;
			settled = true;
			resolvePromise(value);
		},
		reject(reason) {
			if (settled) return;
			settled = true;
			rejectPromise(reason);
		},
		get settled() {
			return settled;
		},
	};
}

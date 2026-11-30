/** A promise with its resolve and reject exposed, for stopping a step mid-run and answering "where is it?". */
export interface Deferred<T> {
	readonly promise: Promise<T>;
	resolve(value: T | PromiseLike<T>): void;
	reject(reason?: unknown): void;
	/** True after the first resolve or reject; later calls are ignored. */
	readonly settled: boolean;
}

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

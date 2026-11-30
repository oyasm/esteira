/**
 * esteira/testing: helpers for tests of pipes. They return plain data and have no matchers of their own,
 * so they work the same in bun:test, vitest and jest.
 * Layer: testing.
 */
export { type ManualClock, manualClock } from "../exec/clock";
export { type Deferred, deferred } from "./deferred";
export { type EventRecorder, recordEvents } from "./record";
export {
	type Walker,
	type WalkPause,
	type WalkState,
	type WalkStep,
	walker,
} from "./walker";

/**
 * The one live connection of a Transport: every component and hook of the dashboard that follows events
 * listens here, and the hub keeps a single unfiltered Transport.subscribe open while anyone listens, routing
 * each event to the listeners on the client. A browser over HTTP/1.1 allows 6 connections per host, so one
 * stream per component would starve the requests. Layer: dashboard
 */
import type { RunEvent, Transport } from "./types";

type Listener = (event: RunEvent) => void;

interface Hub {
	listeners: Set<Listener>;
	close?: () => void;
}

const hubs = new WeakMap<Transport, Hub>();

function hubOf(transport: Transport): Hub {
	const found = hubs.get(transport);
	if (found) return found;
	const hub: Hub = { listeners: new Set() };
	hubs.set(transport, hub);
	return hub;
}

function dispatch(hub: Hub, event: RunEvent): void {
	for (const listener of [...hub.listeners]) listener(event);
}

/**
 * Calls listener with every live event of the transport; returns the function that stops it. The stream opens
 * with the first listener and closes once none is left; the close waits a microtask, so a component that
 * unmounts and mounts again in the same commit keeps the stream.
 */
export function listen(transport: Transport, listener: Listener): () => void {
	const hub = hubOf(transport);
	hub.listeners.add(listener);
	hub.close ??= transport.subscribe({}, (event) => dispatch(hub, event));
	return () => {
		hub.listeners.delete(listener);
		queueMicrotask(() => {
			if (hub.listeners.size > 0) return;
			hub.close?.();
			hub.close = undefined;
		});
	};
}

/** As listen, for the events of one run only. */
export function listenRun(
	transport: Transport,
	runId: string,
	listener: Listener,
): () => void {
	return listen(transport, (event) => {
		if (event.runId === runId) listener(event);
	});
}

/**
 * The registry of the golden specs (tests/golden), one export per name, for the modules generated in the
 * equivalence test to import.
 * Layer: packages (codegen), test fixture.
 */
import { specRegistry } from "../../../../tests/golden/pipes";

export const registry = specRegistry;
export const {
	findUser,
	fetchOrders,
	awaitReview,
	payPix,
	payManual,
	build,
	double,
	release,
} = specRegistry.functions;
export const { enrich, pay } = specRegistry.pipes;
export const { receipt } = specRegistry.codecs;

/** Type names of the doubler spec, for the case that passes typeNames. */
export type DoublerIn = { n: number; big: boolean };
export type DoublerOut = { twice: number; big?: number };

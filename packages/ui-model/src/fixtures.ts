/**
 * A spec and a manifest for the tests of the model: one of each kind of block. Layer: ui-model
 */
import type { PipeSpec } from "@esteira/core/spec";
import type { RegistryManifest } from "./types";

export const spec: PipeSpec = {
	name: "checkout",
	stages: [
		{ user: { use: "findUser", from: "$input.userId" } },
		{
			parallel: {
				profile: { pipe: "enrich", from: "$user" },
				orders: { use: "fetchOrders", from: { userId: "$user.id" } },
			},
			concurrency: 2,
		},
		{
			review: {
				when: { gt: ["$profile.score", 1] },
				run: { use: "awaitReview" },
			},
		},
		{
			payment: {
				strategy: "$orders.method",
				cases: {
					pix: { use: "payPix" },
					card: { pipe: "pay", from: "$orders" },
				},
				otherwise: { use: "payManual" },
			},
		},
		{
			charges: {
				map: "$orders.items",
				run: { use: "charge", from: "$parent.user" },
			},
		},
		{ result: { value: { id: "$user.id", ok: "$payment" } } },
	],
};

export const manifest: RegistryManifest = {
	functions: {
		findUser: {
			title: "Find user",
			output: {
				type: "object",
				properties: { id: { type: "string" }, tier: { type: "string" } },
			},
		},
		fetchOrders: {
			output: { type: "object", properties: { method: { type: "string" } } },
		},
		awaitReview: {},
		payPix: {},
		payManual: {},
		charge: { output: { type: "number" } },
	},
	pipes: { enrich: {}, pay: {} },
	codecs: ["receipt"],
	retryWhen: ["transient"],
};

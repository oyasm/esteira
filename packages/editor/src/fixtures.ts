/**
 * A spec with one block of every kind and its manifest, for the tests and the example app. Layer: editor
 */
import type { PipeSpec } from "@esteira/core/spec";
import type { RegistryManifest } from "@esteira/ui-model";

export const manifest: RegistryManifest = {
	functions: {
		findUser: {
			title: "Find user",
			description: "Reads a user by id.",
			output: {
				type: "object",
				properties: { id: { type: "string" }, score: { type: "number" } },
			},
		},
		fetchOrders: {
			output: {
				type: "object",
				properties: { method: { type: "string" }, items: { type: "array" } },
			},
		},
		review: {},
		payPix: {},
		payCard: {},
		payManual: {},
		charge: { output: { type: "number" } },
		refund: {},
		approve: {},
	},
	pipes: { enrich: {} },
	codecs: ["receipt"],
	retryWhen: ["transient"],
};

export const spec: PipeSpec = {
	name: "checkout",
	stages: [
		{
			user: { use: "findUser", from: "$input.userId", undo: { use: "refund" } },
		},
		{
			parallel: {
				profile: { pipe: "enrich", from: "$user" },
				orders: { use: "fetchOrders", from: { userId: "$user.id" } },
			},
			concurrency: 2,
		},
		{
			reviewed: { when: { gt: ["$profile.score", 1] }, run: { use: "review" } },
		},
		{
			payment: {
				strategy: "$orders.method",
				cases: { pix: { use: "payPix" }, card: { use: "payCard" } },
				otherwise: { use: "payManual" },
			},
		},
		{
			charges: { map: "$orders.items", run: { use: "charge" }, concurrency: 2 },
		},
		{
			approval: {
				wait: {
					data: { user: "$user.id" },
					validate: "approve",
					deadline: 60000,
				},
			},
		},
		{
			receipt: {
				pipe: {
					name: "receipt",
					stages: [{ total: { value: "$parent.charges" } }],
				},
			},
		},
		{ result: { value: { id: "$user.id", paid: "$payment" } } },
	],
};

/**
 * Demo do CLI da esteira: uma loja com cinco pipes, cada uma mostrando um recurso.
 *
 *   pedido     validação, etapas em paralelo, escolha do pagamento (strategy), retry no cartão,
 *              reserva de estoque com undo (compensação quando o pagamento falha) e e-mail condicional
 *   lote       map sobre uma lista de pedidos, 3 de cada vez: a barra de progresso ao vivo
 *   reembolso  espera a aprovação de uma pessoa (wait) e retoma com a resposta
 *   relatorio  pipe síncrona
 *   frete      funções registradas: `esteira json` escreve a spec JSON completa
 *
 * Os atrasos (sleep) existem só para a execução ao vivo ser visível. O roteiro está em ROTEIRO.md.
 * Este módulo só declara e exporta as pipes: importá-lo não roda nada.
 */

import { pipe } from "../../src";
import type { Registry } from "../../src/spec";

// ─── tipos ──────────────────────────────────────────────────────────────────────────────────────────

export type Metodo = "pix" | "cartao" | "boleto";

export interface Item {
	sku: string;
	qtd: number;
	preco: number;
}

export interface Pedido {
	id: string;
	cliente: string;
	email?: string;
	metodo: Metodo;
	itens: Item[];
	/** Faz o cartão ser recusado em toda tentativa (para ver retry, falha e compensação). */
	recusar?: boolean;
	/** Faz o cartão falhar só na primeira tentativa (o retry resolve). */
	instavel?: boolean;
}

// ─── erros ──────────────────────────────────────────────────────────────────────────────────────────

export class PedidoInvalido extends Error {
	override name = "PedidoInvalido";
}
export class CartaoRecusado extends Error {
	override name = "CartaoRecusado";
}
/** A entrada de uma pipe não tem a forma que ela espera (um arquivo de outra pipe, por exemplo). */
export class EntradaInvalida extends Error {
	override name = "EntradaInvalida";
}

/** Recusa uma entrada que não tem a forma esperada, dizendo qual é e onde há exemplos. */
function exigir(ok: boolean, pipe: string, forma: string): void {
	if (!ok)
		throw new EntradaInvalida(
			`a entrada não serve para "${pipe}": esperava ${forma} (exemplos em dados/${pipe}/)`,
		);
}

const objeto = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

export class EstoqueInsuficiente extends Error {
	override name = "EstoqueInsuficiente";
}

// ─── um "mundo" de mentira ──────────────────────────────────────────────────────────────────────────

/** Espera ms milissegundos, ou para quando a execução é abortada (Ctrl+C no CLI). */
const sleep = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((done, fail) => {
		const id = setTimeout(done, ms);
		signal?.addEventListener("abort", () => {
			clearTimeout(id);
			fail(signal.reason);
		});
	});

const ESTOQUE: Record<string, number> = {
	camiseta: 50,
	caneca: 20,
	adesivo: 500,
	moletom: 3,
};

const CLIENTES: Record<
	string,
	{ nome: string; nivel: "ouro" | "prata" | "novo" }
> = {
	"c-ana": { nome: "Ana Souza", nivel: "ouro" },
	"c-bruno": { nome: "Bruno Lima", nivel: "prata" },
	"c-carla": { nome: "Carla Dias", nivel: "novo" },
};

const total = (itens: readonly Item[]) =>
	Math.round(itens.reduce((soma, i) => soma + i.qtd * i.preco, 0) * 100) / 100;

// ─── pedido ─────────────────────────────────────────────────────────────────────────────────────────

/** Um pedido do começo ao fim. Rode com um arquivo de dados/pedido/. */
export const pedido = pipe<
	Pedido,
	{ pedido: string; status: string; total: number }
>("pedido")(
	{
		validar: (s) => {
			exigir(
				objeto(s.input) && Array.isArray(s.input.itens),
				"pedido",
				"{ id, cliente, metodo, itens: [...] }",
			);
			if (s.input.itens.length === 0)
				throw new PedidoInvalido("o pedido não tem itens");
			if (!CLIENTES[s.input.cliente])
				throw new PedidoInvalido(`cliente desconhecido: ${s.input.cliente}`);
			return { ...s.input, total: total(s.input.itens) };
		},
	},
	{
		parallel: {
			perfil: async (s, ctx) => {
				await sleep(350, ctx.signal);
				return (
					CLIENTES[s.validar.cliente] ?? { nome: "?", nivel: "novo" as const }
				);
			},
			estoque: async (s, ctx) => {
				await sleep(500, ctx.signal);
				const falta = s.validar.itens.find(
					(i) => (ESTOQUE[i.sku] ?? 0) < i.qtd,
				);
				if (falta)
					throw new EstoqueInsuficiente(
						`${falta.sku}: pedido ${falta.qtd}, há ${ESTOQUE[falta.sku] ?? 0}`,
					);
				return { ok: true };
			},
			frete: async (s, ctx) => {
				await sleep(250, ctx.signal);
				return s.validar.total >= 200 ? 0 : 19.9;
			},
		},
	},
	{
		desconto: (s) =>
			s.perfil.nivel === "ouro" ? 0.1 : s.perfil.nivel === "prata" ? 0.05 : 0,
	},
	{
		reserva: {
			run: async (s, ctx) => {
				await sleep(200, ctx.signal);
				return { reserva: `r-${s.validar.id}`, itens: s.validar.itens.length };
			},
			// Se algo depois falhar (o cartão, por exemplo), a reserva é desfeita: aparece "↶ undone".
			undo: async () => {
				await sleep(150);
			},
		},
	},
	{
		pagamento: {
			strategy: (s) => s.validar.metodo,
			cases: {
				pix: async (s, ctx) => {
					await sleep(300, ctx.signal);
					return { via: "pix", id: `pix-${s.validar.id}` };
				},
				cartao: {
					run: async (s, ctx) => {
						await sleep(400, ctx.signal);
						if (s.validar.recusar)
							throw new CartaoRecusado("saldo insuficiente");
						if (s.validar.instavel && ctx.attempt === 1)
							throw new CartaoRecusado("operadora fora do ar, tente de novo");
						return { via: "cartao", id: `card-${s.validar.id}` };
					},
					retry: { times: 2, delay: 300 },
				},
				boleto: async (s, ctx) => {
					await sleep(200, ctx.signal);
					return { via: "boleto", id: `bol-${s.validar.id}` };
				},
			},
		},
	},
	{
		nota: async (s, ctx) => {
			await sleep(250, ctx.signal);
			const valor = s.validar.total * (1 - s.desconto) + s.frete;
			return {
				numero: `NF-${s.validar.id.toUpperCase()}`,
				valor: Math.round(valor * 100) / 100,
			};
		},
	},
	{
		email: {
			when: (s) => s.validar.email !== undefined,
			run: async (s, ctx) => {
				await sleep(150, ctx.signal);
				return `enviado para ${s.validar.email}`;
			},
		},
	},
	{
		resultado: (s) => ({
			pedido: s.validar.id,
			status: `pago via ${s.pagamento.via}`,
			total: s.nota.valor,
		}),
	},
);

// ─── lote ───────────────────────────────────────────────────────────────────────────────────────────

export interface Entrega {
	id: string;
	cidade: string;
	/** Quanto a etiqueta demora para ser gerada, em ms. */
	ms: number;
	/** Faz esta entrega falhar. */
	falhar?: boolean;
}

/** Gera as etiquetas de várias entregas, 3 de cada vez. Rode com um arquivo de dados/lote/. */
export const lote = pipe<Entrega[], { etiquetas: number; cidades: string[] }>(
	"lote",
)(
	{
		etiquetas: {
			map: (s) => {
				exigir(
					Array.isArray(s.input) &&
						s.input.every((e) => objeto(e) && typeof e.ms === "number"),
					"lote",
					"uma lista de { id, cidade, ms }",
				);
				return s.input;
			},
			run: async (s: { input: Entrega }, ctx) => {
				await sleep(s.input.ms, ctx.signal);
				if (s.input.falhar)
					throw new Error(`CEP inválido na entrega ${s.input.id}`);
				return {
					id: s.input.id,
					etiqueta: `BR${s.input.id.replace(/\D/g, "").padStart(9, "0")}`,
				};
			},
			concurrency: 3,
		},
	},
	{
		resumo: (s) => ({
			etiquetas: s.etiquetas.length,
			cidades: [...new Set(s.input.map((e) => e.cidade))].sort(),
		}),
	},
);

// ─── reembolso ──────────────────────────────────────────────────────────────────────────────────────

export interface PedidoDeReembolso {
	pedido: string;
	valor: number;
	motivo: string;
}

/** O que a pessoa que aprova responde. */
export interface Decisao {
	aprovado: boolean;
	por: string;
}

/**
 * Para numa espera até uma pessoa aprovar. Rode com dados/reembolso/pedido-p1001.json: no terminal o CLI
 * pergunta a resposta na hora (JSON ou @dados/respostas/aprovar.json); fora dele, salve com --save e responda
 * com esteira resume ... --signal aprovacao=@dados/respostas/aprovar.json.
 */
export const reembolso = pipe<PedidoDeReembolso, string>("reembolso")(
	{
		analise: async (s, ctx) => {
			exigir(
				objeto(s.input) && typeof s.input.valor === "number",
				"reembolso",
				"{ pedido, valor, motivo }",
			);
			await sleep(300, ctx.signal);
			return { ...s.input, risco: s.input.valor > 500 ? "alto" : "baixo" };
		},
	},
	{
		aprovacao: {
			wait: {
				data: (s) => ({
					pedido: s.analise.pedido,
					valor: s.analise.valor,
					risco: s.analise.risco,
				}),
				validate: (raw: unknown): Decisao => {
					const d = raw as Partial<Decisao> | null;
					if (typeof d?.aprovado !== "boolean")
						throw new TypeError(
							'aprovado precisa ser true ou false: responda {"aprovado": true, "por": "seu nome"}',
						);
					if (typeof d.por !== "string" || d.por === "")
						throw new TypeError(
							'por precisa ser o nome de quem decidiu: responda {"aprovado": true, "por": "seu nome"}',
						);
					return { aprovado: d.aprovado, por: d.por };
				},
			},
		},
	},
	{
		estorno: {
			when: (s) => s.aprovacao.aprovado,
			run: async (s, ctx) => {
				await sleep(400, ctx.signal);
				return `est-${s.analise.pedido}`;
			},
		},
	},
	{
		resposta: (s) =>
			s.aprovacao.aprovado
				? `reembolso de R$ ${s.analise.valor} aprovado por ${s.aprovacao.por} (${s.estorno})`
				: `reembolso recusado por ${s.aprovacao.por}`,
	},
);

// ─── relatorio (síncrona) ───────────────────────────────────────────────────────────────────────────

/** Uma pipe síncrona: soma vendas por dia. Rode com dados/relatorio/semana.json. */
export const relatorio = pipe.sync<
	{ dia: string; vendas: number[] }[],
	{ total: number; melhorDia: string }
>("relatorio")(
	{
		porDia: (s) => {
			exigir(
				Array.isArray(s.input) &&
					s.input.every((d) => objeto(d) && Array.isArray(d.vendas)),
				"relatorio",
				"uma lista de { dia, vendas: [...] }",
			);
			return s.input.map((d) => ({
				dia: d.dia,
				soma: d.vendas.reduce((a, b) => a + b, 0),
			}));
		},
	},
	{
		resumo: (s) => {
			const melhor = [...s.porDia].sort((a, b) => b.soma - a.soma)[0];
			return {
				total: s.porDia.reduce((a, d) => a + d.soma, 0),
				melhorDia: melhor?.dia ?? "-",
			};
		},
	},
);

// ─── frete (funções registradas) ────────────────────────────────────────────────────────────────────

const pesar = (s: { input: { itens: Item[] } }) => {
	exigir(
		objeto(s.input) && Array.isArray(s.input.itens),
		"frete",
		"{ itens: [...] }",
	);
	return s.input.itens.reduce((kg, i) => kg + i.qtd * 0.4, 0);
};
const cotar = (s: { pesar: number }) =>
	Math.round((12 + s.pesar * 3.5) * 100) / 100;

/** Declarada com funções do registry: `esteira json loja.ts --pipe frete --strict` dá uma spec completa. */
export const frete = pipe<{ itens: Item[] }, number>("frete")(
	{ pesar },
	{ cotar: { run: cotar, retry: { times: 1 } } },
);

/** As funções que a spec JSON de frete nomeia. */
export const registry: Registry = { functions: { pesar, cotar } };

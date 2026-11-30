# Parte 1 — Declaração e tipos

Plano detalhado da Parte 1 da Esteira. Vale o plano mestre (`docs/plans/plano-mestre.md`) em caso de conflito, **exceto** onde a seção 7 deste arquivo pede mudança de contrato e o coordenador a aceitar.

## 0. Resultado da prova dos tipos (feita no planejamento) e decisão pendente

O plano mestre manda provar primeiro a inferência de `s` em lambda inline e o custo com 12 estágios, e diz: "se não fechar, a alternativa é o encadeamento, e a execução para para decisão". A prova foi feita agora, com rascunhos fora do repositório (`/private/tmp/claude-501/-Users-hoy-dev/7b4dc3e1-0b9e-4c7e-946f-faf024fef8a0/scratchpad/esteira-proof/`; o protótipo final é `prototype-chain.ts` e os casos são `prototype-chain.test-cases.ts`). Ela foi rodada em dois compiladores, ambos lidos de `/Users/hoy/dev/afora/node_modules`:

- TypeScript 5.9.3 (`typescript-language-service`), pela API do compilador: diagnósticos, tipo de cada `s` marcado e `getInstantiationCount()`;
- TypeScript 7.0.2 (`tsc` nativo) com `--extendedDiagnostics`: diagnósticos, `Instantiations` e `Check time`.

Os dois deram os mesmos diagnósticos em todos os casos comparados.

### O que foi verificado

| # | Forma | Resultado |
| --- | --- | --- |
| V1 | Variádica do mestre (`pipe(...)(r1, r2, r3)`, `R2 extends Stage<S0 & Added<R1>>`), com 3 overloads e só lambdas | **Funciona**: `s` é inferido em todos os estágios |
| V2 | Variádica, com `step(...)`, `when(...)`, `strategy(...)` ou `sub.from(...)` **a partir do 2º estágio** | **Falha**: `'s' is of type 'unknown'`, mesmo quando o 1º estágio não tem lambda. O auxiliar genérico infere o seu `S` pelo tipo contextual de retorno, e esse tipo depende de `R1`, que ainda não foi fixado. `parallel({...})` como estágio falha **até no 1º estágio** (o contexto é uma união) |
| V3 | Variádica com os 12 overloads | **Explode**: TS 5.9 morreu por falta de memória (heap de 4 GB) no exemplo do checkout; o `tsc` 7 não terminou em 120 s **nem para um pipe de 2 estágios** (com 3 overloads, o mesmo arquivo levava 0,25 s) |
| V4 | Encadeamento literal do mestre, `.step("nome", valor)`, com `valor: V` genérico | **Falha** para todo auxiliar aninhado (`when`, `strategy`, `.from`): o argumento cujo tipo é um parâmetro de tipo "nu" não passa a restrição como contexto. Com dois overloads no método (função e nó), falha do mesmo jeito, porque o TypeScript guarda em cache a inferência do auxiliar aninhado feita contra o primeiro overload |
| V5 | **Encadeamento de records de uma chave**: `.step({ nome: valor })` e `.parallel({ ... }, { concurrency })` | **Funciona em todos os casos** (lista abaixo), nos dois compiladores, desde que se sigam as regras R1 a R6 |
| V6 | Codificação `Pipe<Entry, Output, Parent, Track<Estágios, Estado, Último>, Mode>` (5 genéricos, como no contrato) sobre V5 | **Funciona**: `StepsOf`, `StateAt`, estreitamento de `Snapshot` por `at`, `runFrom` tipado e o erro de saída final em `run` |

Casos de V5 que passaram (todos com lambda inline, sem anotação): `s.input` no 1º passo; chave anterior com `Awaited`; ramos de `.parallel` vendo o estado anterior e as duas chaves depois; `enrich.from((s) => s.user)` dentro de `.parallel`; `when((s, ctx) => ..., async (s) => ...)` com saída `T | undefined`; `when(pred, pay.from((s) => s.orders))`; `strategy((s, ctx) => s.orders.method, { pix: (s) => ..., card: step(pay.from((s) => s.orders), { retry: { times: 3, delay: 200 }, timeout: 2000 }) })` com saída igual à união dos casos; `strategy` sobre `string` com `{ otherwise }`; `step((s) => new Date(), { encode: (v) => v.toISOString(), decode: (x) => new Date(x) })` com `v: Date` e `x: string`; `ctx.parent` tipado pelo 3º genérico, no passo direto e dentro de `when`; pipe síncrono montado num assíncrono.

Erros de tipo verificados em V5 (cada um com `@ts-expect-error` usado): chave repetida; chave repetida num ramo de `.parallel`; `input`; nome com `/`; record com duas chaves; record vazio; strategy sem um caso; strategy sobre `string` sem `otherwise`; leitura de passo que ainda não rodou; `async` em `pipe.sync`; pipe assíncrono montado em `pipe.sync`; `timeout` em `pipe.sync`; `concurrency` em `pipe.sync`; pipe montado cujo pai exigido não bate; saída final diferente de `Output` (erro na chamada de `run`).

Regras que fizeram V5 fechar (cada uma veio de uma variante que falhou):

- **R1.** A restrição do record de `.step` é concreta, `R extends { readonly [k: string]: Slot<S, M> } & Guard<S>`. A restrição autorreferente (`R extends StageOf<R, ...>`) quebra os auxiliares aninhados.
- **R2.** "Exatamente uma chave" é conferido num parâmetro rest condicional, `...exactlyOneKey: OneKeyCheck<R>`. Intersecção no parâmetro (`stage: R & One<R>`) faz `R` cair para a restrição, e um parâmetro condicional (`stage: [keyof R] extends [never] ? X : R`) faz `R` virar `unknown`.
- **R3.** Os auxiliares não têm parâmetro de tipo próprio para o pai. Um `P` que só é inferido pelo retorno envenena a inferência dos auxiliares aninhados. O pai viaja **dentro do estado** como chave fantasma de símbolo (`WithParent<P>`), e o `ctx` dos auxiliares é `Context<ParentOf<S>>`.
- **R4.** `step` e `when` têm dois overloads, **o de nó primeiro e o de função depois**. Na ordem inversa, o `pay.from(...)` aninhado é inferido contra o overload de função e fica `unknown`. Nos métodos do pipe não há overloads.
- **R5.** `strategy` tem uma assinatura só. `otherwise` vem num genérico `O`, e a falta dele num seletor `string` é sinalizada envenenando o `in` do nó (`(s: never) => void`). Um rest condicional em `K` fez `K` alargar para `string`.
- **R6.** `.parallel` usa restrição mapeada sobre os ramos (`B extends BranchesOf<B, S, M>`). Ela funciona ali porque o argumento é o próprio objeto de ramos, e confere nome repetido e caractere proibido por ramo.

### Custo medido (V5 + V6)

O arquivo tem uma cadeia de N passos; no "misto", os passos alternam lambda, `when`, `strategy` com `step(pay.from(...))` e `.parallel` com `.from`.

| Caso | Instanciações TS 5.9 | Instanciações TS 7 | Check time TS 7 |
| --- | --- | --- | --- |
| 1 passo | 799 | 867 | 0,005 s |
| 6 passos simples | 1.783 | 1.851 | 0,033 s |
| 12 passos simples | 3.355 | 3.423 | 0,017 s |
| 24 passos simples | 7.795 | 7.863 | 0,025 s |
| 6 passos mistos | 2.867 | 3.076 | 0,033 s |
| 12 passos mistos (V5) | 5.706 | 5.972 | 0,034 s |
| 12 passos mistos (V6, com `Track`) | 7.696 | — | — |
| 24 passos mistos (V6) | 20.119 | — | — |
| exemplo completo do checkout + 20 erros (V6) | 12.988 | — | — |

Como referência, o orçamento do Afora é de 100.000 instanciações por edição (`afora/tests/type-perf/type-perf.test.ts`, `TARGET`).

### O que é suposição (não verificado; o passo 1 da implementação verifica)

`PathsOf` com aninhamento; `Snapshot` com valores codificados por `encode` e sem os passos `snapshot: false`; o tipo de `replace`; `run` exigindo `parent` por rest condicional; `retry.delay` rejeitado em `pipe.sync` (o tipo cobre, mas só `timeout` foi testado); caso assíncrono dentro de `strategy` em `pipe.sync`; a emissão de `.d.ts` com as chaves de símbolo fantasma exportadas; o comportamento de `bun check` (o Afora usa, mas não rodei); a legibilidade das mensagens no editor.

### Decisão pendente (para o coordenador ou o usuário, antes de executar esta parte)

A forma variádica do mestre **não fecha**: o tipo de `s` se perde nos auxiliares a partir do 2º estágio (V2), e o custo explode com 12 overloads (V3). O mestre manda parar para decidir. **Recomendação: adotar o encadeamento de records de uma chave (V5/V6)**, que mantém "cada passo é uma chave de record", a chave como nome, o estado acumulado, todos os auxiliares (`step`, `strategy`, `when`, `.from`) e a árvore compilada. Muda só a superfície de declaração (seção 7, C1). O restante deste plano assume essa forma. O exemplo do mestre fica assim:

```ts
import { monitor, pipe, step, strategy, when } from "esteira";

const enrich = pipe<User, Profile, { user: User }>("enrich")
	.step({ raw: (s, ctx) => fetchProfile(s.input.id, ctx.parent.user.tenant) })
	.step({ profile: (s) => normalize(s.raw) });

const pay = pipe<Order, Payment>("pay")
	.step({ auth: authorize })
	.step({ capture: capturePayment });

const checkout = pipe<Input, Receipt>("checkout")
	.step({ user: (s) => findUser(s.input.userId) })
	.parallel({ profile: enrich.from((s) => s.user), orders: fetchOrders }, { concurrency: 2 })
	.step({ review: when((s) => s.profile.score < 50, awaitReview) })
	.step({ payment: strategy((s) => s.orders.method, {
		pix: payPix,
		card: step(pay.from((s) => s.orders), { retry: { times: 3, delay: 200 }, timeout: 2_000 }),
	}) })
	.step({ receipt: (s) => build(s.user, s.payment) });
```

Se a decisão for outra, este plano não deve ser executado como está.

---

## 1. O que a parte entrega, por versão

| Item | Versão |
| --- | --- |
| Esqueleto: `package.json` (`"private": true`, export `.` e `./testing`), `tsconfig.json`, `tsconfig.build.json`, `biome.json`, `bunfig.toml`, `mise.toml`, `.gitignore`, `LICENSE`, `CHANGELOG.md`, `scripts/build.ts`, `scripts/smoke.mjs` | 0.1 |
| Prova dos tipos dentro do repositório (`src/types.test.ts` + `tests/type-perf/`) com orçamento de custo | 0.1 (passo 1) |
| `src/types.ts`: todos os tipos públicos do contrato, inclusive `StateOf`, `StateAt`, `StepsOf`, `PathsOf`, `Snapshot`, `RunOptions`, `PipeEvent`, `Context` | 0.1 |
| `StepOptions` com `encode`, `decode` e `snapshot`; `CompiledNode.ref`; `Snapshot<P>` com forma codificada; `PipeSpec` e `Registry` (corpo provisório) | **tipos e árvore na 0.1**; consumo na 0.2 (`encode`, `decode`, `snapshot`, `Snapshot`) e na 0.3 (`ref`, `PipeSpec`, `Registry`) |
| `pipe()` e `pipe.sync()`, com os métodos `step`, `parallel`, `from`, `describe` | 0.1 |
| `run` e `runFrom` (delegam para `runtime`) | 0.1 (a execução chega com a Parte 2) |
| `resume` | método e tipo na 0.1, delegando para `runtime.resume`; funciona na 0.2 (Parte 4) |
| `toJSON()` e `pipe.fromJSON()` | método e tipo na 0.1, delegando para `runtime`; funciona na 0.3 (Parte 4) |
| `step`, `strategy`, `when` (`src/nodes.ts`) | 0.1 |
| `compile` (árvore, caminhos, `byPath`), `DeclarationError` | 0.1 |
| `describe()` | 0.1 |
| `src/runtime.ts` (ligação tardia, `install`, `need`, `prepare`) e os tipos dos ganchos (`Internal`, `Sink`, `Checkpoint`) | 0.1 |
| `src/index.ts` inicial | 0.1 (depois só o coordenador edita) |
| Função livre `parallel(...)` | **não entra** (C1): o paralelo é o método `.parallel` |

## 2. Arquivos

| Arquivo | Responsabilidade |
| --- | --- |
| `package.json` | Nome `esteira`, `"private": true`, ESM, exports `.` e `./testing`, engines, scripts e devDependencies. Sem `"sideEffects": false` (ver seção 6, D9) |
| `tsconfig.json` | Cópia das flags do Afora (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `moduleResolution: bundler`, `module: Preserve`, `types: ["bun"]`, `noEmit`). Exclui `node_modules`, `dist`, `packages` e `tests/vitest` |
| `tsconfig.build.json` | Estende o anterior; `emitDeclarationOnly`, `outDir: dist`, `rootDir: src`, exclui `src/**/*.test.ts` |
| `biome.json` | Cópia do Afora (tabs, aspas duplas, preset recommended, organizeImports), sem as exceções específicas do Afora; ignora `dist` |
| `bunfig.toml` | `[test] root = "src"` |
| `mise.toml` | `bun = "1.4.4"` |
| `.gitignore` | `node_modules`, `dist`, `*.tgz`, `coverage`, `*.tsbuildinfo`, `.DS_Store`, `tests/type-perf/.tmp` |
| `LICENSE` | MIT, mesmo titular do `LICENSE` do Afora |
| `CHANGELOG.md` | `## 0.1.0 (unreleased)` com os itens da Parte 1; depois só o coordenador edita |
| `scripts/build.ts` | JS por módulo (Bun.Transpiler, sem bundle) + `.d.ts` (tsc) + extensões `.js` nos `.d.ts` + conferência das entradas |
| `scripts/smoke.mjs` (novo) | Carrega `dist/index.js` em Node puro e declara um pipe. Sem executar: a execução é da Parte 2 |
| `src/types.ts` | Todos os tipos públicos e os tipos auxiliares de declaração (`Slot`, `Guard`, `OneKeyCheck`, `Track`, `NodeInfo`, `Mounted`, `StepHelper`, ...). Só tipos, nenhum valor em runtime |
| `src/nodes.ts` | `step`, `strategy`, `when`: criam definições de nó congeladas e validam as opções. Também `isNode`, `defOf` e `setRef` (internos) |
| `src/pipe.ts` | `pipe`, `pipe.sync`, `pipe.fromJSON`; o objeto pipe imutável (`step`, `parallel`, `from`, `run`, `runFrom`, `resume`, `describe`, `toJSON`); validação de cada estágio na hora; compilação preguiçosa e guardada; `createPipe` (interno, para a Parte 4) |
| `src/compile.ts` | `CompiledPipe`, `CompiledNode`, `Description` (tipos), `DeclarationError`, `validateName`, `compilePipe` |
| `src/describe.ts` | `describeNode(node): Description` |
| `src/runtime.ts` | `runtime`, `install`, `need`, `prepare`; os tipos `Internal`, `Sink`, `Checkpoint`, `Execute`, `ExecuteSync` (C4) |
| `src/index.ts` | Exports públicos da Parte 1 e o lugar comentado dos imports instaladores |
| `src/types.test.ts` | Testes de tipo (inferência e `@ts-expect-error`), conferidos por `bun check` |
| `src/pipe.test.ts`, `src/nodes.test.ts`, `src/compile.test.ts`, `src/describe.test.ts`, `src/runtime.test.ts` | Testes de runtime de cada módulo |
| `src/portability.test.ts` (novo) | Nenhum módulo de `src` (fora os testes) importa `node:` nem usa `Bun.`, `process.` ou `Buffer` |
| `tests/type-perf/harness.ts` | Serviço de linguagem TS 5.9 isolado, que mede as instanciações por edição (adaptado de `afora/tests/type-perf/harness.ts`) |
| `tests/type-perf/cases.ts` | Código dos casos medidos |
| `tests/type-perf/type-perf.test.ts` | Orçamento (`CEILING` por caso, `TARGET`), razão de crescimento 24/12 e `tsc` 7 `--extendedDiagnostics` sobre `tests/type-perf/fixtures` |
| `tests/type-perf/fixtures/*.ts` + `tests/type-perf/fixtures/tsconfig.json` | Os mesmos casos como arquivos, para o `tsc` 7 medir `Instantiations` e `Check time` |

## 3. Assinaturas

### 3.1 Públicas e internas expostas pela Parte 1

#### `src/types.ts`

```ts
// ---------- básicos (do contrato) ----------
export type Mode = "async" | "sync";
export type NodeKind = "pipe" | "step" | "parallel" | "strategy" | "when";
export type NodeStatus = "pending" | "running" | "ok" | "error" | "aborted" | "timeout" | "skipped" | "restored";

export interface TrailEntry { path: string; status: NodeStatus; duration: number; attempts: number; choice?: string }
export interface Context<Parent> {
	signal: AbortSignal;
	attempt: number;
	path: string;
	runId: string;
	pipe: string;
	parent: Parent;
	trail: readonly TrailEntry[];
}
export type Redact = (value: unknown, info: { path: string; side: "input" | "output" }) => unknown;
export interface Clock { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> }
export type Observer = (event: PipeEvent) => void;
export type PipeEvent = /* exatamente como no contrato */;

// ---------- marcas fantasmas (só tipo; "declare" não gera código) ----------
/** Type-only key of the phantom type information of a node. Never read at runtime. */
export declare const nodeTypes: unique symbol;
/** Type-only key that carries the Parent of a pipe inside its state type. */
export declare const parentType: unique symbol;
export type WithParent<P> = { readonly [parentType]?: P };
export type ParentOf<S> = S extends { readonly [parentType]?: infer P } ? P : unknown;

/** Runtime key of a node or pipe definition. */
export type DefKey = "~esteira";

/**
 * What the type system knows about a node. Functions in "in" and "needs" make
 * them contravariant: a node that reads less state is accepted where more is
 * available.
 */
export interface NodeInfo {
	in: (state: never) => void;     // state the node reads
	out: unknown;                   // value it adds under its key
	needs: (state: never) => void;  // state a mounted pipe requires from the mounting pipe (its Parent)
	mode: Mode;                     // "async" if it can return a Promise or uses timeout, delay or concurrency
	encoded?: unknown;              // form stored in a snapshot (encode), 0.2
	stored?: boolean;               // false with snapshot: false, 0.2
	tree?: unknown;                 // inner structure, for PathsOf
}
export interface Node<T = NodeInfo> {
	readonly "~esteira": object;    // runtime definition (src/nodes.ts NodeDef); opaque to users
	readonly [nodeTypes]: T;
}

// ---------- o que um passo aceita ----------
type Primitive = string | number | boolean | bigint | symbol | null | undefined | void;
/** What a step of a sync pipe may return: anything but a thenable. */
export type SyncValue = Primitive | (object & { then?: never });
type AllowedMode<M extends Mode> = M extends "sync" ? "sync" : Mode;

export type StepFn<S, M extends Mode> = (state: S, ctx: Context<ParentOf<S>>) => M extends "sync" ? SyncValue : unknown;
export type NodeSlot<S, M extends Mode> = Node<{ in: (state: S) => void; out: unknown; needs: (state: S) => void; mode: AllowedMode<M> }>;
/** Anything that can be the value of a step key in a pipe whose state is S. */
export type Slot<S, M extends Mode> = StepFn<S, M> | NodeSlot<S, M>;

export type OutOf<V> = V extends Node<infer T> ? (T extends { out: infer O } ? O : never)
	: V extends (...args: any[]) => infer R ? Awaited<R> : never;
export type ModeOf<V> = V extends Node<infer T> ? (T extends { mode: infer M } ? M : never)
	: V extends (...args: any[]) => infer R ? (R extends PromiseLike<any> ? "async" : "sync") : never;
export type EncodedOf<V> = V extends Node<infer T> ? (T extends { encoded: infer E } ? E : OutOf<V>) : OutOf<V>;

// ---------- regras de nome (tipo) ----------
type Forbidden = "/" | ":" | "+" | "(" | ")";
type BadName = `${string}${Forbidden}${string}` | `$${string}` | `~${string}` | "";
/** Keys already in the state (including "input") and malformed keys must be never. */
export type Guard<S> = { readonly [K in keyof S]?: never } & {
	readonly [k: `${string}${Forbidden}${string}`]: never;
	readonly [k: `$${string}`]: never;
	readonly [k: `~${string}`]: never;
	readonly ""?: never;
};
type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;
export type OneKeyCheck<R> = string extends keyof R ? []
	: [keyof R] extends [never] ? [error: "esteira: a stage needs exactly one key"]
	: true extends IsUnion<keyof R> ? [error: "esteira: a stage needs exactly one key; use .parallel() for several"]
	: [];
type Dup = { "esteira: this step name is already used": never };
type Bad = { "esteira: step names cannot contain / : + ( ) nor start with $ or ~": never };
type KeyCheck<K, S, V> = string extends K ? V : K extends keyof S ? Dup : K extends BadName ? Bad : V;
export type BranchesOf<B, S, M extends Mode> = { readonly [K in keyof B]: KeyCheck<K, S, Slot<S, M>> };

// ---------- codificação dos genéricos de Pipe ----------
/** One stage of a pipe, as recorded in its type. "before" is the state the stage receives. */
export interface StageEntry<K extends "step" | "parallel" = "step" | "parallel", R = unknown, Before = unknown> {
	kind: K; nodes: R; before: Before;
}
/** The Stages generic of Pipe: the stages in order, the accumulated state and the output of the last stage. */
export interface Track<St extends readonly StageEntry[] = readonly StageEntry[], S = unknown, Last = unknown> {
	stages: St; state: S; last: Last;
}
type Initial<E, P> = Track<[], { input: E } & WithParent<P>, unknown>;
type Added<R> = { [K in keyof R]: OutOf<R[K]> };
type Result<M extends Mode, O> = M extends "sync" ? O : Promise<O>;
type RunArgs<Parent, Self> = unknown extends Parent
	? [options?: RunOptions<Self>]
	: [options: RunOptions<Self> & { parent: Parent }];
type Mismatch<Last, O> = { "esteira: the last step does not return the declared Output": { last: Last; output: O } };

export interface PipeInfo<Entry, Output, Parent, Stages extends Track, M extends Mode> {
	in: (state: Entry) => void; out: Output; needs: (state: Parent) => void; mode: M;
	encoded: Output; stored: true; tree: Stages;
}

export interface Pipe<Entry, Output, Parent, Stages extends Track, M extends Mode>
	extends Node<PipeInfo<Entry, Output, Parent, Stages, M>> {
	readonly name: string;
	readonly mode: M;

	/** Adds one named step. The record must have exactly one key. */
	step<R extends { readonly [k: string]: Slot<Stages["state"], M> } & Guard<Stages["state"]>>(
		stage: R,
		...exactlyOneKey: OneKeyCheck<R>
	): Pipe<Entry, Output, Parent,
		Track<[...Stages["stages"], StageEntry<"step", R, Stages["state"]>], Stages["state"] & Added<R>, OutOf<R[keyof R]>>, M>;

	/** Adds a group of named steps that run concurrently; each key enters the state. */
	parallel<B extends BranchesOf<B, Stages["state"], M>>(
		branches: B,
		options?: M extends "sync" ? { concurrency?: never } : { concurrency?: number },
	): Pipe<Entry, Output, Parent,
		Track<[...Stages["stages"], StageEntry<"parallel", B, Stages["state"]>], Stages["state"] & Added<B>, Added<B>>, M>;

	run: [Stages["last"]] extends [Output]
		? (input: Entry, ...options: RunArgs<Parent, Pipe<Entry, Output, Parent, Stages, M>>) => Result<M, Output>
		: Mismatch<Stages["last"], Output>;
	runFrom<K extends StepsOf<Pipe<Entry, Output, Parent, Stages, M>>>(
		path: K,
		state: StateAt<Pipe<Entry, Output, Parent, Stages, M>, K>,
		options?: RunOptions<Pipe<Entry, Output, Parent, Stages, M>>,
	): Result<M, Output>;
	resume(snapshot: Snapshot<Pipe<Entry, Output, Parent, Stages, M>>, options?: RunOptions<Pipe<Entry, Output, Parent, Stages, M>>): Result<M, Output>; // 0.2
	from<S>(select: (state: S) => Entry): Mounted<S, Output, Parent, M, Stages>;
	describe(): Description;
	toJSON(): PipeSpec; // 0.3
}

export interface Mounted<S, Output, Parent, M extends Mode, Stages extends Track = Track>
	extends Node<{ in: (state: S) => void; out: Output; needs: (state: Parent) => void; mode: M; encoded: Output; stored: true; tree: Stages }> {}

export type AnyPipe = Pipe<any, any, any, Track, Mode>;
/** Static types of a pipe that came from JSON (0.3): state is unknown. */
export type DynamicPipe = Pipe<unknown, unknown, unknown, Track<StageEntry[], Record<string, unknown>, unknown>, Mode>;

export interface PipeFactory {
	<Entry, Output = unknown, Parent = unknown>(name: string): Pipe<Entry, Output, Parent, Initial<Entry, Parent>, "async">;
	sync<Entry, Output = unknown, Parent = unknown>(name: string): Pipe<Entry, Output, Parent, Initial<Entry, Parent>, "sync">;
	fromJSON(spec: PipeSpec, registry: Registry): DynamicPipe; // 0.3
}

// ---------- auxiliares (assinaturas dos valores de src/nodes.ts) ----------
export interface RetryOptions { times: number; delay?: number | ((attempt: number) => number); when?: (error: unknown) => boolean }
export interface StepOptions<Out, Encoded = Out> {
	retry?: RetryOptions;
	timeout?: number;
	capture?: false | Redact;
	encode?: (value: Out) => Encoded; // 0.2
	decode?: (data: Encoded) => Out;  // 0.2
	snapshot?: false;                 // 0.2
}
type PolicyMode<O> = O extends { timeout: number } ? "async" : O extends { retry: { delay: unknown } } ? "async" : never;
type Stored<O> = O extends { snapshot: false } ? false : true;

export interface StepHelper {
	// R4: node overload first.
	<S, Out, N, NM extends Mode, Enc = Out, O extends StepOptions<Out, Enc> = {}>(
		target: Node<{ in: (state: S) => void; out: Out; needs: (state: N) => void; mode: NM }>,
		options?: O & StepOptions<Out, Enc>,
	): Node<{ in: (state: S) => void; out: Out; needs: (state: N) => void; mode: PolicyMode<O> | NM extends "sync" ? "sync" : "async"; encoded: Enc; stored: Stored<O> }>;
	<S, R, Enc = Awaited<R>, O extends StepOptions<Awaited<R>, Enc> = {}>(
		target: (state: S, ctx: Context<ParentOf<S>>) => R,
		options?: O & StepOptions<Awaited<R>, Enc>,
	): Node<{ in: (state: S) => void; out: Awaited<R>; needs: (state: unknown) => void; mode: R extends PromiseLike<any> ? "async" : [PolicyMode<O>] extends [never] ? "sync" : "async"; encoded: Enc; stored: Stored<O> }>;
}

type CaseMode<C> = "async" extends ModeOf<C[keyof C]> ? "async" : "sync";
export interface StrategyHelper {
	<S, K extends string, C extends { [X in K]: Slot<S, Mode> }, O extends { otherwise?: Slot<S, Mode> } = {}>(
		selector: (state: S, ctx: Context<ParentOf<S>>) => K,
		cases: C,
		options?: O,
	): Node<{
		// R5: open string without otherwise poisons "in", so the step slot rejects the node.
		in: (state: string extends K ? (O extends { otherwise: unknown } ? S : never) : S) => void;
		out: OutOf<C[keyof C]> | (O extends { otherwise: infer W } ? OutOf<W> : never);
		needs: (state: S) => void;
		mode: CaseMode<C & (O extends { otherwise: infer W } ? { otherwise: W } : {})>;
		tree: { cases: C; otherwise: O extends { otherwise: infer W } ? W : never };
	}>;
}

export interface WhenHelper {
	// R4: node overload first.
	<S, Out, N, NM extends Mode>(
		predicate: (state: S, ctx: Context<ParentOf<S>>) => boolean,
		node: Node<{ in: (state: S) => void; out: Out; needs: (state: N) => void; mode: NM }>,
	): Node<{ in: (state: S) => void; out: Out | undefined; needs: (state: N) => void; mode: NM }>;
	<S, R>(
		predicate: (state: S, ctx: Context<ParentOf<S>>) => boolean,
		node: (state: S, ctx: Context<ParentOf<S>>) => R,
	): Node<{ in: (state: S) => void; out: Awaited<R> | undefined; needs: (state: unknown) => void; mode: R extends PromiseLike<any> ? "async" : "sync" }>;
}

// ---------- "quais passos já passaram", por tipo ----------
type Strip<S> = { [K in keyof S as K extends symbol ? never : K]: S[K] };
type TrackOf<P> = P extends Pipe<any, any, any, infer T, any> ? T : never;
type EntryOf<P> = P extends Pipe<infer E, any, any, any, any> ? E : never;
type ParentOfPipe<P> = P extends Pipe<any, any, infer Par, any, any> ? Par : never;
type ModeOfPipe<P> = P extends Pipe<any, any, any, any, infer M> ? M : never;

export type StateOf<P> = Strip<TrackOf<P>["state"]>;
export type StepsOf<P> = TrackOf<P>["stages"][number] extends infer X
	? X extends StageEntry<any, infer R, any> ? keyof R & string : never : never;
export type StateAt<P, K> = Strip<Extract<TrackOf<P>["stages"][number], { nodes: { [X in K & string]: unknown } }>["before"]>;

/** Paths below a node value placed at "Base", up to 4 levels; deeper levels become string. */
type SubPaths<V, Base extends string, D extends unknown[]> = D["length"] extends 4 ? `${Base}${"/" | ":"}${string}`
	: V extends Node<infer T>
		? T extends { tree: infer Tr }
			? Tr extends Track<infer St> ? StagePaths<St, `${Base}/`, [...D, 0]>
			: Tr extends { cases: infer C; otherwise: infer W }
				? { [X in keyof C & string]: `${Base}:${X}` | SubPaths<C[X], `${Base}:${X}`, [...D, 0]> }[keyof C & string]
					| ([W] extends [never] ? never : `${Base}:otherwise` | SubPaths<W, `${Base}:otherwise`, [...D, 0]>)
			: Tr extends Node ? SubPaths<Tr, Base, D> : never
			: never
		: never;
type StagePaths<St, Prefix extends string, D extends unknown[]> = St extends readonly [infer H, ...infer Rest]
	? (H extends StageEntry<infer Kind, infer R, any>
		? (Kind extends "parallel" ? `${Prefix}(${string})` : never)
			| { [X in keyof R & string]: `${Prefix}${X}` | SubPaths<R[X], `${Prefix}${X}`, D> }[keyof R & string]
		: never) | StagePaths<Rest, Prefix, D>
	: never;
export type PathsOf<P> = TrackOf<P> extends Track<infer St> ? StagePaths<St, "", []> : string;

/** Snapshot (0.2): "at" is the path of the next node to run (C11); state holds encoded outputs by path. */
interface SnapshotBase<P> { pipe: string; version: string; runId: string; input: EntryOf<P>; trail: readonly TrailEntry[] }
/** Encoded outputs of the steps whose names are in Keys, without the steps with snapshot: false. */
type EncodedIn<P, Keys> = {
	[X in StepsOf<P> as X extends Keys
		? (Extract<TrackOf<P>["stages"][number], { nodes: { [Y in X]: unknown } }> extends StageEntry<any, infer R, any>
			? (R[X & keyof R] extends Node<{ stored: false }> ? never : X) : never)
		: never]:
		Extract<TrackOf<P>["stages"][number], { nodes: { [Y in X]: unknown } }> extends StageEntry<any, infer R, any> ? EncodedOf<R[X & keyof R]> : never;
};
export type Snapshot<P> =
	| { [K in StepsOf<P>]: SnapshotBase<P> & { at: K | `${K}/${string}` | `${K}:${string}`; state: EncodedIn<P, keyof StateAt<P, K>> & { readonly [path: string]: unknown } } }[StepsOf<P>]
	| (SnapshotBase<P> & { at: null; state: EncodedIn<P, StepsOf<P>> & { readonly [path: string]: unknown } });

// ---------- opções de execução ----------
export type Replacement = ((state: any, ctx: Context<any>) => unknown) | Node;
export interface RunOptions<P> {
	observers?: readonly Observer[];
	signal?: AbortSignal;
	parent?: ParentOfPipe<P>;
	capture?: true | { redact?: Redact };
	replace?: { readonly [K in PathsOf<P>]?: Replacement };
	clock?: Clock;
	runId?: string;
	onSnapshot?: (snapshot: Snapshot<P>) => ModeOfPipe<P> extends "sync" ? void : void | Promise<void>; // 0.2
}

// ---------- JSON (0.3): corpo provisório, dono do corpo: Parte 4 (C9) ----------
export interface PipeSpec { name: string; mode: Mode; stages: readonly SpecStage[] }
export type SpecStage = { readonly [name: string]: SpecNode } | { parallel: { readonly [name: string]: SpecNode }; concurrency?: number };
export type SpecNode =
	| ({ use: string } & SpecPolicy)
	| ({ pipe: string; from?: string } & SpecPolicy)
	| { strategy: string; cases: { readonly [name: string]: SpecNode }; otherwise?: SpecNode }
	| { when: string; then: SpecNode }
	| { opaque: string };
export interface SpecPolicy { retry?: { times: number; delay?: number }; timeout?: number; capture?: false; snapshot?: false }
export interface Registry {
	functions?: { readonly [name: string]: (state: any, ctx: Context<any>) => unknown };
	pipes?: { readonly [name: string]: AnyPipe };
}

// ---------- re-export ----------
export type { Description } from "./compile";
```

Notas para quem implementa:
- `EncodedIn` e `PathsOf` são as partes mais caras e não foram provadas. Se o caso "twelve stages mixed" passar do orçamento por causa delas (ver passo 2), simplifique, nesta ordem: (1) `PathsOf` vira `StepsOf<P> | `${StepsOf<P>}${"/" | ":"}${string}``; (2) o `state` de `Snapshot` vira `Partial<Record<StepsOf<P>, unknown>> & { readonly [path: string]: unknown }`. Registre no CHANGELOG.
- Nenhum tipo exportado pode citar um tipo não exportado (`declaration: true` acusa TS4033). Os auxiliares internos (`Initial`, `Added`, `Result`, `RunArgs`, `Mismatch`, `Strip`, `SubPaths`, `StagePaths`, `EncodedIn`, `SnapshotBase`, `TrackOf`, ...) são exportados com o comentário `/** @internal */`, mas **não** são re-exportados por `src/index.ts`.
- `nodeTypes` e `parentType` são `export declare const`: não existem em runtime. Nenhum módulo os importa como valor; só `typeof`/tipo.

#### `src/nodes.ts`

```ts
import type { StepHelper, StrategyHelper, WhenHelper, StepOptions, Mode } from "./types";

export const DEF = "~esteira" as const;

/** Runtime definition carried under "~esteira" by every node and pipe. */
export type NodeDef =
	| { readonly kind: "step"; readonly fn?: (state: unknown, ctx: unknown) => unknown; readonly target?: object; readonly options?: StepOptions<unknown, unknown>; readonly ref?: string }
	| { readonly kind: "strategy"; readonly selector: (state: unknown, ctx: unknown) => string; readonly cases: Readonly<Record<string, unknown>>; readonly otherwise?: unknown; readonly ref?: string }
	| { readonly kind: "when"; readonly predicate: (state: unknown, ctx: unknown) => boolean; readonly node: unknown; readonly ref?: string }
	| { readonly kind: "mount"; readonly pipe: PipeDef; readonly select: (state: unknown) => unknown }
	| PipeDef;
export interface PipeDef { readonly kind: "pipe"; readonly name: string; readonly mode: Mode; readonly stages: readonly StageDef[]; readonly ref?: string }
export type StageDef =
	| { readonly kind: "step"; readonly name: string; readonly value: unknown }
	| { readonly kind: "parallel"; readonly branches: readonly (readonly [name: string, value: unknown])[]; readonly concurrency?: number };

export const step: StepHelper;          // implementação: (target, options?) => frozen { "~esteira": { kind: "step", fn | target, options } }
export const strategy: StrategyHelper;  // (selector, cases, options?) => frozen { "~esteira": { kind: "strategy", selector, cases, otherwise } }
export const when: WhenHelper;          // (predicate, node) => frozen { "~esteira": { kind: "when", predicate, node } }

/** @internal */ export function isNode(value: unknown): value is { readonly "~esteira": NodeDef };
/** @internal */ export function defOf(value: unknown): NodeDef | undefined;
/** @internal Part 4 (JSON): marks a node with its registry name; returns a new frozen node. */
export function setRef<N extends object>(node: N, ref: string): N;
/** @internal Validates StepOptions; throws DeclarationError("invalid-option"). */
export function validateOptions(options: unknown, at: string): void;
```

As implementações são `const` tipadas pela interface (`export const step: StepHelper = ((target: unknown, options?: StepOptions<unknown, unknown>) => {...}) as StepHelper`), porque overloads em interface dão o mesmo tipo e o corpo é um só.

Validação feita na hora, com `DeclarationError` e `path` vazio (o caminho só é conhecido na montagem):
- `step`: `target` é função, pipe (`kind: "pipe"`) ou pipe montado (`kind: "mount"`); senão `invalid-node`. Opções: `retry.times` inteiro >= 0; `retry.delay` número finito >= 0 ou função; `retry.when` função; `timeout` número finito > 0; `capture` `false` ou função; `encode`/`decode` funções e os dois juntos (um sem o outro: `invalid-option`); `snapshot` só `false`. Chave desconhecida: `invalid-option`.
- `strategy`: `selector` função; `cases` objeto com ao menos uma chave (`empty-cases`); cada nome de caso passa pelas regras de caractere (`invalid-name`); caso chamado `otherwise` junto com `options.otherwise`: `otherwise-conflict`; cada valor é função ou nó (`invalid-node`).
- `when`: `predicate` função; `node` função ou nó.

#### `src/compile.ts`

```ts
import type { Context, Mode, NodeKind, StepOptions } from "./types";
import type { PipeDef } from "./nodes";

export interface CompiledPipe { name: string; mode: Mode; root: CompiledNode; byPath: ReadonlyMap<string, CompiledNode>; describe(): Description }
export interface CompiledNode {
	kind: NodeKind;
	name: string;                 // the key; for the root, the pipe name; for a parallel group, its path "(a+b)"
	path: string;
	mode: Mode;
	pipe?: string;                // kind "pipe": name of the nested pipe (C7)
	fn?: (state: unknown, ctx: Context<unknown>) => unknown;
	target?: CompiledNode;        // step(pipe, ...) and when(pred, node); same path as the outer node
	select?: (state: unknown) => unknown;
	selector?: (state: unknown, ctx: Context<unknown>) => string;
	predicate?: (state: unknown, ctx: Context<unknown>) => boolean;
	cases?: Readonly<Record<string, CompiledNode>>;
	otherwise?: CompiledNode;
	stages?: readonly CompiledNode[];
	concurrency?: number;
	options?: StepOptions<unknown, unknown>;
	ref?: string;
}
export interface Description {
	name: string; kind: NodeKind; path: string; mode: Mode;
	pipe?: string;                // C7
	children: Description[];
	cases?: string[];
	policy?: { retry?: number; timeout?: number; concurrency?: number };
}

export type DeclarationCode =
	| "invalid-pipe-name" | "invalid-name" | "reserved-name" | "duplicate-name" | "stage-keys"
	| "invalid-node" | "invalid-option" | "empty-cases" | "otherwise-conflict"
	| "sync-timeout" | "sync-delay" | "sync-concurrency" | "async-in-sync";
export class DeclarationError extends Error {
	readonly name: "DeclarationError";
	readonly code: DeclarationCode;
	readonly pipe: string;   // pipe being declared ("" in a helper)
	readonly path: string;   // path of the offending node, or the name, when known
	constructor(code: DeclarationCode, message: string, info: { pipe?: string; path?: string });
}

/** @internal Throws DeclarationError for a malformed or reserved step name. */
export function validateName(name: string, pipe: string, kind: "step" | "case"): void;
/** @internal Compiles a pipe definition; nested pipes are compiled again under each mount prefix. */
export function compilePipe(def: PipeDef): CompiledPipe;
```

Regras de compilação (as Partes 2, 3 e 4 dependem delas):

| Origem | `CompiledNode` |
| --- | --- |
| raiz | `{ kind: "pipe", name: def.name, path: "", mode, stages }` |
| `.step({ k: fn })` | `{ kind: "step", name: "k", path: P("k"), mode: modo do pipe, fn }`. O `fn` é a própria função do usuário, sem embrulho |
| `.step({ k: step(fn, o) })` | idem, com `options: o` |
| `.step({ k: sub })` (pipe sem `.from`) | `{ kind: "pipe", name: "k", pipe: sub.name, path: P("k"), mode: sub.mode, stages: estágios de sub com prefixo P("k") + "/" }`, sem `select` (o executor passa o estado inteiro como entrada) |
| `.step({ k: sub.from(sel) })` | idem, com `select: sel` |
| `.step({ k: step(sub ou sub.from(sel), o) })` | `{ kind: "step", name: "k", path, mode: sub.mode, options: o, target: <o nó "pipe" acima, com o mesmo path> }` |
| `.step({ k: when(pred, v) })` | `{ kind: "when", name: "k", path, mode: modo do pipe, predicate: pred, target: <compilação de v com name "k" e o mesmo path> }` |
| `.step({ k: strategy(sel, cases, { otherwise }) })` | `{ kind: "strategy", name: "k", path, mode: modo do pipe, selector: sel, cases: { c: <compilação do valor com name "c" e path `${path}:c`> }, otherwise: <name "otherwise", path `${path}:otherwise`> }` |
| `.parallel({ a, b }, { concurrency })` | `{ kind: "parallel", name: "(a+b)", path: P("(a+b)"), mode: modo do pipe, concurrency, stages: [ramo a com path P("a"), ramo b com path P("b")] }` |
| `setRef(node, r)` | o nó compilado recebe `ref: r` |

- `P(x)` é o prefixo do pipe mais `x`. Na raiz o prefixo é `""`; dentro de um pipe montado em `profile`, é `"profile/"`; dentro de um caso, `"payment:card/"`.
- `byPath` tem uma entrada por caminho. Quando um passo e o seu `target` têm o mesmo caminho (`step(pipe)`, `when`), fica o nó **de fora**, e o de dentro se alcança por `.target`.
- O mesmo pipe montado em dois lugares é compilado duas vezes, com prefixos diferentes. A compilação do pipe raiz é feita uma vez, na primeira chamada de `run`, `runFrom`, `resume`, `describe` ou `toJSON`, e fica guardada no objeto pipe.
- `mode` de cada nó: nó de pipe aninhado tem o modo daquele pipe; os demais têm o modo do pipe que os contém.

#### `src/describe.ts`

```ts
import type { CompiledNode, Description } from "./compile";
/** @internal Pure; never calls user functions. Key order: name, kind, path, mode, pipe?, children, cases?, policy?. */
export function describeNode(node: CompiledNode): Description;
```

- `children`: `stages` para `pipe` e `parallel`; `[describe(target)]` para `step` com alvo e para `when`; para `strategy`, as descrições dos casos em ordem de declaração e, por último, `otherwise`. Passo com função: `[]`.
- `cases`: só em `strategy`, com os nomes em ordem de declaração e `"otherwise"` por último, quando houver.
- `policy`: só quando houver alguma das três: `retry: options.retry.times`, `timeout: options.timeout`, `concurrency`. Sem nenhuma, a chave não aparece.
- `pipe`: só em nó `kind: "pipe"` aninhado.
- Chaves opcionais ausentes não aparecem (nem com `undefined`), para que `JSON.stringify` seja estável: o hash de `version` da Parte 4 depende disso.

#### `src/runtime.ts`

```ts
import type { CompiledNode, CompiledPipe } from "./compile";
import type { DynamicPipe, Observer, PipeEvent, PipeSpec, Registry, RunOptions, TrailEntry } from "./types";

// Tipos dos ganchos do executor (C4). Implementação: Parte 2.
export interface Sink { emit(event: PipeEvent, values?: { input?: unknown; output?: unknown }, node?: CompiledNode): void }
export interface Checkpoint { runId: string; pipe: CompiledPipe; input: unknown; at: string | null; outputs: ReadonlyMap<string, unknown>; trail: readonly TrailEntry[] }
export interface Internal {
	sink?: Sink;
	startAt?: { path: string; state: Record<string, unknown> };
	restored?: ReadonlyMap<string, unknown>;
	resumed?: boolean;
	gate?: (node: CompiledNode, state: unknown) => void | Promise<void>;
	checkpoint?: (point: Checkpoint) => void | Promise<void>;
}
export type Execute = (pipe: CompiledPipe, input: unknown, options: RunOptions<any>, internal?: Internal) => Promise<unknown>;
export type ExecuteSync = (pipe: CompiledPipe, input: unknown, options: RunOptions<any>, internal?: Internal) => unknown;

export interface Runtime {
	execute?: Execute;                                                                          // Part 2, src/run.ts
	executeSync?: ExecuteSync;                                                                  // Part 2, src/run-sync.ts
	createSink?: (observers: readonly Observer[], capture: RunOptions<any>["capture"]) => Sink | undefined; // Part 3, src/events.ts
	createCheckpoint?: (pipe: CompiledPipe, options: RunOptions<any>) => Internal["checkpoint"]; // Part 4, src/snapshot.ts
	resume?: (pipe: CompiledPipe, snapshot: unknown, options: RunOptions<any>) => unknown;      // Part 4, src/resume.ts
	toJSON?: (pipe: CompiledPipe) => PipeSpec;                                                  // Part 4, src/json.ts
	fromJSON?: (spec: PipeSpec, registry: Registry) => DynamicPipe;                             // Part 4, src/json.ts
}

export const runtime: Runtime; // starts as {}

/** Called by each owner module at import time: install({ execute }). Later calls override earlier ones. */
export function install(parts: Runtime): void;
/** Returns the installed implementation or throws Error("esteira: <feature> is not available: import from \"esteira\" so that every module installs itself (missing runtime.<key>)"). */
export function need<K extends keyof Runtime>(key: K, feature: string): NonNullable<Runtime[K]>;
/**
 * Builds the Internal of a run: sink only when there are observers (needs createSink),
 * checkpoint only when onSnapshot is given (needs createCheckpoint). Used by pipe.ts
 * (run, runFrom) and by Part 4 (resume), so every entry point creates them the same way.
 */
export function prepare(pipe: CompiledPipe, options: RunOptions<any>, extra?: Internal): Internal;
```

Como os métodos do pipe delegam (em `src/pipe.ts`):

| Método | Chamada |
| --- | --- |
| `run(input, options = {})` | async: `need("execute", "run()")(c, input, options, prepare(c, options))`; sync: `need("executeSync", "run()")(...)`, devolvendo o valor sem `Promise` |
| `runFrom(path, state, options = {})` | confere `c.byPath.has(path)` e que o nó é passo do nível da raiz ou ramo de um `parallel` da raiz (senão `RangeError("esteira: \"<path>\" is not a step of pipe \"<name>\"")`); depois `execute(c, state.input, options, prepare(c, options, { startAt: { path, state } }))` |
| `resume(snapshot, options = {})` | `need("resume", "resume()")(c, snapshot, options)` |
| `toJSON()` | `need("toJSON", "toJSON()")(c)` |
| `pipe.fromJSON(spec, registry)` | `need("fromJSON", "pipe.fromJSON()")(spec, registry)` |
| `describe()` | `c.describe()` (não usa `runtime`) |

`c` é a compilação guardada. Função ausente lança **na hora**, também no modo assíncrono (não devolve promessa rejeitada).

#### `src/pipe.ts`

```ts
import type { DynamicPipe, Mode, PipeFactory } from "./types";
import type { PipeDef, StageDef } from "./nodes";

export const pipe: PipeFactory;
/** @internal Part 4 (JSON): builds a pipe from already-validated stage definitions, running the same validation. */
export function createPipe(name: string, mode: Mode, stages: readonly StageDef[]): DynamicPipe;
/** @internal */ export function pipeDefOf(value: unknown): PipeDef | undefined;
```

Objeto pipe em runtime (congelado): `{ name, mode, "~esteira": PipeDef, step, parallel, run, runFrom, resume, from, describe, toJSON }`. Os métodos ficam num protótipo compartilhado (`Object.create(pipeProto)`), para não criar closures por passo. O estado privado (nomes já usados, compilação guardada) fica num `WeakMap<object, { names: ReadonlySet<string>; compiled?: CompiledPipe }>`.

- `pipe(name)`: `name` precisa ser string não vazia (`invalid-pipe-name`). `pipe.sync(name)`: idem, com modo `sync`.
- `.step(stage)`: `stage` é objeto simples, com exatamente uma chave própria enumerável de string (`stage-keys`); o nome passa por `validateName` (`invalid-name`/`reserved-name`); nome já usado: `duplicate-name`; o valor passa pela validação de nó (abaixo). Devolve **outro** pipe, com `stages` e `names` estendidos; o original não muda.
- `.parallel(branches, options?)`: ao menos um ramo (`stage-keys`); cada nome validado e único; `concurrency`, se houver, inteiro >= 1 (`invalid-option`); em `sync`, `concurrency` presente dá `sync-concurrency`.
- Validação de nó, recursiva por `strategy` (casos e `otherwise`), `when` (nó) e ramos: função, nó (`step`/`strategy`/`when`), pipe ou pipe montado; senão `invalid-node`. Num pipe `sync`: `options.timeout` dá `sync-timeout`; `options.retry.delay` dá `sync-delay`; pipe aninhado `async` dá `async-in-sync`; função com `fn.constructor.name === "AsyncFunction"` dá `async-in-sync`. Função comum que devolve `Promise` num pipe `sync` só é pega na execução (Parte 2).
- `.from(select)`: `select` função; devolve `{ "~esteira": { kind: "mount", pipe: def, select } }` congelado.
- Regras de nome (`validateName`): string não vazia; sem `/`, `:`, `+`, `(`, `)`; não começa com `$` nem `~`; para passos, não é `input` (`reserved-name`) nem `__proto__`, `constructor` ou `prototype` (`reserved-name`, C6). Nomes de caso seguem as mesmas regras de caractere, mas podem ser `input`.

#### `src/index.ts` (versão da Parte 1)

```ts
export { DeclarationError, type DeclarationCode, type Description } from "./compile";
export { step, strategy, when } from "./nodes";
export { pipe } from "./pipe";
export type {
	AnyPipe, Clock, Context, DynamicPipe, Mode, Mounted, Node, NodeKind, NodeStatus, Observer, PathsOf, Pipe,
	PipeEvent, PipeSpec, Redact, Registry, RetryOptions, RunOptions, Snapshot, StateAt, StateOf, StepOptions,
	StepsOf, TrailEntry,
} from "./types";
// Installers, added by the coordinator as each part lands (each module calls install() on import):
// import "./run";       // Part 2
// import "./run-sync";  // Part 2
// import "./events";    // Part 3
// import "./snapshot";  // Part 4
// import "./resume";    // Part 4
// import "./json";      // Part 4
```

#### `package.json`

```json
{
	"name": "esteira",
	"version": "0.1.0",
	"private": true,
	"description": "Typed pipes of named steps: which steps exist, which ran, where it is, which branch it took and where to resume.",
	"license": "MIT",
	"type": "module",
	"main": "./dist/index.js",
	"module": "./dist/index.js",
	"types": "./dist/index.d.ts",
	"exports": {
		".": { "types": "./dist/index.d.ts", "import": "./dist/index.js", "default": "./dist/index.js" },
		"./testing": { "types": "./dist/testing/index.d.ts", "import": "./dist/testing/index.js", "default": "./dist/testing/index.js" },
		"./package.json": "./package.json"
	},
	"files": ["dist"],
	"engines": { "bun": ">=1.4.4", "node": ">=22" },
	"scripts": {
		"test": "bun test",
		"check": "bun check",
		"typecheck": "bun check",
		"lint": "biome lint .",
		"fmt": "biome check --write .",
		"build": "bun scripts/build.ts",
		"smoke": "bun run build && node scripts/smoke.mjs",
		"test:type-perf": "bun test ./tests/type-perf"
	},
	"devDependencies": {
		"@biomejs/biome": "^2.6.8",
		"@types/bun": "^1.4.4",
		"typescript": "^7.0.2",
		"typescript-language-service": "npm:typescript@5.9.3"
	}
}
```

#### `scripts/build.ts`

Adaptado de `afora/scripts/build.ts` e `afora/scripts/add-dts-extensions.ts`, num arquivo só:
1. Apaga `dist` (`rmSync(dist, { recursive: true, force: true })`).
2. Para cada `src/**/*.ts` que não seja `*.test.ts` nem `*.d.ts`: `new Bun.Transpiler({ loader: "ts", target: "node" }).transformSync`, reescreve os especificadores relativos com `.js` (ou `/index.js`) e grava em `dist` no mesmo caminho.
3. Roda `node_modules/.bin/tsc -p tsconfig.build.json` (`Bun.spawnSync`, falha se o código de saída não for 0).
4. Em cada `dist/**/*.d.ts`, acrescenta `.js`/`/index.js` aos especificadores relativos. Falha se houver `*.test.*` em `dist`.
5. Para cada entrada de `exports` do `package.json` com `import` `./dist/X.js`: se `src/X.ts` existe e `dist/X.js` não, falha; se `src/X.ts` não existe, avisa `skipped: src/X.ts does not exist yet` e segue (é o caso de `./testing` até a Parte 3).
6. Imprime `dist: N modules, K KB of JavaScript`.

`scripts/smoke.mjs` (Node puro): `const m = await import("../dist/index.js")`; confere que `pipe`, `step`, `strategy`, `when` e `DeclarationError` são funções; declara `m.pipe("smoke").step({ a: () => 1 }).parallel({ b: () => 2, c: () => 3 })` e confere que `describe().children.map((c) => c.path)` é `["a", "(b+c)"]`; sai com 1 se algo falhar.

### 3.2 Consumidas de outras partes

Nenhum arquivo da Parte 1 importa módulo de outra parte. O consumo é só pela ligação tardia, com tipos declarados em `src/runtime.ts`:

| Assinatura | Arquivo e parte |
| --- | --- |
| `install({ execute })`, com `execute: Execute` | `src/run.ts`, Parte 2 |
| `install({ executeSync })`, com `executeSync: ExecuteSync` | `src/run-sync.ts`, Parte 2 |
| `install({ createSink })` | `src/events.ts`, Parte 3 |
| `install({ createCheckpoint })` | `src/snapshot.ts`, Parte 4 |
| `install({ resume })` (usa `prepare` e `execute` com `internal.restored`) | `src/resume.ts`, Parte 4 |
| `install({ toJSON, fromJSON })` (usa `createPipe` e `setRef`) | `src/json.ts`, Parte 4 |
| Comportamento esperado do executor: aplicar `options.replace` por caminho via `byPath`; passar o estado inteiro como entrada a um nó `kind: "pipe"` sem `select`; definir `ctx.parent` de um pipe aninhado como o estado do pipe que o monta; usar `node.pipe` como `ctx.pipe` dentro do aninhado; lançar quando um passo de pipe `sync` devolver thenable | Parte 2 |

## 4. Ordem de implementação

Cada passo termina com a verificação indicada. Não avance com verificação falhando.

**Passo 0 — esqueleto.** Crie `package.json`, `tsconfig.json`, `tsconfig.build.json`, `biome.json`, `bunfig.toml`, `mise.toml`, `.gitignore`, `LICENSE` e um `src/index.ts` temporário (`export {};`). Rode `bun install`.
*Pronto quando:* `bun install` termina sem erro; `bun check` e `bun run lint` passam; `bun test` roda (0 testes não é falha; se o Bun tratar como falha, crie `src/portability.test.ts` já neste passo).

**Passo 1 — prova dos tipos no repositório (porta de decisão).** Escreva `src/types.ts` completo (seção 3.1). Escreva `src/types.test.ts` com todos os casos I e E da seção 5. Neste passo, o teste declara os valores em vez de importá-los:
```ts
declare const pipe: PipeFactory;
declare const step: StepHelper;
declare const strategy: StrategyHelper;
declare const when: WhenHelper;
```
Os casos ficam dentro de `function typeCases() { ... }`, nunca chamada, e o arquivo tem um `test("type cases compile", () => {})` para o `bun test`.
*Pronto quando:* `bun check` passa (todo `@ts-expect-error` usado, nenhum erro fora deles) e `node_modules/.bin/tsc --noEmit -p tsconfig.json` (TS 7) também passa.
*Se falhar:* com qualquer caso I exigindo anotação, ou um caso E que não dá erro e não se resolve ajustando só os tipos auxiliares (sem mudar a forma pública), **pare** e relate ao coordenador quais casos falharam, com a mensagem do compilador. A alternativa seguinte, a registrar no relato, é tirar os auxiliares de dentro dos records e passá-los a métodos do pipe (`.when("k", pred, v)`, `.strategy("k", sel, cases)`, `.mount("k", sub, sel)`), que recebem `S` concreto do próprio pipe. Essa forma não foi provada.

**Passo 2 — orçamento de custo.** Escreva `tests/type-perf/harness.ts` (adaptado do Afora; caminho da biblioteca: `paths: { esteira: [src/index.ts] }`; não há modo "package" nesta parte), `cases.ts`, `fixtures/*.ts`, `fixtures/tsconfig.json` e `type-perf.test.ts`. Os casos medidos estão na seção 5.3. Os fixtures importam de `../../../src/types` e declaram os valores, como no passo 1, até o passo 7.
*Pronto quando:* `bun run test:type-perf` passa, com cada `CEILING` gravado como o valor medido mais 10%, cada um com comentário de data e motivo.
*Limites que contam como "alto" (critério objetivo para acionar a alternativa e parar):* (a) "twelve stages mixed" acima de **50.000** instanciações por edição no harness; ou (b) razão "twenty-four stages mixed" / "twelve stages mixed" acima de **3,0** (crescimento pior que quadrático); ou (c) `Check time` do `tsc` 7 acima de **0,5 s** no fixture "checkout"; ou (d) qualquer erro de compilação nos fixtures. Referências da prova: 7.696 instanciações, razão 2,6, 0,034 s. Se (a) ou (b) estourar só por causa de `PathsOf` ou `Snapshot`, aplique primeiro as simplificações da nota da seção 3.1 e meça de novo; se ainda estourar, pare e relate.

**Passo 3 — `src/compile.ts` (parte 1: erros e nomes).** `DeclarationError`, `DeclarationCode`, `validateName`. Testes de `compile.test.ts` do grupo "names".
*Pronto quando:* `bun test src/compile.test.ts` passa.

**Passo 4 — `src/nodes.ts`.** `DEF`, `NodeDef`, `StageDef`, `PipeDef`, `step`, `strategy`, `when`, `isNode`, `defOf`, `setRef`, `validateOptions`. Nós congelados com `Object.freeze`.
*Pronto quando:* `bun test src/nodes.test.ts` passa.

**Passo 5 — `src/runtime.ts`.** `runtime`, `install`, `need`, `prepare` e os tipos dos ganchos.
*Pronto quando:* `bun test src/runtime.test.ts` passa.

**Passo 6 — `src/compile.ts` (parte 2) e `src/describe.ts`.** `compilePipe` com as regras de caminho e `byPath`; `describeNode`; `CompiledPipe.describe()` guardado.
*Pronto quando:* `bun test src/compile.test.ts src/describe.test.ts` passa (os testes montam `PipeDef` à mão até o passo 7 e, depois dele, pelo `pipe()`).

**Passo 7 — `src/pipe.ts`.** `pipe`, `pipe.sync`, `pipe.fromJSON`, protótipo dos métodos, validação por estágio, compilação guardada, `createPipe`, `pipeDefOf`. Troque os `declare const` de `src/types.test.ts` e dos fixtures pelos imports reais (`import { pipe, step, strategy, when } from "./index"`).
*Pronto quando:* `bun test` passa inteiro; `bun check` passa; `bun run test:type-perf` continua dentro dos tetos.

**Passo 8 — `src/index.ts`, `CHANGELOG.md`, `scripts/build.ts`, `scripts/smoke.mjs`, `src/portability.test.ts`.**
*Pronto quando:* `bun run build` gera `dist/index.js` e `dist/index.d.ts` (avisando que `src/testing/index.ts` ainda não existe); `bun run smoke` sai com 0 em Node 22; nenhum `dist/**/*.d.ts` tem especificador relativo (`"./x"` ou `"../x"`) sem `.js`.

**Passo 9 — verificação final e commit.** `bun test`, `bun check`, `bun run lint`, `bun run build`, `bun run smoke` e `bun run test:type-perf` passando. Commit local único, em conventional commits: `feat: declaration, types and compiled tree (part 1)`, com as linhas de atribuição que a sessão de execução indicar. Sem push.

## 5. Testes

### 5.1 `src/types.test.ts` (conferido por `bun check`)

Fixtures comuns no topo do arquivo: `User`, `Profile`, `Orders` (`method: "pix" | "card"`), `Payment`, `Receipt`; `declare function findUser(id: string): Promise<User>`; `declare function fetchOrders(s: { user: User }): Promise<Orders>`; os pipes `enrich` (`pipe<User, Profile, { user: User }>`, passos `raw` e `profile`), `pay` (`pipe<Orders, Payment>`, passos `auth` e `capture`) e `checkout` (o exemplo da seção 0). Igualdade de tipo por assignabilidade mútua (`type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false`), porque `{ ok: boolean } | { ok: boolean }` não passa num `Equal` estrito.

Inferência (cada caso é um trecho que compila sem anotação e termina com `const _: Same<..., ...> = true`):

| Caso | O que confere |
| --- | --- |
| I01 `first stage reads input` | `s.input` é `Entry` no 1º passo |
| I02 `later stage reads awaited output` | o 2º passo vê a chave do 1º como `User`, não `Promise<User>` |
| I03 `parallel branches read the state before` | ramos veem `user`; depois do grupo, `profile` e `orders` existem |
| I04 `from inside parallel` | `enrich.from((s) => s.user)`: `s` tem `user` |
| I05 `from as a step value` | `.step({ p: pay.from((s) => s.orders) })`: `s` tipado; `s.p` é `Payment` |
| I06 `when with a function` | predicado e nó tipados; saída `string | undefined` |
| I07 `when with a mounted pipe` | `when(pred, pay.from((s) => s.orders))`: saída `Payment | undefined` |
| I08 `strategy cases inline` | seletor e casos tipados; saída é a união dos casos |
| I09 `strategy case wrapping a mounted pipe in step` | `card: step(pay.from((s) => s.orders), { retry: { times: 3, delay: 200 }, timeout: 2000 })` |
| I10 `strategy over string with otherwise` | `strategy((s) => s.user.id, { a: () => 1 }, { otherwise: () => "x" })`: saída `number | string` |
| I11 `step codec types` | `encode: (v) => v.toISOString()` com `v: Date`; `decode: (x) => new Date(x)` com `x: string` |
| I12 `ctx.parent` | `ctx.parent.user.tenant` em `enrich`; `ctx.parent.tenant` em `when` de um pipe com `Parent = { tenant: string }` |
| I13 `sync pipe infers the same` | `pipe.sync<number, string>`: `s` tipado; `run` devolve `string`, não `Promise` |
| I14 `twelve inline stages` | cadeia de 12 `.step` com lambdas, cada uma lendo a anterior |
| I15 `sync pipe mounted in async` | `pipe<Orders>(...).step({ a: syncPay.from((s) => s.input) })` compila |
| I16 `StateOf, StateAt and StepsOf` | `StepsOf<typeof checkout>` é a união exata; `StateAt<typeof checkout, "payment">` tem `input`, `user`, `profile`, `orders`, `review` e não tem `payment`; `StateOf` não tem a chave de símbolo do pai |
| I17 `Snapshot narrows by at` | `if (snap.at === "payment")`, `snap.state.review` existe e `snap.state.receipt` não é chave conhecida; com `encode` para `string`, o tipo é `string`; um passo com `snapshot: false` não aparece |
| I18 `PathsOf includes nested paths` | `"profile/raw"`, `"payment:card"`, `"payment:card/auth"` e `"payment:pix"` são atribuíveis a `PathsOf<typeof checkout>` |
| I19 `runFrom and replace are typed` | `checkout.runFrom("payment", state)` com o estado de I16; `replace: { "profile/raw": () => ({}) }` compila |
| I20 `run requires parent only when declared` | `enrich.run(user, { parent: { user } })` compila; `pay.run(order)` compila sem opções |
| I21 `run returns Promise of Output` | `checkout.run(input)` é `Promise<Receipt>` |

Erros (cada um com `// @ts-expect-error <motivo>` na linha):

| Caso | Linha com erro |
| --- | --- |
| E01 `reads a step that has not run` | `pipe<number>("n").step({ a: (s) => s.b })` |
| E02 `duplicate step name` | `checkout.step({ user: () => 1 })` |
| E03 `duplicate name in a parallel branch` | `checkout.parallel({ user: () => 1 })` |
| E04 `stage with two keys` | `checkout.step({ x1: () => 1, x2: () => 2 })` |
| E05 `empty stage` | `checkout.step({})` |
| E06 `reserved input` | `checkout.step({ input: () => 1 })` |
| E07a–E07h `forbidden names` | `"a/b"`, `"a:b"`, `"a+b"`, `"a(b"`, `"a)b"`, `"$a"`, `"~a"`, `""` |
| E08 `non-exhaustive strategy` | `checkout.step({ z: strategy((s) => s.orders.method, { pix: () => 1 }) })` |
| E09 `strategy over string without otherwise` | `checkout.step({ z: strategy((s) => s.user.id, { a: () => 1 }) })` |
| E10 `Promise in a sync step` | `pipe.sync<number>("n").step({ a: async () => 1 })` |
| E11 `async case in a sync strategy` | strategy com caso `async` em `pipe.sync` |
| E12 `async pipe mounted in a sync pipe` | `pipe.sync<Orders>("n").step({ a: pay.from((s) => s.input) })` |
| E13 `timeout in a sync pipe` | `pipe.sync<number>("n").step({ a: step(() => 1, { timeout: 5 }) })` |
| E14 `retry delay in a sync pipe` | `pipe.sync<number>("n").step({ a: step(() => 1, { retry: { times: 1, delay: 5 } }) })` |
| E15 `concurrency in a sync pipe` | `pipe.sync<number>("n").parallel({ a: () => 1 }, { concurrency: 2 })` |
| E16 `mounted pipe whose parent does not match` | `pipe<number>("n").step({ p: enrich.from(() => ({ id: "", tenant: "" })) })` |
| E17 `last output differs from Output` | `pipe<number, string>("m").step({ a: () => 1 }).run(1)` |
| E18 `runFrom with incomplete state` | `checkout.runFrom("payment", { input })` |
| E19 `replace with unknown path` | `checkout.run(input, { replace: { nope: () => 1 } })` |
| E20 `run without the declared parent` | `enrich.run(user)` |
| E21 `from selecting the wrong entry` | `pay.from((s: { a: number }) => s.a)` usado como valor de passo |
| E22 `encode/decode disagree` | `step(() => new Date(), { encode: (v) => v.getTime(), decode: (x: string) => new Date(x) })` |

### 5.2 Testes de runtime

`src/compile.test.ts`
- names: "accepts plain names"; "rejects / : + ( ) with invalid-name"; "rejects names starting with $ or ~"; "rejects the empty name"; "rejects input, __proto__, constructor and prototype as step names with reserved-name"; "accepts input as a case name".
- tree: "compiles the checkout example into the expected paths": a lista exata, em ordem de profundidade, é `""`, `user`, `(profile+orders)`, `profile`, `profile/raw`, `profile/profile`, `orders`, `review`, `payment`, `payment:pix`, `payment:card`, `payment:card/auth`, `payment:card/capture`, `receipt`.
- "byPath has one entry per path and keeps the outer node of step(pipe) and when"
- "strategy cases use step:case and otherwise uses step:otherwise"
- "a pipe mounted twice is compiled under each prefix"
- "parallel group name and path join the branch keys in declaration order"
- "inserting a step keeps the paths of the others"
- "mode: nested pipe nodes take their own mode; other nodes take the enclosing mode"
- "a plain function stage keeps the user function as fn"
- "options, select, pipe and ref are carried to the compiled node"
- "a pipe mounted without .from has no select"
- "DeclarationError has name, code, pipe and path, and is instanceof Error"

`src/nodes.test.ts`
- "step(fn, options) builds a frozen step definition"
- "step(pipe) and step(pipe.from(select)) keep the target"
- "step rejects a target that is neither a function nor a pipe"
- "step validates retry.times, retry.delay, retry.when, timeout, capture, encode/decode pairs, snapshot and unknown keys"
- "strategy requires a function selector and at least one case"
- "strategy validates case names and rejects otherwise together with a case named otherwise"
- "when requires a function predicate and a function or node"
- "setRef returns a new node with ref and leaves the original unchanged"
- "isNode and defOf recognize nodes and pipes only"

`src/pipe.test.ts`
- "pipe(name) is an empty async pipe; pipe.sync(name) is sync"
- "pipe rejects an empty name"
- "step returns a new pipe and leaves the original unchanged"
- "step rejects zero or several keys, duplicates, reserved and malformed names with the right code and path"
- "parallel rejects an empty group, duplicate names and a concurrency below 1"
- "sync pipes reject timeout, retry.delay and concurrency, also inside strategy cases, when nodes and parallel branches"
- "sync pipes reject async functions and mounted async pipes; async pipes accept mounted sync pipes"
- "from requires a function and returns a frozen mount"
- "describe returns the same object on every call (compiled once)"
- "run delegates to runtime.execute with the compiled pipe, input, options and prepared internal" (instala um `execute` falso que grava os argumentos e restaura o `runtime` no `afterEach`)
- "run of a sync pipe calls executeSync and returns its value without a Promise"
- "run throws synchronously when the executor is not installed"
- "runFrom passes startAt and uses state.input as input"
- "runFrom rejects a path that is not a top-level step"
- "resume, toJSON and pipe.fromJSON delegate to runtime and throw when it is missing"
- "observers without createSink and onSnapshot without createCheckpoint throw a clear error"
- "createPipe builds a pipe with the same validation"

`src/describe.test.ts`
- "describes the checkout example" (objeto `Description` completo e exato)
- "policy appears only with retry, timeout or concurrency"
- "cases list every case in declaration order with otherwise last"
- "nested pipe descriptions carry the pipe name"
- "describe never calls user functions" (todas as funções do pipe lançam se chamadas)
- "JSON.stringify of a description is stable and has no undefined keys"

`src/runtime.test.ts`
- "install merges implementations and later installs override"
- "need returns the implementation or throws naming the feature and the key"
- "prepare builds no sink without observers and calls createSink with observers and capture"
- "prepare builds a checkpoint only with onSnapshot"
- "prepare merges extra fields (startAt)"

`src/portability.test.ts`
- "no source module imports node: or uses Bun, process or Buffer": lê cada `src/**/*.ts` que não é teste e procura `from "node:`, `Bun.`, `process.` e `Buffer`.

### 5.3 `tests/type-perf`

Casos (código em `cases.ts`, o mesmo código nos fixtures):

| Caso | Conteúdo | Teto inicial |
| --- | --- | --- |
| `one stage` | `pipe<number>("a").step({ a: (s) => s.input })` | medido + 10% |
| `six stages plain` | 6 lambdas encadeadas | medido + 10% |
| `twelve stages plain` | 12 lambdas encadeadas | medido + 10% |
| `twelve stages mixed` | 12 passos alternando lambda, `when`, `strategy` com `step(pay.from(...), { retry })` e `.parallel` com `.from` | medido + 10%; **TARGET 50.000** |
| `twenty-four stages mixed` | o mesmo, com 24 passos | medido + 10% |
| `checkout` | o exemplo da seção 0 com `StateAt`, `Snapshot` e `PathsOf` usados | medido + 10% |

`type-perf.test.ts`:
- "edit cost of <caso> stays under its ceiling", para cada caso (instanciações por edição, como em `measureEdit` do Afora);
- "twelve stages mixed stays under TARGET";
- "growth from twelve to twenty-four mixed stages is at most 3x";
- "tsc 7 checks the fixtures without errors in under 0.5 s": roda `node_modules/.bin/tsc -p tests/type-perf/fixtures/tsconfig.json --extendedDiagnostics`, lê `Instantiations` e `Check time` da saída e imprime os dois.

## 6. Riscos e decisões em aberto

| # | Risco ou decisão | Recomendação |
| --- | --- | --- |
| D1 | A forma variádica do mestre não fecha (seção 0) | Adotar o encadeamento de records de uma chave (C1). Decisão do coordenador ou do usuário antes de executar |
| D2 | A chave de símbolo do pai aparece no hover de `s` (`WithParent<{ tenant: string }>`) | Aceitar: foi o que fez `ctx.parent` funcionar nos auxiliares (R3). `StateOf`/`StateAt` tiram a chave. Documentar no README (Parte 3) |
| D3 | A saída final diferente de `Output` dá erro em `run`, não na linha da declaração | Aceitar: num encadeamento não se sabe qual passo é o último. A mensagem nomeia `last` e `output`. Também `from` de pipe incompleto deveria acusar; fazer se não pesar no orçamento, senão registrar |
| D4 | `step` e `when` dependem da ordem dos overloads (nó antes de função) | Manter, com comentário no código, e com os casos I07 e I09 guardando a ordem |
| D5 | `SyncValue` rejeita qualquer objeto com `then` em pipe síncrono | Aceitar e documentar: é a mesma definição de thenable do runtime |
| D6 | `PathsOf` e `Snapshot` não foram provados e podem pesar | Medir no passo 2; simplificar na ordem da nota da seção 3.1 |
| D7 | `strategy` aceita só chaves `string` | Manter (contrato: o seletor devolve `string`). Número vira `String(n)` no seletor |
| D8 | Função comum que devolve `Promise` em `pipe.sync` só é pega na execução | A declaração pega `async function`; o executor síncrono (Parte 2) lança ao receber thenable |
| D9 | `"sideEffects": false` faria um bundler descartar os `import "./run"` instaladores | Não declarar `sideEffects` no `package.json` |
| D10 | `./testing` não existe até a Parte 3, e o build conferiria a entrada | O build avisa e segue quando a fonte não existe; falha quando a fonte existe e o JS não |
| D11 | `bun check` não verificado nesta prova | Se não existir ou não ler o `tsconfig.json`, trocar os scripts `check`/`typecheck` por `tsc --noEmit -p tsconfig.json` e avisar o coordenador |
| D12 | A função livre `parallel` sai da API | `parallel({...})` como argumento perde o tipo do estado (V2). O método `.parallel` cobre o mesmo uso. O JSON (Parte 4) não muda |
| D13 | `{ ok: boolean } | { ok: boolean }` no hover quando dois casos devolvem tipos estruturalmente iguais | Cosmético; aceitar |
| D14 | Cada `.step` cria um objeto pipe novo | Custo só na declaração. A compilação é feita uma vez e guardada |

## 7. Mudanças pedidas na seção de contratos

**C1. Superfície de declaração (API pública).** Em vez de `pipe<E, O, P>(nome)(r1, ..., r12)`:
```ts
pipe<Entry, Output = unknown, Parent = unknown>(name)              // devolve um pipe vazio
	.step({ key: value })                                          // exatamente uma chave
	.parallel({ a: value, b: value }, { concurrency?: number })    // grupo; cada chave entra no estado
pipe.sync<Entry, Output = unknown, Parent = unknown>(name)          // idem, modo síncrono
```
A função livre `parallel` sai da API e de `src/nodes.ts`. Não há limite de 12 estágios; o trecho "acima de 12 estágios, a saída é aninhar pipes" e o bloco de overloads da seção "Tipos" saem do mestre. Motivo: seção 0 (V2, V3, V5). O exemplo novo da API está na seção 0.

**C2. Codificação de `Pipe`.** `Pipe<Entry, Output, Parent, Stages, M>` mantém os 5 genéricos, e `Stages` passa a ser `Track<Entradas, Estado, Último>` (seção 3.1). `Pipe` ganha os métodos `step` e `parallel`, estende `Node<PipeInfo<...>>` (chave de runtime `"~esteira"` e chave fantasma `[nodeTypes]`), e `run` passa a ser propriedade condicional, que só é chamável quando o último passo devolve `Output`.

**C3. O pai viaja no estado.** O tipo do estado inclui `WithParent<Parent>` (chave de símbolo só de tipo); `ctx` é `Context<ParentOf<S>>`. `StateOf`, `StateAt` e `Snapshot` não expõem essa chave. Motivo: R3.

**C4. Tipos dos ganchos em `src/runtime.ts`.** `Internal`, `Sink`, `Checkpoint`, `Execute` e `ExecuteSync` são declarados em `src/runtime.ts` (Parte 1); `src/run.ts` e `src/run-sync.ts` (Parte 2) os importam em vez de declará-los. Motivo: `runtime.ts` precisa compilar antes de a Parte 2 existir. As formas são as do contrato, sem mudança.

**C5. `run` exige `parent` quando o pipe declara `Parent`.** Forma exata:
```ts
run: (input: Entry, ...options: unknown extends Parent
	? [options?: RunOptions<Self>]
	: [options: RunOptions<Self> & { parent: Parent }]) => M extends "sync" ? Output : Promise<Output>;
```
O padrão de `Parent` em `pipe()` é `unknown` (pipe que não exige pai).

**C6. Regras de nome.** Além das do contrato, também são proibidos: o nome vazio; o prefixo `~` (a chave `"~esteira"` marca nós em runtime); e, para passos, `__proto__`, `constructor` e `prototype` (código `reserved-name`). Nomes de caso de `strategy` seguem as regras de caractere (eles entram no caminho `passo:caso`), mas podem ser `input`. O caso padrão tem nome `otherwise` e caminho `passo:otherwise`; um caso chamado `otherwise` junto com `options.otherwise` é erro de declaração (`otherwise-conflict`).

**C7. Campo `pipe` em `CompiledNode` e `Description`.** `pipe?: string`, com o nome do pipe aninhado, presente nos nós `kind: "pipe"` que não são a raiz. Motivo: o `name` desses nós é a chave do passo, e o executor (`ctx.pipe`), o monitor, o `renderTree` e o otel (`esteira.pipe`) precisam do nome do pipe.

**C8. `byPath` e alvos com o mesmo caminho.** `step(pipe, ...)` e `when(pred, nó)` compartilham o caminho com o `target`. `byPath` guarda o nó de fora, e o de dentro se alcança por `.target`. Em `Description`, o alvo aparece como o único filho, com o mesmo `path`.

**C9. `PipeSpec` e `Registry` em `src/types.ts`.** Os dois são declarados em `src/types.ts` (é ali que `Pipe.toJSON(): PipeSpec` precisa deles), com o corpo provisório da seção 3.1. O corpo é da Parte 4, que pode editar essas duas declarações (e `SpecStage`, `SpecNode`, `SpecPolicy`) em `src/types.ts`.

**C10. `Mounted` com 5º genérico.** `Mounted<S, Output, Parent, M, Stages extends Track = Track>`, para que `PathsOf` alcance os caminhos do pipe montado.

**C11. Semântica de `Snapshot.at` e `Checkpoint.at`.** `at` é o caminho do próximo nó a rodar (de qualquer nível); `null` quando a execução terminou. O tipo `Snapshot<P>` discrimina pelo passo do nível da raiz que contém `at` (`K`, ``${K}/${string}`` ou ``${K}:${string}``). Se a Parte 4 escolher outra semântica, `Snapshot<P>` muda junto.

**C12. Novos artefatos da Parte 1.** `DeclarationError` (com `code`, `pipe`, `path`) e `DeclarationCode`, exportados por `src/index.ts` a partir de `src/compile.ts`. Internos: `install`, `need` e `prepare` em `src/runtime.ts`; `createPipe` e `pipeDefOf` em `src/pipe.ts`; `setRef`, `isNode` e `defOf` em `src/nodes.ts`. Arquivos novos: `scripts/smoke.mjs` e `src/portability.test.ts`.

**C13. Assinaturas de `runtime`.** `resume`, `toJSON` e `createCheckpoint` recebem o `CompiledPipe` (não o objeto pipe); `fromJSON` devolve `DynamicPipe`. Quem instala `resume` deve usar `prepare(pipe, options, { restored, resumed: true })` para montar o `Internal`, como `run` faz.

**C14. `package.json` sem `"sideEffects": false`.** Os módulos instaladores têm efeito ao serem importados (D9).

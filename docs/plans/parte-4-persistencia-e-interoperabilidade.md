# Parte 4 — Persistência e interoperabilidade

Plano detalhado da Parte 4 da Esteira: retratos, codec, `resume`, `SnapshotMismatch`, `version`, definição por JSON com registro e validação, e `packages/otel`. Vale o plano mestre (`docs/plans/plano-mestre.md`) em caso de conflito; o que este plano precisa que mude no mestre está na seção 7.

Convenções deste texto: "executor" é o código da Parte 2 (`src/run.ts`, `src/run-sync.ts`); "árvore compilada" é o `CompiledPipe` da Parte 1 (`src/compile.ts`); "caminho" segue as regras de caminho do mestre (`user`, `profile/raw`, `payment:card`, `(profile+orders)`). Código, nomes e mensagens de erro em inglês.

---

## 1. O que a parte entrega, e em qual versão

| Item | Versão | Arquivo |
| --- | --- | --- |
| Nada desta parte entra na 0.1. A 0.1 só precisa que `runtime.createCheckpoint` ausente não quebre `run` sem `onSnapshot` (responsabilidade da Parte 1). | 0.1 | — |
| `versionOf(pipe)`: hash síncrono, sem `node:`, da estrutura de `describe()` mais as marcas de codec e de `snapshot: false` | 0.2 | `src/version.ts` |
| Retrato: construção a partir do gancho `checkpoint`, codec por passo (`encode`), `snapshot: false`, chamada e espera de `onSnapshot` (assíncrono serializado; síncrono em `pipe.sync`), erros de `onSnapshot` e de `encode` com `phase: "snapshot"`, último retrato para `failureOf(error).snapshot` | 0.2 | `src/snapshot.ts` |
| `resume`: validação do retrato, `SnapshotMismatch`, `decode`, tradução para `restored`/`resumed`/`choices` do executor, paralelo parcial, aninhado interrompido, strategy em andamento, `snapshot: false` | 0.2 | `src/resume.ts` |
| Texto do README sobre retratos, "pelo menos uma vez" e idempotência (entregue ao coordenador/Parte 3; ver 7.12) | 0.2 | — |
| Definição por JSON: tipos do spec, registro, `pipe.fromJSON(spec, registry)`, `toJSON()` com nós opacos, caminhos `$a.b`, modelos (`from`/`value`), políticas no spec, modo síncrono, validação na carga com `InvalidSpec` e `issues` localizados | 0.3 | `src/json.ts` |
| `esteira-otel`: `otelObserver(tracer?)`, um span por nó com pai explícito, atributos `esteira.*`, nenhum valor exportado | depois | `packages/otel/` |

Exports públicos que a parte devolve ao coordenador para `src/index.ts`: `SnapshotMismatch` (de `src/resume.ts`) e `InvalidSpec` (de `src/json.ts`). Os tipos públicos do spec e do registro vão para `src/types.ts` (pedido 7.1). `packages/otel` exporta `otelObserver` e `ESTEIRA_TRACER_NAME`.

---

## 2. Arquivos

| Arquivo | Responsabilidade |
| --- | --- |
| `src/version.ts` | `fnv1a64(text)`, `canonical(value)` (JSON com chaves ordenadas), `versionOf(pipe)` com cache num `WeakMap<CompiledPipe, string>`. Puro e síncrono; usa só `TextEncoder` e `BigInt`. Não se instala no runtime (é importado por `snapshot.ts` e `resume.ts`). |
| `src/version.test.ts` | Vetores do FNV-1a, estabilidade, o que muda e o que não muda o hash. |
| `src/snapshot.ts` | `createCheckpoint(pipe, options, seed?)`: devolve o `Checkpointer` (função de checkpoint com `last()`) ou `undefined` sem `onSnapshot`. `buildSnapshot`, cache de valores codificados, conjunto de caminhos excluídos (`snapshot: false`), fila de `onSnapshot`, marcação de falhas `phase: "snapshot"`. Instala `runtime.createCheckpoint` ao ser importado. |
| `src/snapshot.test.ts` | Forma do retrato, codec, exclusão, espera de `onSnapshot`, erros de `onSnapshot`/`encode`, modo síncrono, valores em claro com `capture` desligado. |
| `src/resume.ts` | `SnapshotMismatch`, `validateSnapshot`, `restorePlan` (decode, `restored`, `choices`, `seed`), `resume(pipe, snapshot, options)`. Instala `runtime.resume`. |
| `src/resume.test.ts` | Retomada caso a caso (ver 5.3), "pelo menos uma vez", idempotência por `runId`+`path`, testes de tipo de `resume`. |
| `src/json.ts` | `InvalidSpec`, analisador de caminhos e modelos, validador (coleta `issues` com ponteiro JSON e caminho do nó), construtor via API pública (`pipe`, `pipe.sync`, `step`, `strategy`, `when`, `parallel`), marcação das funções geradas (`WeakMap<Function, Tag>`), `toJSON(pipe)`. Instala `runtime.fromJSON` e `runtime.toJSON`. |
| `src/json.test.ts` | Carga, execução, ida e volta, opacos, os erros de validação, modo síncrono, spec no formato que os steps do Afora gerariam, testes de tipo do spec. |
| `packages/otel/package.json` | `esteira-otel`, `"private": true`, peer `@opentelemetry/api` e `esteira`. |
| `packages/otel/tsconfig.json` | Estende `../../tsconfig.json`; `paths: { "esteira": ["../../src/index.ts"] }`. |
| `packages/otel/src/index.ts` | `ESTEIRA_TRACER_NAME`, `otelObserver(tracer?)`. |
| `packages/otel/src/index.test.ts` | Testes com `InMemorySpanExporter`. |
| `packages/otel/README.md` | Uso, atributos, garantia de não exportar valores (inglês). É documentação do pacote, dono Parte 4. |

Nenhum outro arquivo é criado ou alterado por esta parte. Alterações em `package.json`, `tsconfig.json`, `src/types.ts`, `src/index.ts` e `CHANGELOG.md` são pedidas na seção 7.

---

## 3. Assinaturas

### 3.1 Consumidas de outras partes

```ts
// src/types.ts (Parte 1)
import type {
	Context, Description, Mode, NodeKind, NodeStatus, Observer, Pipe, PipeEvent,
	RunOptions, Snapshot, StepOptions, TrailEntry,
	// pedidos em 7.1 (definidos na 3.3 deste plano):
	PipeSpec, StageSpec, NodeSpec, Template, SpecPath, Registry, Codec, RegisteredFunction, SpecIssue, UntypedPipe, SnapshotData,
} from "./types";

// src/compile.ts (Parte 1)
import type { CompiledNode, CompiledPipe } from "./compile";
// Premissas (pedido 7.4): byPath cobre todos os níveis (aninhados, casos de strategy e seus
// descendentes, alvo de when); compile preserva a identidade de fn, selector, predicate e
// select ao montar um pipe em outro (não embrulha as funções).

// src/pipe.ts e src/nodes.ts (Parte 1): builders públicos, usados por json.ts sem tipos estáticos
import { pipe } from "./pipe";                      // pipe(name)(...stages), pipe.sync(name)(...stages)
import { parallel, step, strategy, when } from "./nodes";
// Premissa (pedido 7.5): a implementação de runtime aceita qualquer número de estágios
// (o limite de 12 é só dos overloads) e expõe o pipe compilado por compiledOf.
import { compiledOf } from "./pipe";              // compiledOf(p: Pipe<any, any, any, any, Mode>): CompiledPipe

// src/runtime.ts (Parte 1)
import { runtime } from "./runtime";
// Campos que esta parte instala: createCheckpoint, resume, toJSON, fromJSON.
// Campos que esta parte chama: execute, executeSync (Parte 2), createSink (Parte 3).

// src/run.ts (Parte 2)
import type { Checkpoint, Internal } from "./run";
// Com os campos pedidos em 7.2: Internal.choices, Internal.checkpoint com last(), Checkpoint.completed.

// src/errors.ts (Parte 2)
import { markFailure } from "./errors";
// markFailure(error: unknown, info: { pipe: string; path: string; attempt: number; phase: "snapshot" | ...; snapshot?: unknown }): void
// Premissa (pedido 7.3): a primeira marca vence; o executor não sobrescreve phase "snapshot".
```

Como o pipe chama esta parte (Parte 1, `src/pipe.ts`), descrito para que as duas partes batam:

```ts
// run(input, options):
const checkpoint = runtime.createCheckpoint?.(compiled, options);       // undefined sem onSnapshot
if (options?.onSnapshot && !runtime.createCheckpoint) throw new Error("esteira: snapshots are not installed (import \"esteira\")");
runtime.execute(compiled, input, options, { sink, checkpoint });
// resume(snapshot, options):
return runtime.resume(compiled, snapshot, options);                     // erro claro se não instalado
// toJSON():
return runtime.toJSON(compiled);
// pipe.fromJSON(spec, registry):
return runtime.fromJSON(spec, registry);
```

### 3.2 Expostas por `src/version.ts` (internas)

```ts
/** FNV-1a 64-bit over the UTF-8 bytes of text, as 16 lowercase hex digits. */
export function fnv1a64(text: string): string;

/** JSON with object keys sorted, arrays in order, undefined properties dropped. */
export function canonical(value: unknown): string;

/** The format tag hashed in front of the structure; bump it when the algorithm or the inputs change. */
export const VERSION_FORMAT = "esteira-snapshot/1";

/** "1:" + fnv1a64(VERSION_FORMAT + "\n" + canonical(structureOf(pipe))), cached per CompiledPipe. */
export function versionOf(pipe: CompiledPipe): string;

/** The hashed structure: describe() without policy, plus codec and snapshot marks per node. */
export function structureOf(pipe: CompiledPipe): unknown;
```

Algoritmo:

```ts
const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;
export function fnv1a64(text: string): string {
	let hash = OFFSET;
	for (const byte of new TextEncoder().encode(text)) {
		hash ^= BigInt(byte);
		hash = (hash * PRIME) & MASK;
	}
	return hash.toString(16).padStart(16, "0");
}
```

`structureOf` percorre `pipe.describe()` e, para cada `Description`, produz:

```ts
type Hashed = {
	kind: NodeKind; name: string; path: string; mode: Mode;
	cases?: string[];            // como describe() devolve
	children: Hashed[];          // em ordem
	codec?: true;                // byPath.get(path)?.options tem encode ou decode
	snapshot?: false;            // byPath.get(path)?.options?.snapshot === false
};
```

O que **entra**: nome do pipe raiz, e por nó `kind`, `name`, `path`, `mode`, `cases`, a ordem dos filhos, a presença de codec e `snapshot: false`.
O que **não entra**: `policy` (retry, timeout, concurrency), `capture`, `ref` de JSON, corpo de funções, seletores e predicados. Motivo: mudar política não muda a forma do estado; mudar codec ou exclusão muda a forma do retrato.
**Limite documentado** (TSDoc de `versionOf` e README): mudar o corpo de uma função, trocar a função registrada sob um nome, ou mudar o seletor sem mudar os casos não é detectado.
Síncrono e sem `node:`: `TextEncoder` e `BigInt` existem em Bun, Node >= 22 e navegador; roda dentro de `pipe.sync`. Custo: uma vez por `CompiledPipe` (cache).

### 3.3 Tipos do spec, do registro e do retrato (pedidos para `src/types.ts`, 7.1)

```ts
/** A path into the state: "$input", "$input.id", "$user.address.0", "$parent.tenant". */
export type SpecPath = `$${string}`;

/** A JSON value whose strings that start with "$" are paths, resolved when the node runs. */
export type Template =
	| SpecPath
	| string
	| number
	| boolean
	| null
	| readonly Template[]
	| { readonly $literal: unknown }
	| { readonly [key: string]: Template };

export interface SpecRetry {
	readonly times: number;
	readonly delay?: number;         // ms; not allowed in "sync"
	readonly when?: string;          // name in registry.retryWhen
}

/** Policy keys a "use", "pipe" or "value" node may carry. */
export interface SpecPolicy {
	readonly retry?: SpecRetry;      // not on "value"
	readonly timeout?: number;       // not on "value"; not allowed in "sync"
	readonly capture?: false;
	readonly codec?: string;         // name in registry.codecs
	readonly snapshot?: false;
}

type Not<K extends string> = { readonly [P in K]?: never };
type Kinds = "use" | "pipe" | "strategy" | "when" | "value" | "opaque";

export type UseSpec = SpecPolicy & Not<Exclude<Kinds, "use">> & {
	readonly use: string;            // name in registry.functions
	readonly from?: Template;        // when present, the function gets the resolved value instead of the state
};
export type PipeRefSpec = SpecPolicy & Not<Exclude<Kinds, "pipe">> & {
	readonly pipe: string | InlinePipeSpec;   // name in registry.pipes, or an inline pipe
	readonly from?: Template;                 // entry of the mounted pipe; default: the whole state
};
export type StrategySpec = Not<Exclude<Kinds, "strategy">> & {
	readonly strategy: SpecPath;
	readonly cases: { readonly [key: string]: NodeSpec };
	readonly otherwise?: NodeSpec;
};
export type WhenSpec = Not<Exclude<Kinds, "when">> & {
	readonly when: SpecPath;         // truthy runs "then"
	readonly then: NodeSpec;
};
export type ValueSpec = Pick<SpecPolicy, "capture" | "codec" | "snapshot"> & Not<Exclude<Kinds, "value">> & {
	readonly value: Template;        // the node's output is the resolved template
};
/** Produced by toJSON() only; fromJSON() rejects it. */
export type OpaqueSpec = Not<Exclude<Kinds, "opaque">> & {
	readonly opaque: NodeKind;
	readonly path: string;
	readonly reason: OpaqueReason;
};
export type OpaqueReason = "function" | "selector" | "predicate" | "from" | "codec" | "retry.when" | "retry.delay" | "capture";

export type NodeSpec = UseSpec | PipeRefSpec | StrategySpec | WhenSpec | ValueSpec | OpaqueSpec;

export interface ParallelSpec {
	readonly parallel: { readonly [key: string]: NodeSpec };
	readonly concurrency?: number;   // not allowed in "sync"
}
/** One key (the step name) with its node, or a parallel group. */
export type StageSpec = { readonly [key: string]: NodeSpec } | ParallelSpec;

export interface InlinePipeSpec {
	readonly name: string;
	readonly mode?: Mode;            // default: the mode of the enclosing pipe
	readonly stages: readonly StageSpec[];
}
export interface PipeSpec {
	readonly name: string;
	readonly mode?: Mode;            // default "async"; toJSON() always writes it
	readonly stages: readonly StageSpec[];
}

export interface Codec<Out = unknown, Encoded = unknown> {
	encode(value: Out): Encoded;
	decode(data: Encoded): Out;
}
// biome-ignore lint/suspicious/noExplicitAny: registered functions are untyped by design
export type RegisteredFunction = (value: any, ctx: Context<unknown>) => unknown;

export interface Registry {
	readonly functions?: { readonly [name: string]: RegisteredFunction };
	readonly pipes?: { readonly [name: string]: Pipe<any, any, any, any, Mode> };
	readonly codecs?: { readonly [name: string]: Codec<any, any> };
	readonly retryWhen?: { readonly [name: string]: (error: unknown) => boolean };
}

export interface SpecIssue {
	readonly code:
		| "invalid_shape" | "invalid_name" | "reserved_name" | "duplicate_key"
		| "unknown_function" | "unknown_pipe" | "unknown_codec" | "unknown_retry_when"
		| "invalid_path" | "unknown_path" | "invalid_policy" | "mode_mismatch" | "opaque_node" | "invalid_registry";
	readonly pointer: string;        // JSON Pointer (RFC 6901) into the spec: "/stages/3/payment/cases/card/use"
	readonly path?: string;          // Esteira path of the node, when there is one: "payment:card"
	readonly message: string;
}

/** A pipe with no static types: what fromJSON gives. State, entry and output are unknown. */
export type UntypedPipe<M extends Mode = Mode> = Pipe<unknown, unknown, unknown, unknown, M>;

/** The runtime form of every Snapshot<P>: plain data. */
export interface SnapshotData {
	readonly pipe: string;
	readonly version: string;
	readonly runId: string;
	readonly input: unknown;
	readonly at: string | null;
	readonly state: { readonly [path: string]: unknown };
	readonly trail: readonly TrailEntry[];
}
```

Assinatura pedida para `pipe.fromJSON` (Parte 1, em `src/pipe.ts`):

```ts
fromJSON(spec: PipeSpec & { readonly mode: "sync" }, registry: Registry): UntypedPipe<"sync">;
fromJSON(spec: PipeSpec & { readonly mode?: "async" }, registry: Registry): UntypedPipe<"async">;
fromJSON(spec: PipeSpec, registry: Registry): UntypedPipe<Mode>;
```

### 3.4 Retrato: semântica dos campos

```ts
{
	pipe: "checkout",                 // compiled.name (pipe raiz)
	version: "1:3f2a9c0d11e4b7a6",    // versionOf(compiled)
	runId: "r-1",                     // checkpoint.runId; numa retomada, o runId do retrato
	input: { userId: "u1" },          // a entrada crua do run; sem codec (ver risco R4)
	at: "payment",                    // estágio do nível raiz ainda não terminado; null quando todos terminaram
	state: {                          // saída codificada de cada nó concluído, por caminho, em todos os níveis
		"user": { id: "u1", tenant: "t1" },
		"profile/raw": { score: 40 },
		"profile/profile": { score: 40, flagged: true },
		"profile": { score: 40, flagged: true },
		"orders": { method: "card" },
		"payment:card/auth": { token: "tk" },
	},
	trail: [ /* TrailEntry[], filtrado como abaixo */ ],
}
```

Regras de `state`:
- Entra todo caminho presente em `checkpoint.outputs`, exceto: o nó de grupo `parallel`, nós com `snapshot: false` e todos os seus descendentes (caminhos com prefixo `p/` ou `p:`), e saídas cujo valor codificado é `undefined` (a chave fica ausente, para o retrato em memória e o retrato após `JSON.stringify` serem iguais).
- Valor: `node.options.encode(raw)` se houver `encode`; senão `raw` como está.
- Todos os níveis ficam, inclusive os filhos de um aninhado já concluído (pedido do mestre: "em todos os níveis"); na retomada, filhos de um nó concluído são ignorados porque o nó inteiro é pulado.

Regras de `trail`:
- Cópia de `checkpoint.trail`, **menos** as entradas com status `ok`, `skipped` ou `restored` cujo caminho não está em `checkpoint.outputs`. Isso remove: casos de strategy não escolhidos (`skipped`, nunca entram no estado) e nós descartados por um retry do pai (o pai recomeçou do zero). Entradas `error`, `aborted`, `timeout` ficam como histórico.
- Motivo: na retomada, um caminho é "concluído" se está em `state` **ou** tem a última entrada do `trail` com status `ok`/`skipped`/`restored`. É assim que sobrevive um passo que devolve `undefined` (um `sendEmail` que devolve `void`) e um `when` pulado: `JSON.stringify` apaga `undefined`, e sem essa regra o efeito rodaria de novo.

Regra de `at` (definida pelo executor; pedido 7.2): caminho do primeiro estágio do nível raiz que não terminou. Num estágio `parallel`, a chave do primeiro ramo em ordem de declaração (o tipo `StateAt<P, primeiroRamo>` é o estado de antes do grupo, que é o que os ramos recebem). Quando o checkpoint vem de dentro de um aninhado em `profile`, `at` é `"profile"`. `null` depois do último estágio.

O retrato e `state` são congelados (`Object.freeze` raso). Valores codificados não são copiados: o mesmo objeto pode aparecer em retratos seguidos (cache).

### 3.5 Expostas por `src/snapshot.ts`

```ts
/** A checkpoint hook that also remembers the last snapshot it built, for failureOf(error).snapshot. */
export interface Checkpointer {
	(point: Checkpoint): void | Promise<void>;
	last(): SnapshotData | undefined;
}

/** What resume hands to the next run: restored values with their original encoded form, so they are not encoded again. */
export type Seed = ReadonlyMap<string, { readonly raw: unknown; readonly encoded: unknown }>;

/**
 * The checkpoint hook of one run, or undefined when options.onSnapshot is absent.
 * Snapshots hold plain values even when capture is off: capture governs events only.
 * Use encode on a step to mask or drop sensitive fields, or snapshot: false to leave it out.
 */
export function createCheckpoint(pipe: CompiledPipe, options: RunOptions<any> | undefined, seed?: Seed): Checkpointer | undefined;

/** Builds one snapshot; exported for tests. Throws what encode throws. */
export function buildSnapshot(pipe: CompiledPipe, point: Checkpoint, cache: Map<string, { raw: unknown; encoded: unknown }>): SnapshotData;

/** Paths left out of snapshots: nodes with snapshot: false and their descendants. Cached per CompiledPipe. */
export function excludedPaths(pipe: CompiledPipe): ReadonlySet<string>;
export function isExcluded(pipe: CompiledPipe, path: string): boolean;

// efeito ao importar:
runtime.createCheckpoint = createCheckpoint;
```

Comportamento de `createCheckpoint`:

1. Sem `options?.onSnapshot`: devolve `undefined` (caminho rápido do executor intacto; ver R2 sobre `failureOf().snapshot` sem `onSnapshot`).
2. Prepara `version = versionOf(pipe)` e `cache = new Map(seed)`.
3. A cada chamada `checkpoint(point)`:
   - Se já houve falha nesta execução (`failed`), relança o mesmo erro (paralelo: os ramos irmãos param no próximo checkpoint).
   - `snapshot = buildSnapshot(...)` em `try`. Se `encode` lançar: `markFailure(error, { pipe: pipe.name, path: <caminho cujo encode lançou>, attempt: <attempts da última entrada desse caminho no trail, ou 1>, phase: "snapshot", snapshot: last })` com `last` = retrato anterior, `failed = error`, relança o erro original. A execução para com esse erro, sem embrulho.
   - `last = snapshot`.
   - Chama `onSnapshot(snapshot)`:
     - **Modo `sync`:** chamada direta. Se lançar: marca `phase: "snapshot"`, `path: point.completed`, `snapshot`, e relança. Se devolver um thenable: anexa `.then(undefined, () => {})` para não gerar rejeição não tratada e lança `new TypeError(`esteira: onSnapshot returned a Promise in the sync pipe "${pipe.name}" (after "${point.completed}"); it must be synchronous`)`, marcado do mesmo jeito.
     - **Modo `async`:** fila serializada. Se não há chamada pendente e `onSnapshot` devolve algo que não é thenable, devolve `undefined` (sem `Promise` extra). Senão, `pending = (pending ?? Promise.resolve()).then(() => onSnapshot(snapshot))`, com o retrato já construído antes de entrar na fila (o conteúdo reflete o momento do checkpoint). A promessa devolvida ao executor rejeita com o erro original de `onSnapshot`, marcado como acima, e marca `failed`. Com paralelo, duas chamadas nunca rodam ao mesmo tempo e chegam na ordem dos checkpoints.
4. `checkpointer.last()` devolve `last`. O executor chama `internal.checkpoint?.last?.()` ao marcar uma falha de passo, e é isso que aparece em `failureOf(error).snapshot` (pedido 7.2/7.3).

Cache: `cache.get(path)` é reaproveitado se `entry.raw === outputs.get(path)` (identidade); senão chama `encode` de novo. Caminhos que saíram de `outputs` (retry do pai) são removidos do cache. Com isso cada saída é codificada uma vez por execução, e cada retrato custa uma cópia rasa do mapa.

`onSnapshot` também é chamado depois de um passo com `snapshot: false` (o retrato avança `at` e o `trail`; só o valor fica fora).

### 3.6 Expostas por `src/resume.ts`

```ts
export type SnapshotMismatchReason = "shape" | "pipe" | "version" | "path";

/** A snapshot that this pipe cannot resume: wrong shape, other pipe, other structure, or unknown path. */
export class SnapshotMismatch extends Error {
	override readonly name = "SnapshotMismatch";
	readonly reason: SnapshotMismatchReason;
	readonly expected?: string;      // pipe name, version or valid paths summary
	readonly actual?: string;        // what the snapshot has
	readonly path?: string;          // for "path" and "shape" of a state entry
	constructor(reason: SnapshotMismatchReason, message: string, details?: { expected?: string; actual?: string; path?: string });
}

/** Throws SnapshotMismatch; returns the snapshot typed as plain data. */
export function validateSnapshot(pipe: CompiledPipe, snapshot: unknown): SnapshotData;

export interface RestorePlan {
	readonly restored: ReadonlyMap<string, unknown>;   // decoded values; presence (not value) marks a node as done
	readonly choices: ReadonlyMap<string, string>;     // strategy path -> case name; when path -> "then"
	readonly seed: Seed;                               // for createCheckpoint, so restored values are not encoded again
}
/** Decodes and plans; throws what decode throws, marked phase "snapshot". */
export function restorePlan(pipe: CompiledPipe, snapshot: SnapshotData): RestorePlan;

/** runtime.resume: validates, decodes and runs the rest. Async pipes reject (never throw); sync pipes throw. */
export function resume(pipe: CompiledPipe, snapshot: unknown, options?: RunOptions<any>): unknown;

// efeito ao importar:
runtime.resume = resume;
```

Validação (`validateSnapshot`), na ordem, cada uma lança `SnapshotMismatch`:
1. `shape`: `snapshot` é objeto; `pipe`, `version`, `runId` são strings; `at` é string ou `null`; `state` é objeto simples (protótipo `Object.prototype` ou `null`); `trail` é array de objetos com `path` string e `status` string. Mensagem: `snapshot.state must be a plain object`.
2. `pipe`: `snapshot.pipe !== pipe.name` → `Snapshot of pipe "x" cannot resume pipe "checkout"`.
3. `version`: `snapshot.version !== versionOf(pipe)` → `Snapshot version 1:aaa does not match pipe "checkout" (1:bbb): its structure changed`.
4. `path`: toda chave de `state` existe em `pipe.byPath` e não é `(grupo)`; `at` é `null` ou chave de estágio do nível raiz (para grupo, qualquer ramo). Caminho do `trail` desconhecido é ignorado (histórico). Esta checagem é quase sempre redundante com a versão, mas protege contra retrato editado à mão.

Plano (`restorePlan`):
1. Concluídos: `done = keys(state) ∪ { p | última entrada de p no trail tem status ok/skipped/restored }`, menos `isExcluded(pipe, p)` (um passo que passou a ter `snapshot: false` já teria mudado a versão; o filtro é defesa).
2. Para cada `p` em `done`: se `Object.hasOwn(state, p)`, `value = node.options?.decode ? decode(state[p]) : state[p]`; senão `value = undefined` (sem `decode`). Se `decode` lançar: `markFailure(error, { pipe: pipe.name, path: p, attempt: 0, phase: "snapshot" })` e relança o original.
3. `restored.set(p, value)`; `seed.set(p, { raw: value, encoded: state[p] })` quando havia valor.
4. `choices`: para cada nó `strategy` `S` não concluído, se algum caminho em `done` é o caminho de um caso `C` (`S.cases[c]` ou `S.otherwise`) ou descendente dele (prefixo `C.path + "/"` ou `C.path + ":"`), `choices.set(S.path, c)` (para `otherwise`, o nome que a Parte 1 usar no caminho; a comparação é por nó, não por texto). Para cada nó `when` `W` não concluído com descendente em `done` (prefixo `W.path + "/"` ou `W.path + ":"`), `choices.set(W.path, "then")`.

Execução (`resume`):
```ts
export function resume(pipe: CompiledPipe, snapshot: unknown, options: RunOptions<any> = {}): unknown {
	const go = () => {
		const data = validateSnapshot(pipe, snapshot);
		const plan = restorePlan(pipe, data);
		const runOptions = { ...options, runId: options.runId ?? data.runId };
		const internal: Internal = {
			sink: runtime.createSink?.(runOptions.observers, runOptions.capture),
			checkpoint: createCheckpoint(pipe, runOptions, plan.seed),
			restored: plan.restored,
			choices: plan.choices,
			resumed: true,
		};
		const exec = pipe.mode === "sync" ? runtime.executeSync : runtime.execute;
		if (!exec) throw new Error("esteira: the executor is not installed (import \"esteira\")");
		return exec(pipe, data.input, runOptions, internal);
	};
	if (pipe.mode === "sync") return go();
	try { return Promise.resolve(go()); } catch (error) { return Promise.reject(error); }
}
```

Decisões fixadas aqui:
- **`runId`:** a retomada usa o `runId` do retrato, salvo `options.runId`. Motivo: `ctx.runId` + `ctx.path` é a chave natural de idempotência e precisa ser igual na retomada; os retratos seguintes têm o mesmo `runId`, então quem guarda por `runId` sobrescreve o anterior.
- **Strategy em andamento:** o caso escolhido é **preservado**, não recalculado. Motivo: o caso escolhido pode já ter efeitos (`payment:card/auth` autorizou o cartão); o seletor pode ler algo que mudou (hora, `ctx`, dado externo); recalcular e cair em `pix` cobraria duas vezes. Quando nenhum nó do caso concluiu, não há `choices` e o seletor roda de novo (nada do caso foi registrado como feito; vale "pelo menos uma vez").
- **`at === null`:** o executor restaura tudo e devolve a saída do último estágio, sem rodar passos (exceto os com `snapshot: false`, que rodam de novo).
- **Paralelo parcial:** ramos em `done` são restaurados; os outros rodam com o estado de antes do grupo, respeitando `concurrency`.
- **Aninhado interrompido:** `profile/raw` em `done` e `profile` não: o executor entra em `profile`, recalcula `select` a partir do estado restaurado, pula `raw` e segue. Num `step(pipe, { retry })`, a tentativa interrompida é continuada, e o contador de tentativas recomeça em 1 (documentado).
- **`snapshot: false`:** não está em `done`, então roda de novo no seu lugar, e o estado que ele produz alimenta os passos seguintes (que podem estar restaurados).
- **`failureOf(error).snapshot`** numa falha depois da retomada: o último retrato desta execução, com os valores restaurados na forma codificada original (via `seed`).
- **`trail` da nova execução:** começa vazio e recebe as entradas `restored` que o executor emite; `snapshot.trail` antigo não é copiado para `ctx.trail`.
- **`replace` e `clock`:** passam direto; a versão é sempre a da árvore declarada.

### 3.7 Expostas por `src/json.ts`

```ts
/** A spec that cannot be loaded. issues lists every problem found, in spec order. */
export class InvalidSpec extends Error {
	override readonly name = "InvalidSpec";
	readonly issues: readonly SpecIssue[];
	constructor(issues: readonly SpecIssue[]);
	// message: `Invalid pipe spec "checkout": ${issues[0].message} at ${issues[0].pointer}${path ? ` (${path})` : ""}` + (n > 1 ? ` (and ${n - 1} more)` : "")
}

/** "$a.b.0" -> { root: "a", segments: ["b", "0"] }; undefined when malformed. */
export function parsePath(text: string): { root: string; segments: readonly string[] } | undefined;

/** Compiles a template into a resolver; paths are parsed once. */
export function compileTemplate(template: Template): (state: Record<string, unknown>, ctx: Context<unknown>) => unknown;

/** Every issue of spec against registry, without building anything. */
export function validateSpec(spec: unknown, registry: Registry): SpecIssue[];

/** runtime.fromJSON. Throws InvalidSpec. */
export function fromJSON(spec: unknown, registry: Registry): UntypedPipe;

/** runtime.toJSON. Never throws: what cannot be expressed becomes an OpaqueSpec. */
export function toJSON(pipe: CompiledPipe): PipeSpec;

// efeito ao importar:
runtime.fromJSON = fromJSON;
runtime.toJSON = toJSON;
```

#### Formato do spec

Exemplo completo (o checkout do mestre):

```json
{ "name": "checkout", "mode": "async", "stages": [
	{ "user": { "use": "findUser", "from": "$input.userId" } },
	{ "parallel": {
		"profile": { "pipe": "enrich", "from": "$user" },
		"orders": { "use": "fetchOrders", "from": { "userId": "$user.id", "limit": 10 } }
	}, "concurrency": 2 },
	{ "review": { "when": "$profile.flagged", "then": { "use": "awaitReview" } } },
	{ "payment": { "strategy": "$orders.method", "cases": {
		"pix": { "use": "payPix" },
		"card": { "pipe": "pay", "from": "$orders", "retry": { "times": 3, "delay": 200 }, "timeout": 2000 }
	}, "otherwise": { "use": "payManual" } } },
	{ "receipt": { "use": "build", "codec": "receipt", "snapshot": false } },
	{ "result": { "value": { "id": "$receipt.id", "user": "$user.id", "note": { "$literal": "$not-a-path" } } } }
] }
```

Regras:
- **Estágio:** objeto com exatamente uma chave (nome do passo → `NodeSpec`), **ou** objeto com a chave `parallel` (ramos) e opcionalmente `concurrency`. Por isso `parallel` é nome reservado em spec (`reserved_name`).
- **Nomes de passo em spec:** `^[A-Za-z_][A-Za-z0-9_-]*$` (`invalid_name`); reservados: `input`, `parent`, `parallel` (`reserved_name`). A gramática estreita torna `$a.b` sem ambiguidade (um passo chamado `a.b` é legal em TypeScript, não em JSON). Nomes de caso de strategy: qualquer string não vazia sem `/`, `:`, `+`, `(`, `)` (regras de caminho do mestre).
- **Nó:** exatamente uma chave de tipo entre `use`, `pipe`, `strategy`, `when`, `value` (`opaque` só sai de `toJSON`; na carga é `opaque_node`). Chave desconhecida ou de política não permitida para o tipo: `invalid_shape`/`invalid_policy`.
- **`use`:** função de `registry.functions`. Sem `from`, recebe `(state, ctx)`; com `from`, recebe `(resolvido, ctx)`. Com política, vira `step(fn, opções)`.
- **`pipe`:** nome em `registry.pipes` ou spec inline `{ name, mode?, stages }`. Sempre montado com `.from(select)`: com `from`, `select` resolve o modelo; sem `from`, `select = (s) => s` (o estado inteiro, como a montagem direta do mestre). Com política, vira `step(montado, opções)`.
- **`strategy`:** seletor é um caminho. Valor resolvido `string`, `number`, `boolean`, `undefined` ou `null` vira `String(v)` (`true` → `"true"`, `undefined` → `"undefined"`); objeto, array, função, symbol ou bigint lança `TypeError(`esteira: the selector "$orders.method" of "payment" resolved to an object; it must resolve to a string, number, boolean, null or undefined`)` na execução. Em JSON o tipo é sempre "string aberta": `otherwise` é opcional; sem caso e sem `otherwise`, vale o erro de "nenhum caso" da Parte 2. Política em `strategy`: `invalid_policy` (como em TypeScript, política fica no caso).
- **`when`:** predicado é um caminho; roda `then` quando o valor é truthy (`Boolean(v)`). Negação: `strategy` com casos `"true"`/`"false"`. Política em `when`: `invalid_policy`.
- **`value`:** a saída é o modelo resolvido. Aceita só `capture`, `codec`, `snapshot`. Serve para o `return` do Afora e para montar entradas sem função.
- **Caminho (`SpecPath`):** `$root(.segmento)*`. `root` é `input`, `parent` (lê `ctx.parent`) ou um passo já disponível. Segmento: `[A-Za-z_][A-Za-z0-9_]*` ou índice `0|[1-9][0-9]*`. `__proto__`, `constructor`, `prototype`: `invalid_path`. Leitura: segmento ausente dá `undefined`, nunca erro (como `followPath` do Afora).
- **Modelo (`Template`):** string que começa com `$` é caminho; outras strings, números, booleanos e `null` são literais; arrays e objetos são resolvidos item a item; `{ "$literal": x }` devolve `x` sem resolver. Em objetos, chaves que começam com `$` fora de `$literal` sozinha: `invalid_shape`. Sem operadores, sem chamadas: não é linguagem de expressões.
- **Disponível num ponto** (validação de `unknown_path`, só a raiz do caminho é conferida, porque não há tipos): `input`, `parent` e as chaves dos estágios anteriores do mesmo pipe. Dentro de ramos de `parallel`: as chaves de antes do grupo. Em casos de `strategy`, `then` de `when` e no `from` de um `pipe`: as do ponto do passo. Dentro de pipe inline: escopo novo (`input`, `parent`, os seus estágios).
- **Chave repetida (`duplicate_key`):** a mesma chave em dois estágios do mesmo pipe, ou entre um ramo de `parallel` e outro estágio. Chaves repetidas dentro de um mesmo objeto JSON somem no `JSON.parse`, antes de a Esteira ver; por isso `fromJSON` recebe objeto, não texto (documentado).
- **Políticas:** `retry: { times, delay?, when? }` (`when` por nome em `registry.retryWhen`), `timeout` (ms), `capture: false`, `codec` (nome em `registry.codecs`, vira `encode`/`decode`), `snapshot: false`. Números: `times` inteiro >= 0, `delay`/`timeout`/`concurrency` inteiros > 0 (`invalid_policy`).
- **Modo síncrono:** `"mode": "sync"` constrói com `pipe.sync`. Na carga: `timeout`, `retry.delay` e `concurrency` são `invalid_policy`; `pipe` registrado com `mode: "async"` ou inline `"async"` é `mode_mismatch`. Na execução: função registrada que devolve thenable lança `TypeError(`esteira: the function "x" of "path" returned a Promise in the sync pipe "name"`)` (o JSON não tem a checagem de tipo que barra isso em TypeScript).
- **Registro:** valores que não são do tipo esperado (`functions.x` não é função, `pipes.y` sem `run`/`describe`, codec sem `encode`/`decode`) geram `invalid_registry` apontando `/registry/functions/x` quando referenciados.

#### Construção e marcação

`fromJSON` chama `validateSpec`; se há `issues`, lança `InvalidSpec`. Depois constrói com a API pública, sem tipos (`as never` nos pontos de chamada, num só helper), e cada função gerada é registrada num `WeakMap<Function, Tag>` do módulo:

```ts
type Tag =
	| { kind: "use"; name: string; from?: Template }
	| { kind: "value"; value: Template }
	| { kind: "select"; pipe: string | InlinePipeSpec; from?: Template }
	| { kind: "selector"; path: SpecPath }
	| { kind: "predicate"; path: SpecPath }
	| { kind: "codec"; name: string }        // marcado em encode e decode
	| { kind: "retryWhen"; name: string };
```

Cada nó do spec recebe um fecho novo (mesmo que dois nós usem a mesma função registrada), para a marca ser por nó. A identidade das funções sobrevive à montagem (pedido 7.4), então `toJSON` de um pipe que monta um pipe vindo de JSON acha as marcas. Também é preenchido `CompiledNode.ref` com o nome registrado, quando a árvore compilada permite (é informativo; `toJSON` usa as marcas).

#### `toJSON`

Percorre `pipe.root.stages`:
- `step` com `fn` marcada `use`/`value` → `UseSpec`/`ValueSpec`; sem marca → `{ opaque: "step", path, reason: "function" }`.
- `step` com `target` → o spec do alvo com a política mesclada.
- `pipe` com `select` marcada → `PipeRefSpec` (`pipe` por nome ou inline). `select` sem marca → opaco `"from"`. Sem `select` (montado direto em TypeScript) → `{ pipe: { name, mode, stages } }` inline, recursivo.
- `strategy`/`when` com seletor/predicado marcado → `StrategySpec`/`WhenSpec`; senão opaco `"selector"`/`"predicate"`.
- `parallel` → `ParallelSpec` (com `concurrency` se houver).
- Política: `retry.times` e `delay` numérico saem; `delay` função → opaco `"retry.delay"`; `retry.when` sem marca → `"retry.when"`; `capture` função → `"capture"`; `encode`/`decode` sem marca → `"codec"`. Um campo inexprimível torna o **nó** opaco (o mestre: "marca o nó como opaco").
- Saída: `{ name, mode, stages }`, sempre com `mode`, chaves em ordem fixa (tipo, `from`, `cases`, `otherwise`, `then`, políticas). Para todo spec válido `s` com `mode` explícito: `toJSON(fromJSON(s, r))` é profundamente igual a `s`.

#### Intenção Afora (sem mudar o Afora)

Conferido em `afora/src/core/use-case/steps/types/steps.interface.ts`, `run.ts` e `references.ts`. Um compilador futuro (fora desta parte) traduziria `useCaseOf({ steps })` assim:

| Step do Afora | Spec da Esteira |
| --- | --- |
| `{ find: "users.findByEmail", args: ["$input.email"], as: "user" }` | `{ "user": { "use": "users.findByEmail", "from": ["$input.email"] } }` (a função registrada espalha a lista) |
| `{ ensure: "absent", value: "$user", error: EmailTaken, details }` | `{ "_check2": { "use": "afora.ensure", "from": { "kind": "absent", "value": "$user", "error": "EmailTaken", "details": … } } }` |
| `{ build: User, values, as }` | `{ "<as>": { "use": "afora.build.User", "from": <values> } }` |
| `{ change: "$user", key, value, ifPresent }` | `{ "<as>": { "use": "afora.change", "from": { "target": "$user", "key": "…", "value": …, "ifPresent": true } } }` |
| `{ invoke: "$user", method, args }` | `{ "<as>": { "use": "afora.invoke", "from": { "target": "$user", "method": "…", "args": [...] } } }` |
| `create`/`update`/`delete`/`restore` | `{ "<as>": { "use": "users.create", "from": <value> } }` |
| `{ call: "hashPassword", input, as }` | `{ "<as>": { "pipe": "HashPassword", "from": <input> } }` ou `use` |
| `{ run: "slug", fn, args, params }` | `{ "<as>": { "use": "slug", "from": [...] } }` |
| `{ return: { user: "$user" } }` | último estágio `{ "result": { "value": { "user": "$user" } } }` |
| `$input.x`, `$saved.tags.0` | iguais (gramática de caminho compatível, inclusive índice) |
| `$context.x` | `$parent.x` (o contexto vai em `run(input, { parent: context })`) |
| `$env.mail` | fica dentro do fecho registrado (dependências não entram no estado) |
| `{ literal: "$x" }` | `{ "$literal": "$x" }` |
| step sem `as` | chave gerada (`_check2`, `_step5`) |

Lacunas conhecidas, que ficam com o compilador do Afora: `as` repetido (a Esteira proíbe chave repetida; o compilador renomeia e reescreve as referências seguintes), e a validação de caminho profundo contra blueprints, que o Afora faz e a Esteira não (a Esteira confere só a raiz).

### 3.8 Expostas por `packages/otel/src/index.ts`

```ts
import type { Observer } from "esteira";
import { type Tracer } from "@opentelemetry/api";

/** The instrumentation scope of the default tracer. */
export const ESTEIRA_TRACER_NAME = "esteira-otel";

/**
 * An observer that turns a run into spans: one for the run, one per node, each a child of
 * its parent node's span, set explicitly. Spans carry esteira.* attributes and never a value:
 * no input, output, captured value or error message, even with capture on.
 */
export function otelObserver(tracer?: Tracer): Observer;
```

Comportamento:
- Estado: `Map<runId, { pipe: string; root: Span; open: Map<path, Span>; groups: Map<path, Span> }>`.
- `run:start` → span `pipe <pipe>` filho de `context.active()` (aninha num span HTTP quando há gerenciador de contexto), atributos `esteira.pipe`, `esteira.run_id`, `esteira.resumed`.
- `node:start` → se já há span aberto para `path` (nova tentativa), não abre outro. Senão abre `<kind> <path>` (`step user`, `parallel (profile+orders)`, `step profile/raw`) com pai explícito via `trace.setSpan(context.active(), parentSpan)`. Pai: tira o último `/seg` ou `:seg` do caminho (raiz → span do run); se nesse nível há um grupo `parallel` aberto cujo último segmento `(a+b)` contém a chave do nó, o pai é o grupo. Atributos: `esteira.pipe`, `esteira.path`, `esteira.kind`.
- `node:retry` → evento de span `retry` com `esteira.attempt`, `esteira.delay`, `esteira.error.name`.
- `node:choice` → `esteira.choice` no span do nó.
- `node:end` → `esteira.outcome` (= status), `esteira.attempt`; `error` e `timeout` → `SpanStatusCode.ERROR` com `message` = nome do erro e `esteira.error.name`; sucesso deixa o status sem definir (como o Afora). `restored` sem `start` → span de duração zero com `esteira.outcome = "restored"`. `skipped` sem `start` → nenhum span (casos não escolhidos poluiriam o trace).
- `run:end` → fecha spans ainda abertos com `esteira.outcome = "aborted"`, fecha o raiz com o status do run, apaga a entrada.
- Nome do erro: `error instanceof Error ? error.name : typeof error`. Nunca `message`, `stack`, `input`, `output`.
- Observador nunca lança (o `Sink` da Parte 3 já protege; o observador também envolve em `try`).
- Limite documentado: o observador não torna o span ativo durante a função do passo (não há gancho "em volta" no contrato), então spans criados dentro de um passo não aninham automaticamente. Ver R9.

`package.json`:
```json
{
	"name": "esteira-otel",
	"version": "0.0.0",
	"private": true,
	"description": "OpenTelemetry spans for esteira pipes: one span per node, nested as the pipe is, with no value in any span.",
	"type": "module",
	"exports": { ".": "./src/index.ts" },
	"scripts": { "test": "bun test", "typecheck": "bun check" },
	"peerDependencies": { "@opentelemetry/api": "^1.9.0", "esteira": "*" },
	"devDependencies": {
		"@opentelemetry/api": "^1.9.0",
		"@opentelemetry/sdk-trace-base": "^2.2.0",
		"@opentelemetry/context-async-hooks": "^3.1.1",
		"@types/bun": "^1.4.4"
	}
}
```
Ligação do workspace: raiz com `"workspaces": ["packages/*"]` e `"overrides": { "esteira": "link:." }` (o padrão do Afora, `"@afora/core": "link:."`); `packages/otel/tsconfig.json` com `paths` para `../../src/index.ts` (Bun respeita `paths` em tempo de execução); raiz `tsconfig.json` exclui `packages`; script `"test:otel": "bun test --cwd packages/otel"`. Pedidos 7.9 e 7.10. Sem build próprio: o pacote é privado e consumido por caminho.

---

## 4. Ordem de implementação

Pré-requisito: Partes 1 e 2 concluídas (`compile`, `describe`, executores, `markFailure`), e os pedidos 7.1–7.5 reconciliados. `packages/otel` exige também a Parte 3 (`createSink` despacha observadores).

**Bloco A — trabalho bem definido**

1. **`version.ts`: `fnv1a64` e `canonical`.** Verificar: `bun test src/version.test.ts` com os vetores (`""` → `cbf29ce484222325`, `"a"` → `af63dc4c8601ec8c`, `"foobar"` → `85944171f73967e8`) e `canonical({b:1,a:[2,{d:1,c:2}]})` → `{"a":[2,{"c":2,"d":1}],"b":1}`.
2. **`versionOf` e `structureOf`.** Verificar: testes 5.1 passam; `bun check`.

**Bloco B — semântica delicada: retrato e retomada**

3. **`snapshot.ts`: `excludedPaths`, `buildSnapshot` com cache e filtro de `trail`.** Verificar: testes 5.2 de forma, codec e exclusão, chamando `buildSnapshot` com `Checkpoint` montado à mão (sem executor).
4. **`createCheckpoint`: fila assíncrona, modo síncrono, `last()`, erros marcados; instalação no runtime.** Verificar: testes 5.2 que rodam `pipe(...).run(input, { onSnapshot })`; `failureOf(error)` com `phase: "snapshot"`.
5. **`resume.ts`: `SnapshotMismatch` e `validateSnapshot`.** Verificar: testes 5.3 "validação".
6. **`restorePlan` e `resume`; instalação.** Verificar: testes 5.3 de sequência, aninhado, paralelo, strategy, `when`, `snapshot: false`, `at: null`, modo síncrono.
7. **"Pelo menos uma vez" e idempotência.** Verificar: testes 5.3 "at-least-once"; texto 7.12 entregue ao coordenador.
8. **Verificação do bloco:** `bun test`, `bun check`, `bun run lint`.

**Bloco C — semântica delicada: JSON**

9. **Tipos do spec em `src/types.ts` (pedido 7.1) e `parsePath`/`compileTemplate`.** Verificar: testes 5.4 "caminhos e modelos"; testes de tipo do spec com `bun check`.
10. **`validateSpec` e `InvalidSpec`.** Verificar: testes 5.4 "validação", um por código, conferindo `pointer` e `path`.
11. **Construção (`fromJSON`), marcas, modo síncrono; instalação.** Verificar: testes 5.4 "execução".
12. **`toJSON` e opacos.** Verificar: testes 5.4 "ida e volta" e "opacos".
13. **Spec no formato Afora.** Verificar: teste 5.4 "afora-shaped".
14. **Verificação do bloco:** `bun test`, `bun check`, `bun run lint`.

**Bloco D — trabalho bem definido: `packages/otel`**

15. **Esqueleto do pacote e ligação do workspace (pedidos 7.9, 7.10).** Verificar: `bun install` na raiz sem erro; `bun test --cwd packages/otel` acha um teste vazio; `import { pipe } from "esteira"` resolve no teste.
16. **`otelObserver`.** Verificar: testes 5.5; `bun check` dentro de `packages/otel`; `bun run lint` na raiz.

Ao fim: entregar ao coordenador a lista de exports (`SnapshotMismatch`, `InvalidSpec`, os tipos de 3.3), as entradas do CHANGELOG (0.2: snapshots, resume, SnapshotMismatch; 0.3: JSON definition; depois: esteira-otel) e o texto 7.12.

---

## 5. Testes

Ferramenta: `bun:test`. Passos controlados por contadores e por promessas manuais. Nomes dos testes em inglês, como abaixo.

### 5.1 `src/version.test.ts`

- `fnv1a64 matches the reference vectors`
- `canonical sorts keys and keeps array order`
- `versionOf is stable across calls and across equal declarations` (dois pipes declarados igual, em objetos diferentes, dão a mesma versão)
- `versionOf changes when a step is added, removed, renamed or moved`
- `versionOf changes when a strategy gains a case or a nested pipe gains a step`
- `versionOf changes when a step gains encode/decode or snapshot: false`
- `versionOf does not change with retry, timeout, concurrency or capture`
- `versionOf does not see a changed function body` (documenta o limite)
- `versionOf of a sync pipe differs from the same async pipe` (`mode` entra)
- `versionOf has the "1:" prefix and 16 hex digits`
- `versionOf imports nothing from node:` (lê o texto de `src/version.ts`, `src/snapshot.ts`, `src/resume.ts`, `src/json.ts` com `Bun.file` e confere que não há `from "node:`)

### 5.2 `src/snapshot.test.ts`

- `no onSnapshot, no checkpoint` (`createCheckpoint(p, {})` é `undefined`)
- `onSnapshot is called after each completed step with pipe, version, runId, input, at and state` (três passos; `at` = `"b"`, `"c"`, `null`)
- `state keeps outputs of nested pipes by path, at every level` (`profile/raw`, `profile/profile`, `profile`)
- `state keeps strategy case outputs under step:case paths` (`payment:card`, `payment:card/auth`)
- `the parallel group is never in state; at points to the first branch while the group runs`
- `onSnapshot is awaited before the next step` (onSnapshot com promessa manual; o próximo passo não começa até resolver)
- `onSnapshot calls never overlap, even from parallel branches` (contador de chamadas simultâneas = 1)
- `encode converts Date and Map so the snapshot survives JSON.stringify/parse`
- `encode runs once per output across snapshots` (contador em `encode`)
- `snapshot: false leaves the step and its descendants out of state, and onSnapshot still runs after it`
- `a step that returns undefined is absent from state but present in trail as ok`
- `trail drops skipped cases and outputs discarded by a parent retry`
- `snapshots hold plain values even with capture off` (valor secreto no `state`; nenhum evento tem valor)
- `encode can mask a field` (`encode: ({ card, ...rest }) => rest`)
- `when onSnapshot throws, the run stops before the next step and rejects with the same error` (`toBe(error)`; passo seguinte não roda)
- `failureOf gives phase "snapshot" and the path of the step just completed when onSnapshot throws`
- `when encode throws, the run rejects with that error, phase "snapshot", path of the encoded step`
- `failureOf(error).snapshot is the last snapshot when a step fails`
- `failureOf(error).snapshot is absent when onSnapshot was not given` (decisão R2)
- `sync: onSnapshot is called synchronously and run returns a value`
- `sync: onSnapshot that returns a Promise throws a TypeError marked phase "snapshot"`
- `sync: onSnapshot that throws stops the run`
- `snapshot and state are frozen`

### 5.3 `src/resume.test.ts`

Validação:
- `resume rejects a non-object with SnapshotMismatch reason "shape"`
- `resume rejects a snapshot whose state is not a plain object (reason "shape")`
- `resume rejects a snapshot of another pipe (reason "pipe")`
- `resume rejects a snapshot of a changed pipe (reason "version")` (retrato de v1, pipe com passo a mais)
- `resume rejects an unknown path in state (reason "path")` (retrato editado com a versão certa)
- `resume rejects an at that is not a root stage (reason "path")`
- `async resume rejects instead of throwing`; `sync resume throws`

Sequência e retomada:
- `fail at a step, resume from failureOf(error).snapshot, completed steps do not run again` (contadores por passo; `run:start` com `resumed: true`; `node:end` `restored` para os concluídos)
- `resume after JSON.stringify/parse with codecs restores Date and Map`
- `resume from the final snapshot (at: null) returns the output without running steps`
- `resume keeps the runId of the snapshot, unless options.runId is given`
- `decode that throws rejects with that error, phase "snapshot"`
- `a step that returned undefined is not run again after a JSON round trip` (`sendEmail` com contador)
- `a skipped when is restored, not re-evaluated`

Casos delicados:
- `parallel: completed branches are restored, the others run again` (ramo `a` ok, `b` falha; na retomada só `b` roda)
- `parallel: concurrency is respected for the branches that run again`
- `nested pipe interrupted in the middle resumes inside it` (`profile/raw` não roda; `profile/normalize` roda; `select` recalculado)
- `strategy in progress keeps the chosen case even if the selector would now choose another` (seletor lê variável externa que muda entre run e resume; `payment:card/auth` concluído; retomada segue em `card`; `pix` nunca roda; `node:choice` emitido com `card`)
- `strategy with nothing done in the chosen case calls the selector again`
- `when in progress keeps running its target`
- `snapshot: false step runs again on resume, and later restored steps keep their values`
- `retried nested pipe: resume continues the interrupted attempt`
- `failure after resume: failureOf(error).snapshot carries restored values in their original encoded form` (`decode`/`encode` com contador: `encode` não roda para restaurados)
- `sync pipe resumes synchronously`
- `resume with replace and clock passes them to the executor`

"Pelo menos uma vez" e idempotência:
- `at-least-once: a step whose effect happened but whose snapshot was not saved runs again` (`onSnapshot` guarda numa lista e lança no retrato do passo 2, simulando queda; retomar do retrato 1; passo 2 roda duas vezes no total)
- `idempotency: ctx.runId and ctx.path are the same on resume` (passo com efeito usa `${ctx.runId}:${ctx.path}` como chave num `Set`; o efeito acontece uma vez nas duas execuções)

Tipos (checados por `bun check`):
- `checkout.resume(snapshot)` aceita `Snapshot<typeof checkout>` e devolve `Promise<Receipt>`; em `pipe.sync`, devolve `Output`.
- `// @ts-expect-error` `checkout.resume(snapshotOfOtherPipe)` (retrato de pipe com outra entrada).
- `onSnapshot` recebe `Snapshot<typeof checkout>`; `snapshot.state` com valores na forma codificada quando o passo tem `encode` (`Date` → `string`).
- `new SnapshotMismatch(...)` é `Error` e `reason` é a união `SnapshotMismatchReason`.

### 5.4 `src/json.test.ts`

Caminhos e modelos:
- `parsePath accepts $input, $a.b.0, $parent.tenant and rejects $, $a..b, $a.__proto__, a.b`
- `templates resolve paths, keep literals, map arrays and objects, and honour $literal`
- `a missing segment resolves to undefined`

Validação (um teste por código, conferindo `pointer` e `path`):
- `unknown function: /stages/0/user/use`
- `unknown pipe: /stages/1/parallel/profile/pipe`
- `unknown codec`, `unknown retry.when`
- `unknown path: "$profile.x" before profile runs, pointer /stages/0/user/from`
- `unknown path: a parallel branch cannot read its sibling`
- `duplicate key across stages and between a branch and a stage`
- `stage with two keys is invalid_shape`; `node with two kinds is invalid_shape`
- `invalid name and reserved names (input, parent, parallel)`
- `policy on strategy or when is invalid_policy`; `retry/timeout on value is invalid_policy`
- `sync spec with timeout, retry.delay or concurrency is invalid_policy`
- `sync spec mounting an async pipe is mode_mismatch`
- `opaque node in a spec is opaque_node`
- `registry entry of the wrong type is invalid_registry`
- `all issues are reported at once, in spec order; message names the first and counts the rest`

Execução:
- `a loaded pipe runs: use with and without from, value, nested registered pipe with from`
- `strategy on a path picks the case; numbers and booleans become strings; otherwise catches the rest`
- `strategy selector resolving to an object throws a TypeError`
- `when on a path runs then when truthy, and is skipped otherwise`
- `parallel with concurrency limits branches` (promessas manuais, máximo simultâneo = 2)
- `retry, timeout, codec and snapshot: false from the spec behave as step options` (com `clock` manual de `esteira/testing`)
- `$parent reads ctx.parent` (`run(input, { parent: { tenant: "t" } })`)
- `sync spec builds a sync pipe and run returns a value`
- `sync: a registered function returning a Promise throws a TypeError`
- `snapshot and resume work for a loaded pipe` (falha, retomada, contadores)
- `describe() of a loaded pipe equals describe() of the same pipe written in TypeScript`

Ida e volta e opacos:
- `toJSON(fromJSON(spec)) deep-equals spec` (o spec completo de 3.7)
- `fromJSON(toJSON(p)) has the same version as p`
- `a TypeScript function becomes { opaque: "step", reason: "function" }`
- `a TypeScript selector, predicate or .from() becomes opaque with its reason`
- `retry.delay as a function, capture as a function and an unregistered codec make the node opaque`
- `a nested TypeScript pipe mounted directly becomes an inline pipe spec`
- `a JSON pipe mounted in a TypeScript pipe keeps its spec inside toJSON`
- `toJSON never throws`

Afora:
- `afora-shaped spec: register (find, ensure, hash call, create, return) runs and returns the user` (registro com fakes: `users.findByEmail`, `afora.ensure`, `HashPassword` como pipe, `users.create`; caminhos `$input.email`, `$parent.tenant`, `$saved.tags.0`, `{ "$literal": ... }`)
- `afora-shaped spec: ensure fails with the registered error class, unwrapped` (`instanceof` vale)

Tipos:
- Spec literal `satisfies PipeSpec`; `// @ts-expect-error` nó com `use` e `pipe` juntos; `// @ts-expect-error` `retry` em `value`.
- `pipe.fromJSON({ name: "x", mode: "sync", stages: [] }, {})` tem `mode: "sync"` e `run` devolve `unknown` (não `Promise`); sem `mode`, devolve `Promise<unknown>`.
- `Registry` aceita `(value: { id: string }, ctx) => ...`; `// @ts-expect-error` `functions: { x: 1 }`.
- `Codec<Date, string>` aceito em `registry.codecs`.

### 5.5 `packages/otel/src/index.test.ts`

Montagem: `BasicTracerProvider` com `SimpleSpanProcessor(new InMemorySpanExporter())`, `otelObserver(provider.getTracer("test"))` em `observers`; helper `tree(spans)` como o do Afora (`"nome < pai"`).

- `one span per node, nested as the pipe is` (checkout com aninhado, paralelo e strategy; árvore esperada: `pipe checkout`, `step user < pipe checkout`, `parallel (profile+orders) < pipe checkout`, `pipe profile < parallel (profile+orders)`, `step profile/raw < pipe profile`, `strategy payment < pipe checkout`, `pipe payment:card < strategy payment`...)
- `a single trace id per run`
- `attributes: esteira.pipe, esteira.path, esteira.kind, esteira.attempt, esteira.outcome, esteira.choice` (`toEqual` exato num span)
- `a failure sets status ERROR with the error name and esteira.error.name`
- `a timeout sets outcome timeout and status ERROR "StepTimeout"`
- `retries keep one span per node, with retry events and the final attempt`
- `aborted siblings end with outcome aborted`
- `skipped cases make no span; restored nodes make zero-length spans on resume`
- `no value appears in any span, even with capture on` (entrada, saída e mensagem de erro com segredos; `JSON.stringify` de nome, atributos, status, eventos e links não contém nenhum)
- `the run span is a child of the active span with a context manager` (`AsyncLocalStorageContextManager`, `tracer.startActiveSpan("POST /checkout", ...)`)
- `the default tracer is trace.getTracer("esteira-otel")`
- `concurrent runs do not mix spans` (dois `run` ao mesmo tempo, traces separados)

---

## 6. Riscos e decisões em aberto

**R1. Identidade de `at` e conteúdo de `Checkpoint.outputs` dependem do executor.** O retrato só é correto se a Parte 2 seguir as regras de 3.4 (outputs com `undefined`, sem casos não escolhidos, sem descendentes descartados por retry, com o estado inicial de `runFrom`). Recomendação: fixar no contrato (7.2) e cobrir com os testes 5.2/5.3, que falham se a regra não for seguida.

**R2. `failureOf(error).snapshot` sem `onSnapshot`.** Construir retratos sem `onSnapshot` quebraria a regra do mestre de não criar objetos por nó sem retrato. Recomendação: só há retrato quando `onSnapshot` foi dado; quem quer só o retrato da falha passa `onSnapshot: () => {}`. Documentar no TSDoc de `onSnapshot` e no README.

**R3. `undefined` e `JSON.stringify`.** Resolvido pela regra do `trail` (3.4). Risco restante: `encode` que devolve `undefined` para "apagar" o valor faz o passo voltar como `undefined` na retomada, sem `decode`. Recomendação: documentar; quem quer o passo de novo usa `snapshot: false`.

**R4. `input` sem codec.** `Date` na entrada vira string após JSON e `s.input` muda de tipo na retomada. Recomendação: 0.2 sem codec de entrada; documentar que a entrada precisa ser JSON se o retrato for guardado como JSON, ou montar o pipe dentro de outro que faça a conversão num primeiro passo com codec. Reavaliar se aparecer caso real (seria `RunOptions.inputCodec`, mudança de contrato).

**R5. Mesmo `runId` na retomada e o monitor.** O `monitor()` da Parte 3 pode sobrescrever ou fundir a execução antiga. Recomendação: manter o mesmo `runId` (idempotência); a Parte 3 trata `run:start` com `resumed: true` e `runId` repetido como continuação. Registrado em 7.11.

**R6. Strategy preservada vs. recalculada.** Decidido preservar quando há nó concluído no caso (3.6). Risco: seletor corrigido entre execução e retomada não é aplicado. Aceitável: a correção do seletor muda a estrutura só se mudar os casos; o efeito do caso já aconteceu.

**R7. Cache de versão e `replace`.** A versão ignora `replace`. Um teste que retoma com `replace` usa a versão da árvore declarada. Recomendação: manter; documentar.

**R8. Casos de strategy em JSON como string aberta.** Sem tipos, não dá para exigir cobertura dos casos. Recomendação: `otherwise` opcional em JSON, erro de "nenhum caso" na execução.

**R9. Spans ativos durante o passo (otel).** Sem um gancho "em volta do nó" no executor, spans de bibliotecas instrumentadas dentro de um passo não aninham no span do nó. Recomendação: aceitar no primeiro corte (o mestre pede um observador); se for preciso, propor depois um `Internal.around?(node, run)` ou um `Observer` com `wrap`, como `withSpan` do Afora.

**R10. `fromJSON` com texto.** Chaves repetidas num mesmo objeto JSON somem no `JSON.parse`. Recomendação: aceitar só objeto; documentar. Um leitor de JSON que detecta duplicatas fica fora.

**R11. Gramática de nomes em JSON mais estreita que em TypeScript.** `toJSON` de um pipe TypeScript com passo `a.b` gera spec que `fromJSON` rejeita. Recomendação: aceitar; `toJSON` documenta que a ida e volta vale para nomes da gramática JSON.

**R12. `sideEffects` no `package.json`.** Se a Parte 1 copiar `"sideEffects": false` do Afora, um bundler pode remover `snapshot.ts`, `resume.ts` e `json.ts` (que só se instalam no runtime). Pedido 7.8.

**R13. Custo do retrato por passo.** Uma cópia rasa do mapa de saídas por checkpoint é O(n) por passo, O(n²) por execução. Para pipes de até ~100 nós é irrelevante. Recomendação: manter; otimizar só com medida.

---

## 7. Mudanças pedidas na seção de contratos

**7.1 Tipos de spec, registro e retrato em `src/types.ts`.** Acrescentar, exatamente como em 3.3: `SpecPath`, `Template`, `SpecRetry`, `SpecPolicy`, `UseSpec`, `PipeRefSpec`, `StrategySpec`, `WhenSpec`, `ValueSpec`, `OpaqueSpec`, `OpaqueReason`, `NodeSpec`, `ParallelSpec`, `StageSpec`, `InlinePipeSpec`, `PipeSpec`, `Codec`, `RegisteredFunction`, `Registry`, `SpecIssue`, `UntypedPipe`, `SnapshotData`. E fixar que todo `Snapshot<P>` é atribuível a `SnapshotData`, com `state` indexado por caminho (todos os níveis), e `at` = nome de estágio do nível raiz ou `null`. Motivo: `toJSON(): PipeSpec` já está no contrato, mas sem forma; `json.ts` e `resume.ts` precisam desses tipos. Alternativa aceitável: a Parte 4 faz essa inclusão como única edição em `types.ts`.

**7.2 Ganchos do executor (`src/run.ts`, Parte 2).** Forma proposta:
```ts
interface Internal {
	// ... campos atuais ...
	checkpoint?: ((point: Checkpoint) => void | Promise<void>) & { last?(): unknown };
	choices?: ReadonlyMap<string, string>;   // strategy path -> case name (sem chamar o seletor, mas emitindo node:choice); when path -> "then" (sem chamar o predicado)
}
interface Checkpoint {
	// ... campos atuais ...
	completed: string;                       // caminho do nó que acabou de concluir
}
```
E as regras: (a) `checkpoint` é chamado depois de cada nó concluído, em qualquer nível (inclusive nós compostos e passos com `snapshot: false`), e aguardado antes de o mesmo ramo começar outro nó; (b) `outputs` contém exatamente os nós concluídos cuja saída entrou num estado, inclusive `undefined` (passo que devolve `undefined`, `when` pulado) e casos de strategy concluídos; sem o nó de grupo `parallel`, sem casos não escolhidos, e sem descendentes de um nó que recomeçou por retry; em `runFrom`, inclui as chaves de `startAt.state` como caminhos do nível raiz; (c) `at` segue a regra de 3.4; (d) `restored` é lido por presença (`has`), não por valor; (e) ao marcar a falha de um passo, o executor põe `snapshot: internal.checkpoint?.last?.()`; (f) um erro vindo de `checkpoint` encerra a execução como erro de passo, sem embrulho e sem retry. Motivo: sem `choices` a strategy em andamento não pode ser preservada; sem `completed` o `path` de `phase: "snapshot"` não é confiável em paralelo; sem `last()` não há como `failureOf` trazer o retrato.

**7.3 `markFailure` (`src/errors.ts`, Parte 2).** A primeira marca de um erro vence (o executor não sobrescreve uma marca `phase: "snapshot"` feita pela Parte 4), e o campo `phase` aceita `"snapshot"`, usado para `onSnapshot`, `encode` e `decode`. Motivo: o erro de `onSnapshot` atravessa o executor depois de marcado.

**7.4 Árvore compilada (`src/compile.ts`, Parte 1).** `byPath` cobre todos os níveis, inclusive casos de strategy (com `otherwise`) e seus descendentes, e o alvo de `when`; `compile` preserva a identidade de `fn`, `selector`, `predicate`, `select`, `encode`, `decode` e `retry.when` ao montar um pipe em outro. Motivo: `resume` resolve codecs e valida caminhos por `byPath`; `toJSON` acha as marcas de JSON pela identidade das funções.

**7.5 `src/pipe.ts` (Parte 1).** (a) Expor `compiledOf(p: Pipe<any, any, any, any, Mode>): CompiledPipe` como função interna; (b) a implementação de `pipe(name)(...stages)` aceita qualquer número de estágios em tempo de execução (o limite de 12 é só dos overloads); (c) `pipe.fromJSON` com os três overloads de 3.3; (d) `run` chama `runtime.createCheckpoint?.(compiled, options)` sempre (devolve `undefined` sem `onSnapshot`) e lança erro claro se `onSnapshot` veio e nada está instalado.

**7.6 Tipos de `runtime` (`src/runtime.ts`, Parte 1).** Forma exata:
```ts
createCheckpoint?: (pipe: CompiledPipe, options: RunOptions<any> | undefined) => Internal["checkpoint"] | undefined;
resume?: (pipe: CompiledPipe, snapshot: unknown, options: RunOptions<any> | undefined) => unknown;
toJSON?: (pipe: CompiledPipe) => PipeSpec;
fromJSON?: (spec: unknown, registry: Registry) => UntypedPipe;
```
Motivo: o contrato deixa `pipe` sem tipo; aqui fica explícito que é o `CompiledPipe`.

**7.7 Nome reservado `parallel`.** Só em spec JSON (sem mudança no TypeScript). Registrado para o coordenador saber que `toJSON` de um pipe TypeScript com passo `parallel` não faz ida e volta. Nenhuma mudança de contrato se o coordenador aceitar esse limite.

**7.8 `package.json` (coordenador).** Não usar `"sideEffects": false`; usar `"sideEffects": ["./src/snapshot.ts", "./src/resume.ts", "./src/json.ts", "./src/events.ts", "./src/run.ts", "./src/run-sync.ts", "./dist/snapshot.js", "./dist/resume.js", "./dist/json.js", "./dist/events.js", "./dist/run.js", "./dist/run-sync.js"]` (ou omitir o campo). Motivo: os módulos se instalam no runtime ao serem importados (R12).

**7.9 Workspace (coordenador).** Na raiz: `"workspaces": ["packages/*"]`, `"overrides": { "esteira": "link:." }`, script `"test:otel": "bun test --cwd packages/otel"`. Devolver `@opentelemetry/api`, `@opentelemetry/sdk-trace-base` e `@opentelemetry/context-async-hooks` só como dependências de desenvolvimento de `packages/otel` (a biblioteca segue sem dependências de runtime).

**7.10 `tsconfig.json` (Parte 1).** Excluir `packages` (como `afora/tsconfig.json`), para `bun check` da raiz não exigir os tipos do OpenTelemetry.

**7.11 Monitor (Parte 3), para reconciliar.** `run:start` com `resumed: true` e um `runId` já conhecido é continuação da mesma execução, não conflito.

**7.12 Texto para o README (coordenador/Parte 3).** Seção "Snapshots and resume", em inglês:

> A snapshot is plain data: `{ pipe, version, runId, input, at, state, trail }`. `state` holds the output of every completed node by path, at every level. **Snapshots hold values in the clear, even when `capture` is off**: `capture` governs events only. Use `step(fn, { encode, decode })` to turn an output into plain data and back (and to mask fields), or `snapshot: false` to leave a step out; such a step runs again on resume.
>
> `onSnapshot` is awaited after each completed step, before the next one. The guarantee is **at least once**: if the process stops after a step's effect and before its snapshot is stored, the step runs again on resume. Steps with effects must be idempotent; `ctx.runId` and `ctx.path` are the same on resume, so `${ctx.runId}:${ctx.path}` is a ready idempotency key. If `onSnapshot` throws, the run stops with that error (`failureOf(error).phase === "snapshot"`). When a step fails, `failureOf(error).snapshot` is the last snapshot (only when `onSnapshot` was given).
>
> `pipe.resume(snapshot)` skips completed nodes, keeps the case a strategy had chosen, keeps completed parallel branches, and runs the rest. `version` is a hash of the structure of `describe()` plus codecs and `snapshot: false`; if it differs, `resume` throws `SnapshotMismatch`. Changing the body of a function is not detected.

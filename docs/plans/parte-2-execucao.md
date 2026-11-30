# Parte 2 — Execução

Plano detalhado da Parte 2 da Esteira. Vale o plano mestre (`docs/plans/plano-mestre.md`) em caso de conflito; os pedidos de mudança nos contratos estão na seção 7. Quem executa este plano não viu a conversa que o gerou: tudo o que é preciso está aqui ou no plano mestre.

Pré-requisito: a Parte 1 concluída (esqueleto, `src/types.ts`, `src/pipe.ts`, `src/nodes.ts`, `src/compile.ts`, `src/runtime.ts`). Os testes desta parte declaram pipes com a API pública da Parte 1 e não dependem das Partes 3 e 4.

---

## 1. O que a parte entrega, e em qual versão

| Item | Versão |
| --- | --- |
| `execute` (executor assíncrono) sobre `CompiledPipe`: sequência, pipe aninhado com `select` e `ctx.parent`, `step` com alvo função e com alvo pipe, `strategy` (com `otherwise`), `when` | 0.1 |
| `executeSync` (executor síncrono): mesmo algoritmo, laço sem `Promise`, retry imediato, ramos em ordem, `signal` conferido entre nós, `SyncViolation` quando algo devolve `Promise` | 0.1 |
| Caminho rápido sem objetos por nó além da entrada no estado | 0.1 |
| `parallel`: `AbortController` filho, cancelamento dos irmãos, descarte de resultados tardios, limite de concorrência, ordem das chaves | 0.1 |
| Retry (`times`, `delay` número ou função, `when`) e timeout (`StepTimeout`) sobre `Clock` injetável | 0.1 |
| `src/clock.ts`: `systemClock` e `manualClock` (o relógio manual que `esteira/testing` reexporta) | 0.1 |
| Cancelamento externo por `options.signal` | 0.1 |
| `src/errors.ts`: `StepTimeout`, `UnmatchedCase`, `SyncViolation`, `failureOf`, `markFailure`, `FailureInfo` | 0.1 |
| Ganchos `Internal.sink`, `Internal.startAt` (`runFrom`), `Internal.gate` (walker) e `options.replace` | 0.1 |
| `ctx.trail` e `TrailEntry` | 0.1 |
| Ganchos `Internal.restored`, `Internal.resumed`, `Internal.checkpoint`; `failureOf(error).snapshot` e `phase: "snapshot"` | 0.2 (o código entra junto, os testes com ganchos simulados; a ligação real vem com a Parte 4) |
| Nós vindos de JSON (`ref`): nada específico; o executor só vê funções já resolvidas pela Parte 4 | 0.3 (sem trabalho) |
| `packages/otel` | depois (sem trabalho; consome os eventos) |

Todos os itens são implementados nesta mesma execução; a coluna diz em qual entrada do CHANGELOG cada um aparece.

---

## 2. Arquivos

Todos dentro de `/Users/hoy/dev/esteira/src/`.

| Arquivo | Responsabilidade |
| --- | --- |
| `errors.ts` | Classes de erro (`StepTimeout`, `UnmatchedCase`, `SyncViolation`), o `WeakMap` de falhas, `markFailure`, `failureOf`, tipos `FailureInfo` e `FailurePhase`. Sem dependências internas além de tipos. |
| `clock.ts` | `systemClock` (padrão, `Date.now` + `setTimeout` cancelável) e `manualClock()` (relógio manual para testes, reexportado pela Parte 3). |
| `frame.ts` | **Arquivo novo desta parte.** Estado de uma execução (`Frame`), escopo de cancelamento (`Scope`), criação do `ctx`, registro do `trail`, emissão de eventos pelo `Sink`, resolução de `replace`, conversão de erro em status, marcação de falha, `isThenable`, geração de `runId`, análise da árvore em cache (`analyze`). Compartilhado pelos dois executores. |
| `policy.ts` | `policyOf` (normaliza `StepOptions` em `Policy`, em cache por nó), `runWithPolicy` (retry + timeout assíncronos), `runWithPolicySync` (retry imediato), `withTimeout`. |
| `parallel.ts` | `runParallel` (assíncrono, com `AbortController` filho e fila limitada) e `runParallelSync` (ramos em ordem). Recebem a função que roda um ramo por parâmetro, para não importar `run.ts` (evita ciclo). |
| `run.ts` | `execute`: o executor assíncrono. Laço de sequência com caminho rápido, despacho por `kind`, pipe aninhado, strategy, when, step, checkpoint, ganchos. Instala `runtime.execute` ao ser importado. |
| `run-sync.ts` | `executeSync`: o executor síncrono, mesmo desenho sem `Promise`. Instala `runtime.executeSync` ao ser importado. |
| `errors.test.ts`, `clock.test.ts`, `frame.test.ts`, `policy.test.ts`, `parallel.test.ts`, `run.test.ts`, `run-sync.test.ts` | Testes de cada módulo (seção 5). |

`frame.ts` é declarado aqui como arquivo novo dentro do escopo da Parte 2 (regra do plano mestre: "uma parte que precise de arquivo novo o cria dentro do seu escopo e o declara no plano").

Grafo de imports (sem ciclos):

```
errors.ts  ← (só tipos de types.ts)
clock.ts   ← types.ts
frame.ts   ← types.ts, compile.ts (tipos + compileNode), errors.ts, clock.ts
policy.ts  ← frame.ts, errors.ts
parallel.ts← frame.ts
run.ts     ← frame.ts, policy.ts, parallel.ts, errors.ts, runtime.ts
run-sync.ts← frame.ts, policy.ts, parallel.ts, errors.ts, runtime.ts
```

---

## 3. Assinaturas

### 3.1 Consumidas de outras partes

| Origem | Assinatura | Uso |
| --- | --- | --- |
| `src/types.ts` (Parte 1) | `Mode`, `NodeKind`, `NodeStatus`, `Context<Parent>`, `TrailEntry`, `StepOptions<Out, Encoded>`, `RunOptions<P>`, `Redact`, `Clock`, `Observer`, `PipeEvent`, `Pipe<...>` | tipos de tudo |
| `src/compile.ts` (Parte 1) | `CompiledPipe`, `CompiledNode`, `Description` (exatamente como na seção de contratos) | entrada dos executores |
| `src/compile.ts` (Parte 1) | `compileNode(value: unknown, at: { name: string; path: string; mode: Mode }): CompiledNode` | compilar os nós de `options.replace` mantendo caminho e nome do original. **Não está nos contratos: pedido 7.3.** |
| `src/compile.ts` ou `src/pipe.ts` (Parte 1) | `compiledOf(pipe: Pipe<any, any, any, any, any>): CompiledPipe` | só nos testes, para chamar `execute` direto com `Internal`. **Não está nos contratos: pedido 7.3.** |
| `src/runtime.ts` (Parte 1) | `runtime` (objeto mutável da seção de contratos) | instalação de `execute` e `executeSync` |
| `src/pipe.ts`, `src/nodes.ts` (Parte 1) | `pipe`, `pipe.sync`, `step`, `strategy`, `when`, `parallel` | só nos testes |
| `src/events.ts` (Parte 3) | `Sink` é tipo de contrato; a implementação `createSink` é chamada por `pipe.ts`, não por esta parte | nenhuma chamada direta |
| `src/snapshot.ts` (Parte 4) | a função `checkpoint` chega pronta em `Internal.checkpoint` | nenhuma chamada direta |

Expectativa sobre `pipe.ts` (Parte 1), que monta o `Internal` (registrada aqui para o coordenador conferir):

```ts
// run(input, options = {})
runtime.execute(compiled, input, options, {
	sink: runtime.createSink?.(options.observers, options.capture),
	checkpoint: options.onSnapshot ? runtime.createCheckpoint?.(compiled, options) : undefined,
});
// runFrom(path, state, options = {}): igual, com startAt: { path, state }
```

### 3.2 Expostas — `src/errors.ts` (públicas, exceto `markFailure`)

```ts
export type FailurePhase =
	| "step"      // função do passo lançou, ou StepTimeout, ou SyncViolation de um passo
	| "select"    // o select de .from() lançou
	| "choice"    // selector de strategy ou predicate de when lançou, ou UnmatchedCase
	| "snapshot"  // Internal.checkpoint (onSnapshot) lançou
	| "abort";    // options.signal abortado, percebido entre nós

export interface FailureInfo {
	readonly pipe: string;      // nome do pipe raiz da execução (CompiledPipe.name)
	readonly path: string;      // caminho completo do nó onde a falha nasceu
	readonly attempt: number;   // tentativa daquele nó (1 quando não há retry)
	readonly phase: FailurePhase;
	readonly snapshot?: unknown; // 0.2: último valor devolvido por Internal.checkpoint
}

export class StepTimeout extends Error {
	override readonly name = "StepTimeout";
	readonly path: string;
	readonly timeout: number;
	constructor(path: string, timeout: number);
	// message: `Step "${path}" timed out after ${timeout}ms`
}

export class UnmatchedCase extends Error {
	override readonly name = "UnmatchedCase";
	readonly path: string;
	readonly key: string;
	constructor(path: string, key: string);
	// message: `Strategy "${path}" has no case "${key}" and no otherwise`
}

export class SyncViolation extends TypeError {
	override readonly name = "SyncViolation";
	readonly path: string;
	readonly reason: "promise" | "timeout" | "async-node";
	constructor(path: string, reason: SyncViolation["reason"]);
	// "promise": um passo, select, selector, predicate, gate ou checkpoint devolveu um thenable num pipe síncrono
	// "timeout": nó com options.timeout alcançado pelo executor síncrono
	// "async-node": nó com mode "async" alcançado pelo executor síncrono
}

/** Internal. Last call wins; ignores non-objects. Never touches the error itself. */
export function markFailure(error: unknown, info: FailureInfo): void;

/** Public. undefined for errors the executor never saw and for non-object throws. */
export function failureOf(error: unknown): FailureInfo | undefined;
```

Implementação:

```ts
const failures = new WeakMap<object, FailureInfo>();
const isObject = (v: unknown): v is object =>
	(typeof v === "object" && v !== null) || typeof v === "function";
export function markFailure(error: unknown, info: FailureInfo): void {
	if (isObject(error)) failures.set(error, info);
}
export function failureOf(error: unknown): FailureInfo | undefined {
	return isObject(error) ? failures.get(error) : undefined;
}
```

Regras de marcação (aplicadas por `frame.ts`, seção 3.4):
- Marca-se **só no ponto de origem**: na volta de uma chamada a código do usuário (`fn`, `select`, `selector`, `predicate`, `checkpoint`), quando o executor cria um `StepTimeout`, `UnmatchedCase` ou `SyncViolation`, e no abort percebido entre nós. Erros que sobem de nós filhos executados pelo mesmo executor não são marcados de novo.
- "Última chamada vence": se uma função de passo chama outro `pipe.run` por dentro e ele falha, a execução interna marca com o caminho dela; a execução externa, ao receber o erro na volta da `fn`, sobrescreve com o caminho relativo ao pipe que a pessoa rodou. Assim `failureOf` sempre descreve a execução cujo `run` rejeitou.
- Em retry, cada tentativa marca de novo; vale a última (`attempt` final).
- `throw "texto"`, `throw 42`, `throw null`, `throw undefined`: o valor sobe como está, sem embrulho; `failureOf` devolve `undefined` (o `WeakMap` não aceita primitivos). Documentado no README pela Parte 3 (item para o coordenador repassar).
- O abort externo lança `signal.reason` como está. Se o mesmo `reason` for compartilhado entre execuções, a última marcação vence.

### 3.3 Expostas — `src/clock.ts`

```ts
import type { Clock } from "./types";

/** Default clock. now() = Date.now(); sleep is cancellable. */
export const systemClock: Clock;

export interface ManualClock extends Clock {
	/** Moves time forward by ms, firing due sleepers in due order and flushing between them. */
	advance(ms: number): Promise<void>;
	/** Fires every pending sleeper in due order, advancing now() to each due time. */
	runAll(): Promise<void>;
	/** Number of pending (not fired, not aborted) sleepers. */
	readonly pending: number;
}
export function manualClock(start?: number): ManualClock; // start padrão 0
```

Semântica de `sleep(ms, signal?)` exigida de todo `Clock` (pedido 7.1, sem mudar a forma):
1. Se `signal` já está abortado, rejeita imediatamente com `signal.reason` e não agenda nada.
2. Se `signal` aborta antes do prazo, **cancela o temporizador** e rejeita com `signal.reason`.
3. No prazo, resolve com `undefined` e remove o ouvinte de `abort`.

`systemClock.sleep`:

```ts
sleep(ms, signal) {
	return new Promise<void>((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const onAbort = () => { clearTimeout(id); reject(signal?.reason); };
		const id = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, Math.max(0, ms));
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}
```

`manualClock`: lista de `{ due, seq, resolve, reject, signal, onAbort }` ordenada por `(due, seq)`. `advance(ms)`: `target = now + ms`; enquanto houver sleeper com `due <= target`: tira o primeiro, `now = due`, resolve, e espera `flush()`; no fim `now = target` e `flush()` de novo. `flush = () => new Promise<void>((r) => setTimeout(r, 0))` (um macrotask real esvazia toda a cadeia de microtasks; sleepers criados durante o flush com `due <= target` também disparam no mesmo `advance`). `sleep(0)` entra com `due = now` e só dispara num `advance`/`runAll`. Abort remove o sleeper e rejeita com `signal.reason`.

### 3.4 Internas — `src/frame.ts`

```ts
import type { CompiledNode, CompiledPipe } from "./compile";
import type { Clock, Context, Mode, NodeStatus, PipeEvent, RunOptions, TrailEntry } from "./types";
import type { Internal, Sink, Checkpoint } from "./run"; // tipos declarados em run.ts (contrato)

export type State = Record<string, unknown>;

/** One per run. Fields that are undefined mean "nobody asked for it". */
export interface Frame {
	readonly pipe: CompiledPipe;
	readonly mode: Mode;
	readonly runId: string;
	readonly input: unknown;            // entrada do pipe raiz (state.input do raiz)
	readonly clock: Clock;
	readonly root: Scope;
	readonly sink: Sink | undefined;
	readonly gate: Internal["gate"];
	readonly checkpoint: Internal["checkpoint"];
	readonly restored: ReadonlyMap<string, unknown> | undefined;
	readonly replace: ReadonlyMap<string, CompiledNode> | undefined;
	readonly trail: TrailEntry[] | undefined;   // só quando recordTrail
	readonly outputs: Map<string, unknown> | undefined; // só com checkpoint
	/** Promise chain that serializes checkpoint calls (async only). */
	queue: Promise<void> | undefined;
	lastSnapshot: unknown;
	/** true = sequence loop may inline plain steps (seção 4 do algoritmo). */
	readonly fast: boolean;
	/** true = clock.now() is needed (sink or trail). */
	readonly timed: boolean;
	/** Active nodes, only with sink, for emitting "aborted" when a scope closes. */
	readonly active: Map<ActiveKey, Active> | undefined;
}

export interface Scope {
	readonly signal: AbortSignal;
	readonly parent: Scope | undefined;
	closed: boolean;        // fechado por timeout ou falha de irmão: nada mais deste escopo emite
	readonly noRestore: boolean; // true dentro de tentativas >= 2 de um step(pipe): restored é ignorado
}

export interface Active { readonly node: CompiledNode; readonly scope: Scope; readonly start: number; attempt: number }
export type ActiveKey = object; // token único por entrada de nó (permite o mesmo path em tentativas)

export function createFrame(pipe: CompiledPipe, input: unknown, options: RunOptions<any>, internal: Internal | undefined, mode: Mode): Frame;
export function childScope(parent: Scope, signal: AbortSignal, noRestore?: boolean): Scope;
export function isClosed(scope: Scope): boolean;          // sobe a cadeia de parent
export function closeScope(f: Frame, scope: Scope, status: "aborted" | "timeout", timedOut?: CompiledNode): void;

export function resolveNode(f: Frame, node: CompiledNode): CompiledNode; // aplica replace
export function newContext(f: Frame, node: CompiledNode, attempt: number, signal: AbortSignal, parent: unknown): Context<unknown>;
export interface LevelContext extends Context<unknown> { path: string; attempt: number } // mutável, um por nível
export function levelContext(f: Frame, signal: AbortSignal, parent: unknown): LevelContext;

export function emitStart(f: Frame, scope: Scope, node: CompiledNode, attempt: number, input: unknown): Active | undefined;
export function emitEnd(f: Frame, scope: Scope, node: CompiledNode, active: Active | undefined, status: NodeStatus, attempt: number, start: number, output?: unknown, error?: unknown): void;
export function emitSkipped(f: Frame, scope: Scope, node: CompiledNode): void;
export function emitRestored(f: Frame, scope: Scope, node: CompiledNode, output: unknown): void;
export function emitChoice(f: Frame, scope: Scope, node: CompiledNode, choice: string): void;
export function emitRetry(f: Frame, scope: Scope, node: CompiledNode, attempt: number, delay: number, error: unknown): void;
export function emitRunStart(f: Frame): void;
export function emitRunEnd(f: Frame, status: "ok" | "error" | "aborted", start: number, error?: unknown): void;

export function statusOf(error: unknown, node: CompiledNode, signal: AbortSignal): "error" | "aborted" | "timeout";
export function fail(f: Frame, error: unknown, node: CompiledNode, attempt: number, phase: FailurePhase): unknown; // marca e devolve o erro, para "throw fail(...)"
export function isThenable(value: unknown): value is PromiseLike<unknown>;
export function newRunId(): string;
export function holds(node: CompiledNode): boolean; // o nó tem entrada no estado (não é grupo de parallel nem caso de strategy nem alvo de when)

export interface Analysis { readonly usesCtx: boolean; readonly hasSyncParallel: boolean }
export function analyze(pipe: CompiledPipe): Analysis; // cache WeakMap<CompiledPipe, Analysis>

export const NEVER_ABORTED: AbortSignal; // new AbortController().signal, criado uma vez no módulo
export const EMPTY_TRAIL: readonly TrailEntry[]; // Object.freeze([])
```

Detalhes:
- `createFrame`: `runId = options.runId ?? newRunId()`; `clock = options.clock ?? systemClock`; `root = { signal: options.signal ?? NEVER_ABORTED, parent: undefined, closed: false, noRestore: false }`; `replace` compilado com `compileNode` (lança `` TypeError(`Unknown path in replace: "${path}"`) `` se `!pipe.byPath.has(path)`); `recordTrail = !!sink || !!gate || !!checkpoint || analyze(pipe).usesCtx`; `fast = !sink && !gate && !checkpoint && !restored && !replace && !recordTrail`; `timed = !!sink || recordTrail`; `outputs = checkpoint ? new Map() : undefined`; `active = sink ? new Map() : undefined`.
- `analyze`: percorre a árvore uma vez e guarda em `WeakMap`. `usesCtx = true` se alguma `fn`, `selector` ou `predicate` tem `length >= 2` (declarou o segundo parâmetro). Limite documentado: funções com parâmetro resto ou que leem `arguments` recebem um `ctx` válido, mas `ctx.trail` vazio quando nada mais liga o registro.
- `newRunId`: `globalThis.crypto?.randomUUID?.()` e, na falta (navegador fora de contexto seguro), `` `${Date.now().toString(36)}-${(++counter).toString(36)}-${Math.random().toString(36).slice(2, 10)}` ``.
- `newContext`: `{ signal, attempt, path: node.path, runId, pipe: f.pipe.name, parent, trail: f.trail ?? EMPTY_TRAIL }`. `ctx.trail` é o próprio array vivo (tipado `readonly`).
- `levelContext`: um objeto por invocação de sequência; o laço só reescreve `path` e `attempt` antes de cada chamada. Usado quando a função tem `length < 2` (não declarou `ctx`); quem declara `ctx` recebe um objeto novo e estável. Assim o caminho rápido não aloca `ctx` por nó.
- `emit*` não fazem nada sem `f.sink`, e nada quando `isClosed(scope)`. Montam o evento **sem** `input`/`output` e chamam `f.sink.emit(event, values, node)` com os valores crus (`{ input }` em `node:start`, `{ output }` em `node:end` com status `ok` ou `restored`). `at = f.clock.now()`.
- `emitEnd` também empurra a `TrailEntry` em `f.trail` (quando existe), mesmo sem sink: `{ path, status, duration, attempts: attempt, choice? }`. `emitSkipped` e `emitRestored` idem, com `duration: 0`, `attempts: 0`.
- `statusOf`: `error instanceof StepTimeout && error.path === node.path` → `"timeout"`; senão `signal.aborted` → `"aborted"`; senão `"error"`.
- `closeScope`: marca `closed = true` e, com sink, emite `node:end` com status `"aborted"` (ou `"timeout"` para `timedOut`) para cada `Active` cujo escopo é `scope` ou descendente, em ordem inversa de entrada (mais fundo primeiro), removendo-os de `f.active`. A emissão desses fins ignora a checagem de `closed` (é a última palavra do escopo).

### 3.5 Internas — `src/policy.ts`

```ts
export interface Policy {
	readonly times: number;                       // tentativas extras; total = times + 1
	readonly delay: (attempt: number) => number;  // attempt = a tentativa que falhou (1-based); 0 quando não há delay
	readonly when: ((error: unknown) => boolean) | undefined;
	readonly timeout: number | undefined;
}

/** undefined when options has neither retry nor timeout. Cached per options object (WeakMap). */
export function policyOf(options: StepOptions<unknown, unknown> | undefined): Policy | undefined;

export type Attempt = (attempt: number, scope: Scope) => unknown;

/** Async retry + timeout. Emits node:start per attempt and node:retry between attempts; does not emit node:end.
 *  counter.attempts holds the current attempt and counter.active the Active of the current attempt (for node:end). */
export function runWithPolicy(f: Frame, node: CompiledNode, scope: Scope, policy: Policy, input: unknown, attempt: Attempt, counter: { attempts: number; active?: Active }): Promise<unknown>;

/** Sync retry, immediate; ignores delay. Throws SyncViolation("timeout") if policy.timeout is set. */
export function runWithPolicySync(f: Frame, node: CompiledNode, scope: Scope, policy: Policy, input: unknown, attempt: (attempt: number) => unknown, counter: { attempts: number; active?: Active }): unknown;

/** Runs work with a child signal that aborts with StepTimeout after ms. Rejects with StepTimeout without waiting for work. */
export function withTimeout(f: Frame, node: CompiledNode, scope: Scope, ms: number, attempt: number, work: (scope: Scope) => unknown): Promise<unknown>;
```

O `counter` é um objeto mutável alocado só no caminho com política; serve para o `runNode` montar o `node:end` (inclusive o de erro) com a tentativa final e o `Active` corrente.

### 3.6 Internas — `src/parallel.ts`

```ts
/** Runs one branch to completion: restored/gate/start/policy/end/checkpoint included. Returns the branch output. */
export type BranchRunner = (node: CompiledNode, state: State, parent: unknown, scope: Scope) => Promise<unknown>;
export type BranchRunnerSync = (node: CompiledNode, state: State, parent: unknown, scope: Scope) => unknown;

export function runParallel(f: Frame, group: CompiledNode, state: State, parent: unknown, scope: Scope, runBranch: BranchRunner): Promise<Record<string, unknown>>;
export function runParallelSync(f: Frame, group: CompiledNode, state: State, parent: unknown, scope: Scope, runBranch: BranchRunnerSync): Record<string, unknown>;
```

### 3.7 Expostas — `src/run.ts` e `src/run-sync.ts` (contrato, internas da biblioteca)

```ts
// src/run.ts — tipos do contrato declarados e exportados aqui
export interface Sink { emit(event: PipeEvent, values?: { input?: unknown; output?: unknown }, node?: CompiledNode): void }
export interface Checkpoint {
	runId: string; pipe: CompiledPipe; input: unknown;
	at: string | null;              // ver pedido 7.2: caminho do nó recém-concluído; a Parte 2 nunca envia null
	outputs: ReadonlyMap<string, unknown>;
	trail: readonly TrailEntry[];
}
export interface Internal {
	sink?: Sink;
	startAt?: { path: string; state: Record<string, unknown> };
	restored?: ReadonlyMap<string, unknown>;
	resumed?: boolean;
	gate?: (node: CompiledNode, state: unknown) => void | Promise<void>;
	checkpoint?: (point: Checkpoint) => unknown | Promise<unknown>;   // pedido 7.2: devolve o retrato produzido
}
export function execute(pipe: CompiledPipe, input: unknown, options: RunOptions<any>, internal?: Internal): Promise<unknown>;

// src/run-sync.ts
export function executeSync(pipe: CompiledPipe, input: unknown, options: RunOptions<any>, internal?: Internal): unknown;
```

Se a Parte 1 preferir declarar `Sink`, `Checkpoint` e `Internal` em `types.ts`, `run.ts` os reexporta; a forma é a mesma.

Instalação na ligação tardia, no fim de cada módulo:

```ts
// src/run.ts
import { runtime } from "./runtime";
runtime.execute = execute;

// src/run-sync.ts
import { runtime } from "./runtime";
runtime.executeSync = executeSync;
```

`src/index.ts` (coordenador) importa `./run` e `./run-sync` por efeito colateral. Pedido ao coordenador: se `package.json` declarar `"sideEffects"`, listar `./src/run.ts`, `./src/run-sync.ts` (e os equivalentes em `dist`).

Exports públicos que esta parte devolve ao coordenador para `src/index.ts`: `failureOf`, `StepTimeout`, `UnmatchedCase`, `SyncViolation`, `type FailureInfo`, `type FailurePhase`, `systemClock`. Para `esteira/testing` (Parte 3): `manualClock`, `type ManualClock`.

---

## 4. Algoritmo e ordem de implementação

### 4.1 Algoritmo dos executores

#### Estado e saída
- Cada nível de pipe tem **um** objeto de estado, criado ao entrar no nível: `{ input }`. Cada nó concluído faz `state[node.name] = output` (mutação; é a única alocação por nó no caminho rápido).
- A saída de um nível é o valor do último estágio. Se o último estágio é um `parallel`, é o objeto dos ramos.
- Pipe sem estágios devolve `undefined` (a Parte 1 deve proibir na declaração; o executor não quebra).
- `startAt`: o estado inicial é uma cópia rasa `{ ...startAt.state }` (o objeto da pessoa não é mutado); `input` do frame é `startAt.state.input`.

#### `execute(pipe, input, options, internal)`
```ts
export async function execute(pipe, input, options, internal) {
	const f = createFrame(pipe, startInput(input, internal), options, internal, "async"); // valida replace e startAt
	const t0 = f.timed ? f.clock.now() : 0;
	emitRunStart(f);
	try {
		const { state, from } = initialState(f, input, internal); // startAt: índice do estágio raiz
		const out = await runSequence(f, pipe.root.stages ?? [], state, options.parent, f.root, from);
		if (f.queue) await f.queue;                // drena checkpoints pendentes
		emitRunEnd(f, "ok", t0);
		return out;
	} catch (error) {
		attachSnapshot(f, error);                  // 0.2: failureOf(error).snapshot = f.lastSnapshot
		emitRunEnd(f, f.root.signal.aborted ? "aborted" : "error", t0, error);
		throw error;                               // sem embrulho
	}
}
```
- Erros de validação (`replace` com caminho desconhecido, `startAt.path` desconhecido ou aninhado) saem de `createFrame` antes de `run:start`; `execute` rejeita (é `async`).
- `startAt.path`: precisa ser um estágio do nível raiz (`pipe.root.stages[i].path === path`) ou um ramo de um `parallel` do nível raiz; neste caso começa no grupo inteiro e todos os ramos rodam (valores dados para as chaves dos ramos são sobrescritos). Outro caminho: `` TypeError(`runFrom: "${path}" is not a top-level step`) ``.
- `signal` já abortado antes do primeiro nó: `run:start`, depois `run:end` com `aborted`, e rejeita com `signal.reason` (marcado com `phase: "abort"` e o caminho do primeiro nó).

#### Laço de sequência (`runSequence`, assíncrono)
```ts
async function runSequence(f, stages, state, parent, scope, from = 0) {
	let last: unknown;
	let level: LevelContext | undefined;
	for (let i = from; i < stages.length; i++) {
		const node = stages[i]!;
		if (scope.signal.aborted) throw fail(f, scope.signal.reason, node, 1, "abort");
		// caminho rápido: passo-função sem política e sem nenhum observador/gancho
		if (f.fast && node.fn !== undefined && node.options === undefined) {
			const fn = node.fn;
			let ctx: Context<unknown>;
			if (fn.length >= 2) ctx = newContext(f, node, 1, scope.signal, parent);
			else { level ??= levelContext(f, scope.signal, parent); level.path = node.path; level.attempt = 1; ctx = level; }
			let out: unknown;
			try { out = fn(state, ctx); if (isThenable(out)) out = await out; }
			catch (error) { throw fail(f, error, node, 1, "step"); }
			state[node.name] = out; last = out; continue;
		}
		const out = await runNode(f, node, state, parent, scope);
		if (node.kind === "parallel") Object.assign(state, out as State); // ordem de declaração
		else state[node.name] = out;
		last = out;
	}
	return last;
}
```
- `f.fast` é decidido uma vez por execução. Dentro dele, nós compostos (`pipe`, `strategy`, `when`, `parallel`) e nós com `options` vão por `runNode`; o `runNode` também não aloca nada além do necessário quando `f.sink` e `f.trail` são `undefined` (`emit*` retornam cedo, `now()` não é chamado porque `f.timed` é falso).
- Custo assumido do caminho rápido: uma `Promise` por invocação de `runSequence` (uma por pipe, não por passo), e `await` só quando o retorno é thenable.

#### `runNode` (assíncrono; usado para tudo fora do caminho rápido)
```ts
async function runNode(f, original, state, parent, scope): Promise<unknown> {
	const node = f.replace ? resolveNode(f, original) : original;
	if (f.restored && !scope.noRestore && holds(node) && f.restored.has(node.path)) {
		const value = f.restored.get(node.path);
		emitRestored(f, scope, node, value);   // só node:end "restored", attempt 0, duration 0; sem checkpoint
		return value;
	}
	if (f.gate) { const g = f.gate(node, state); if (isThenable(g)) await g; }
	const start = f.timed ? f.clock.now() : 0;
	const policy = policyOf(node.options);
	let active: Active | undefined;
	let attempts = 1;
	try {
		let out: unknown;
		if (policy) {
			const counter: { attempts: number; active?: Active } = { attempts: 1 };
			try { out = await runWithPolicy(f, node, scope, policy, state, (n, s) => body(f, node, state, parent, s, n), counter); }
			finally { attempts = counter.attempts; active = counter.active; }
		} else {
			active = emitStart(f, scope, node, 1, state);
			out = await body(f, node, state, parent, scope, 1);
		}
		emitEnd(f, scope, node, active, "ok", attempts, start, out);
		if (f.checkpoint && holds(node)) await checkpointAfter(f, node, out, attempts);
		return out;
	} catch (error) {
		emitEnd(f, scope, node, active, statusOf(error, node, scope.signal), attempts, start, undefined, error);
		throw error;
	}
}
```
Ponto fixo: um `node:start` por tentativa, um `node:end` por nó. `runWithPolicy` grava em `counter.active` o `Active` devolvido por `emitStart` em cada tentativa. `inputOf` não existe como função separada: o valor de `node:start` é sempre `state`.

#### `body` — despacho por `kind`
```ts
function body(f, node, state, parent, scope, attempt): unknown | Promise<unknown> {
	switch (node.kind) {
		case "step":
			if (node.fn) return callFn(f, node, state, parent, scope, attempt);         // marca "step" na falha
			return runTarget(f, node.target!, node, state, parent, scope, attempt);     // alvo pipe (ou outro nó)
		case "pipe":     return runNested(f, node, state, parent, scope, attempt);
		case "strategy": return runStrategy(f, node, state, parent, scope);
		case "when":     return runWhen(f, node, state, parent, scope, attempt);
		case "parallel": return runParallel(f, node, state, parent, scope, runBranch);
	}
}
```
- `callFn`: `ctx = newContext(f, node, attempt, scope.signal, parent)` (fora do caminho rápido o `ctx` é sempre novo); `try { r = fn(state, ctx); return isThenable(r) ? r.then(undefined, (e) => { throw fail(f, e, node, attempt, "step"); }) : r } catch (e) { throw fail(...) }`.
- `runNested(f, pipeNode, state, parent, scope, attempt)` — pipe montado ou passado direto:
  1. `inner = pipeNode.select ? call select(state) (falha → phase "select") : state` (sem `.from`, a entrada é o estado do pai, o próprio objeto).
  2. `innerState = { input: inner }` — **objeto novo a cada chamada**, por isso o retry de um pipe aninhado recomeça limpo.
  3. `return runSequence(f, pipeNode.stages ?? [], innerState, state, scope)` — o `parent` dos filhos é o **estado do nível de cima** (`ctx.parent`).
- `runTarget(f, target, owner, ...)`: para `step(pipe, options)` o alvo é `kind: "pipe"` com caminho próprio da Parte 1; os eventos do alvo **não** são emitidos separadamente (o `step` é o nó; os filhos do pipe-alvo emitem com os caminhos compilados, ex. `payment:card/auth`). Implementação: se `target.kind === "pipe"`, chama `runNested(f, target, ...)`; se for outro `kind` (função embrulhada etc.), chama `body(f, target, ...)` sem `runNode`. Na tentativa `attempt >= 2` de um alvo pipe, o escopo passado é `childScope(scope, scope.signal, true)` (`noRestore`) e, com checkpoint, as saídas de descendentes (`owner.path + "/"` e `owner.path + ":"`) são apagadas de `f.outputs`.
- `runStrategy`:
  1. `key = selector(state, ctxDoNo)` (falha → phase `"choice"`); se não for `string`, `key = String(key)`.
  2. `chosen = Object.hasOwn(cases, key) ? cases[key] : otherwise`; sem nenhum: `throw fail(f, new UnmatchedCase(node.path, key), node, 1, "choice")`.
  3. `emitChoice(f, scope, node, key)`; a `TrailEntry` do nó strategy recebe `choice: key`.
  4. Com sink ou trail: `emitSkipped` para cada caso não escolhido (e para `otherwise` quando não usado), em ordem de declaração, **antes** de rodar o escolhido. Descendentes dos casos não escolhidos não emitem nada.
  5. `return runNode(f, chosen, state, parent, scope)` — o caso é um nó com caminho próprio (`payment:card`), com start/end próprios. O caso **não** grava no estado (`holds` é falso para casos); quem grava é o passo strategy, com a saída do caso.
- `runWhen`: `ok = predicate(state, ctx)` (falha → `"choice"`). Falso: devolve `undefined` e sinaliza ao `runNode` que o status final é `"skipped"` (via retorno sentinela interno `SKIPPED`; o `runNode` converte em `undefined` no estado e `node:end` `skipped`; houve `node:start`). Verdadeiro: roda o alvo como corpo do mesmo nó (mesmo caminho): `target.kind === "pipe"` → `runNested`; `target.kind === "step"` com `options` → `runWithPolicy` sobre o corpo do alvo, emitindo `node:retry` no caminho do when; demais → `body(target)`. Nenhum evento próprio para o alvo.
- `holds(node)`: verdadeiro para nós cujo pai é uma sequência (estágio) ou um grupo `parallel` (ramo); falso para o grupo, o raiz, os casos de strategy e o alvo de when/step. Calculado em `analyze` e guardado num `WeakSet<CompiledNode>`.

#### Checkpoint (0.2)
```ts
async function checkpointAfter(f, node, out, attempts) {
	const run = async () => {
		f.outputs!.set(node.path, out);
		try {
			const r = f.checkpoint!({ runId: f.runId, pipe: f.pipe, input: f.input, at: node.path, outputs: f.outputs!, trail: f.trail ?? EMPTY_TRAIL });
			f.lastSnapshot = isThenable(r) ? await r : r;   // pedido 7.2
		} catch (error) {
			throw fail(f, error, node, attempts, "snapshot"); // snapshot = o anterior (attachSnapshot no topo)
		}
	};
	const p = (f.queue ?? Promise.resolve()).then(run);
	f.queue = p.then(noop, noop);
	await p;
}
```
- Chamado depois do `node:end` `ok` de todo nó com entrada no estado, em qualquer nível, inclusive `when` falso (saída `undefined`) e ramos de `parallel`. Não é chamado para `restored`, `skipped`, grupo, raiz, casos e alvos.
- **Serializado**: ramos que terminam juntos enfileiram; `outputs` só muda entre chamadas. O nó seguinte só começa depois que o checkpoint do anterior resolveu.
- `outputs` é o mapa vivo, tipado `ReadonlyMap`; quem consome copia antes de devolver/aguardar (regra para a Parte 4).
- Se lançar: o nó já terminou `ok`; a falha sobe como falha do nível (num ramo, cancela os irmãos); `failureOf` dá `{ phase: "snapshot", path: nó recém-concluído, attempt, snapshot: retrato anterior }`; `run:end` `error`.

#### `attachSnapshot(f, error)`
Se `f.checkpoint` existe e `f.lastSnapshot !== undefined`: `const info = failureOf(error); if (info && info.snapshot === undefined) markFailure(error, { ...info, snapshot: f.lastSnapshot })`.

#### Paralelo (`runParallel`)
```ts
export async function runParallel(f, group, state, parent, scope, runBranch) {
	const branches = group.stages ?? [];
	const n = branches.length;
	const results: unknown[] = new Array(n);
	const ac = new AbortController();
	const onParentAbort = () => ac.abort(scope.signal.reason);
	if (scope.signal.aborted) throw scope.signal.reason;
	scope.signal.addEventListener("abort", onParentAbort, { once: true });
	const branchScopes: Scope[] = new Array(n);
	const state_: ("queued" | "running" | "done")[] = new Array(n).fill("queued");
	const queue: number[] = [];
	// restored primeiro: entram no resultado sem ocupar vaga
	for (let i = 0; i < n; i++) {
		const b = branches[i]!;
		if (f.restored && !scope.noRestore && f.restored.has(b.path)) { results[i] = f.restored.get(b.path); state_[i] = "done"; emitRestored(f, scope, b, results[i]); }
		else queue.push(i);
	}
	const limit = group.mode === "sync" ? 1 : Math.max(1, Math.min(group.concurrency ?? queue.length, queue.length));
	return new Promise<Record<string, unknown>>((resolve, reject) => {
		let failed = false, running = 0, next = 0, done = n - queue.length;
		const finish = () => { scope.signal.removeEventListener("abort", onParentAbort); };
		const launch = () => {
			while (!failed && running < limit && next < queue.length) {
				const i = queue[next++]!;
				if (ac.signal.aborted) { failNow(ac.signal.reason, i); return; }
				const bs = childScope(scope, ac.signal);
				branchScopes[i] = bs; state_[i] = "running"; running++;
				runBranch(branches[i]!, state, parent, bs).then(
					(v) => { if (failed) return; results[i] = v; state_[i] = "done"; running--; done++;
						if (done === n) { finish(); resolve(collect(branches, results)); } else launch(); },
					(e) => { if (failed) return; state_[i] = "done"; failNow(e, i); },
				);
			}
		};
		const failNow = (error: unknown, culprit: number) => {
			failed = true; finish();
			ac.abort(error);                                   // reason = o erro do ramo
			for (let j = 0; j < n; j++) {
				if (j === culprit) continue;
				if (state_[j] === "running") closeScope(f, branchScopes[j]!, "aborted"); // node:end aborted, descendentes também
				else if (state_[j] === "queued") emitSkipped(f, scope, branches[j]!);   // nunca começou
			}
			reject(error);
		};
		if (queue.length === 0) { finish(); resolve(collect(branches, results)); } else launch();
	});
}
```
- `collect` monta `{ [branch.name]: results[i] }` em ordem de declaração; a ordem de conclusão não importa.
- Os ramos recebem o mesmo objeto `state` de antes do paralelo e ele **não** é mutado durante o grupo (o laço de sequência faz o `Object.assign` depois).
- `runBranch` = `runNode` (os ramos têm caminho próprio, start/end, gate, política, checkpoint).
- Falha de um ramo: o ramo culpado já emitiu seu `node:end` (`error`/`timeout`) dentro do `runNode`; o grupo aborta o `AbortController` filho com o erro como `reason`, fecha o escopo de cada irmão em andamento (emitindo `aborted` para ele e seus descendentes ativos), emite `skipped` para os que estavam na fila, e rejeita **imediatamente** com o erro original, sem esperar os irmãos.
- Resultados e erros tardios de irmãos: ignorados pelo `if (failed) return`; os eventos deles são suprimidos porque o escopo está fechado. Nenhuma rejeição fica sem tratamento (os dois ramos do `.then` sempre existem).
- Abort externo: `onParentAbort` repassa para o filho; os ramos que respeitam o sinal rejeitam e o primeiro dispara `failNow`; o status do grupo vira `aborted` por `statusOf`. Ramos que ignoram o sinal são esperados (mesma regra da sequência: o abort externo interrompe entre nós).
- `group.mode === "sync"` (pipe síncrono montado num assíncrono): limite 1, ramos em ordem.

`runParallelSync`: `for` em ordem; antes de cada ramo confere `scope.signal.aborted`; restored pulado; na primeira falha emite `skipped` para os ramos restantes e relança. Sem `AbortController`.

#### Política (`runWithPolicy`)
```ts
export async function runWithPolicy(f, node, scope, policy, input, attempt, counter) {
	for (let n = 1; ; n++) {
		counter.attempts = n;
		if (scope.signal.aborted) throw fail(f, scope.signal.reason, node, n, "abort");
		counter.active = emitStart(f, scope, node, n, input);
		try {
			return policy.timeout === undefined
				? await attempt(n, scope)
				: await withTimeout(f, node, scope, policy.timeout, n, (s) => attempt(n, s));
		} catch (error) {
			if (scope.signal.aborted) throw error;                    // não repete em abort
			if (n > policy.times) throw error;
			if (policy.when && !policy.when(error)) throw error;     // when que lança: o erro do when sobe (marcado "step")
			const delay = policy.delay(n);
			emitRetry(f, scope, node, n, delay, error);
			if (delay > 0) {
				try { await f.clock.sleep(delay, scope.signal); }
				catch (reason) { throw fail(f, reason, node, n, "abort"); }
			}
		}
	}
}
```
- `StepTimeout` conta como falha da tentativa: entra no `when` e pode ser repetido.
- "Abort" = o sinal do escopo do nó (externo ou de um irmão que falhou). Um `AbortError` lançado pela própria função com o nosso sinal intacto é um erro comum e pode ser repetido.
- `delay` número → `() => delay`; função → chamada com a tentativa que falhou; ausente → `() => 0` (sem `sleep`, segue direto).

`withTimeout`:
```ts
export function withTimeout(f, node, scope, ms, attemptNo, work) {
	const ac = new AbortController();
	const onParent = () => ac.abort(scope.signal.reason);
	scope.signal.addEventListener("abort", onParent, { once: true });
	const inner = childScope(scope, ac.signal, scope.noRestore);
	const timer = new AbortController();
	return new Promise((resolve, reject) => {
		let settled = false;
		const done = () => { settled = true; timer.abort(); scope.signal.removeEventListener("abort", onParent); };
		f.clock.sleep(ms, timer.signal).then(() => {
			if (settled) return;
			const error = new StepTimeout(node.path, ms);
			done();
			ac.abort(error);                          // a função vê ctx.signal abortado com reason StepTimeout
			closeScope(f, inner, "aborted");          // descendentes ativos emitem aborted; nada mais deles emite
			markFailure(error, { pipe: f.pipe.name, path: node.path, attempt: attemptNo, phase: "step" });
			reject(error);                            // sem esperar a função
		}, noop);                                     // cancelado: ignora
		let r: unknown;
		try { r = work(inner); } catch (e) { done(); reject(e); return; }
		Promise.resolve(r).then((v) => { if (!settled) { done(); resolve(v); } }, (e) => { if (!settled) { done(); reject(e); } });
	});
}
```
- O temporizador é cancelado (`timer.abort()`) assim que a função termina: nada fica agendado (testável com `manualClock().pending === 0`).
- O `node:end` do próprio nó sai do `runNode` com status `timeout` (`statusOf` reconhece `StepTimeout` do mesmo caminho). Um `StepTimeout` de um nó interno que sobe por um pipe pai deixa o pai com `error`.

#### Executor síncrono (`executeSync`)
Mesmo desenho, funções sem `async`:
- `runSequenceSync`: mesmo laço, sem `await`. Antes de cada nó: `if (scope.signal.aborted) throw fail(..., "abort")`. O `signal` não é conferido no meio de um passo.
- Todo retorno de código do usuário passa por `guardSync(value, node, phase)`: se `isThenable(value)`, faz `value.then(undefined, noop)` (evita rejeição sem tratamento) e lança `fail(f, new SyncViolation(node.path, "promise"), node, attempt, phase)`. Vale para `fn`, `select`, `selector`, `predicate`, `gate` e `checkpoint` (no checkpoint, phase `"snapshot"`).
- Nó com `mode === "async"` alcançado: `SyncViolation(path, "async-node")`. Nó com `options.timeout`: `SyncViolation(path, "timeout")` (a Parte 1 já barra na declaração; isto cobre `replace` e JSON).
- Retry: `runWithPolicySync`, tentativas imediatas, `delay` ignorado, `node:retry` com `delay: 0`; `when` respeitado; para se o `signal` estiver abortado entre tentativas.
- Paralelo: `runParallelSync`, ramos em ordem; `concurrency` ignorado.
- Checkpoint: chamado e não aguardado (síncrono); serialização é natural.
- `executeSync` emite os mesmos eventos, na mesma ordem, que `execute` emitiria para o mesmo pipe sem timeout e com ramos sequenciais.

#### `trail` e `ctx` sem custo
- `f.trail` só existe quando há sink, gate, checkpoint, ou quando `analyze(pipe).usesCtx` (alguma função declarou `ctx`). Sem isso, nenhuma `TrailEntry` é criada e `now()` não é chamado.
- `ctx` no caminho rápido: compartilhado por nível quando a função não declarou o segundo parâmetro; objeto novo quando declarou. Fora do caminho rápido, sempre novo.
- `ctx.pipe` = nome do pipe raiz (`CompiledPipe.name`), salvo se o pedido 7.5 for aceito.
- `ctx.parent`: no raiz, `options.parent`; num pipe aninhado, o objeto de estado do nível que o montou.
- `ctx.attempt`: tentativa do nó corrente; filhos de um pipe em retry começam em 1 em cada tentativa.

#### Eventos (resumo do que o executor emite, só com `sink`)
| Momento | Evento | Valores crus |
| --- | --- | --- |
| início | `run:start` (`resumed: !!internal.resumed`) | — |
| antes de cada tentativa de um nó | `node:start` (`attempt: n`, `kind`, `name`) | `{ input: state }` (no pipe com `select`, o estado do pai; a entrada selecionada não é capturada) |
| depois do selector | `node:choice` | — |
| caso não escolhido / ramo não iniciado | `node:end` `skipped`, `attempt: 0`, `duration: 0`, sem `node:start` | — |
| `when` falso | `node:start` + `node:end` `skipped` | `{ output: undefined }` não é enviado |
| nó restaurado | `node:end` `restored`, `attempt: 0`, `duration: 0`, sem `node:start` | `{ output: valor }` |
| tentativa falhou e outra vai começar | `node:retry` (`attempt` = a que falhou, `delay`, `error`) | — |
| fim do nó | `node:end` (`ok`/`error`/`aborted`/`timeout`, `attempt` final, `duration` desde a 1ª tentativa, `error` cru) | `{ output }` em `ok` |
| escopo fechado (timeout/irmão falhou) | `node:end` `aborted` para cada nó ativo do escopo, mais fundo primeiro | — |
| fim | `run:end` | — (`error` vai no evento) |

O terceiro argumento de `sink.emit` é sempre o `CompiledNode` (já resolvido por `replace`) nos eventos `node:*`, para a Parte 3 ler `node.options?.capture`.

### 4.2 Ordem de implementação

Cada passo termina com `bun test <arquivos do passo>`, `bun check` e `bun run lint` passando.

1. **`errors.ts` + `errors.test.ts`.** Classes, `WeakMap`, `markFailure`, `failureOf`. Pronto quando os casos E1–E6 passam.
2. **`clock.ts` + `clock.test.ts`.** `systemClock`, `manualClock`. Pronto com C1–C8.
3. **`frame.ts` (parte sem executor) + `frame.test.ts`.** `createFrame`, `analyze`, `holds`, `resolveNode`, `newContext`, `levelContext`, `statusOf`, `isThenable`, `newRunId`, `emit*` com sink de teste, `closeScope`. Pronto com F1–F9.
4. **`run.ts` mínimo**: `execute` com sequência e passo-função (caminho rápido e `runNode`), `run:start`/`run:end`, instalação em `runtime`. Pronto quando R1–R6 passam via `pipe(...).run`.
5. **Pipe aninhado** (`runNested`, `select`, `ctx.parent`, pipe direto sem `.from`). Pronto com R7–R11.
6. **Strategy e when.** Pronto com R12–R19.
7. **`policy.ts`** (`policyOf`, `runWithPolicy`, `withTimeout`) + `policy.test.ts`, ligado ao `runNode`, incluindo `step(pipe, { retry })` com estado limpo. Pronto com P1–P14.
8. **`parallel.ts`** (`runParallel`) + `parallel.test.ts`, ligado ao `body`. Pronto com Q1–Q12.
9. **Cancelamento externo e erros** em toda a árvore (`phase: "abort"`, `run:end` `aborted`, `failureOf` em todas as fases). Pronto com R20–R26.
10. **Ganchos 0.1**: `sink` (ordem de eventos completa), `replace`, `startAt`, `gate`, `trail`. Pronto com H1–H16.
11. **Ganchos 0.2**: `restored`, `resumed`, `checkpoint` (serialização, falha `"snapshot"`, `failureOf().snapshot`). Pronto com K1–K10.
12. **`run-sync.ts`** + `runParallelSync` + `runWithPolicySync` + `run-sync.test.ts`, incluindo a paridade de eventos com o assíncrono. Pronto com S1–S16.
13. **Caminho rápido**: verificação de que nada é alocado por nó (testes R27–R29) e um script de medição local (não versionado) comparando um pipe de 10 passos com uma função que chama as 10 funções em sequência. Meta: menos de 3x o laço manual no Bun. Não é teste automatizado.
14. **Fechamento**: `bun test`, `bun check`, `bun run lint` na raiz; lista de exports para o coordenador (seção 3.7); commit local `feat(run): async and sync executors, parallel, retry, timeout and failureOf` (o commit é feito por quem executa, conforme o plano mestre).

---

## 5. Testes

Convenções: `bun:test` (`describe`, `test`, `expect`). Nada de espera real além de `setTimeout(0)` para esvaziar microtasks. Ajudantes **locais**, definidos no topo de cada arquivo que os usa (sem depender de `esteira/testing`):

```ts
function deferred<T = unknown>() {
	let resolve!: (v: T) => void, reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
function recordingSink() {
	const events: Array<PipeEvent & { input?: unknown; output?: unknown }> = [];
	const sink: Sink = { emit(e, v) { events.push({ ...e, ...v }); } };
	return { sink, events, types: () => events.map((e) => e.type === "node:start" || e.type === "node:end" ? `${e.type} ${e.path}${e.type === "node:end" ? " " + e.status : ""}` : e.type) };
}
```
`manualClock` vem de `./clock` (é desta parte). Testes de ganchos chamam `execute(compiledOf(p), input, options, internal)`; os demais usam `p.run(...)`. Cada arquivo de teste importa `./run` (e `./run-sync`) para instalar o runtime.

### `errors.test.ts`
- E1 `StepTimeout` é `instanceof Error` e `StepTimeout`, `name === "StepTimeout"`, `path` e `timeout` preenchidos, mensagem com ambos.
- E2 `UnmatchedCase` e `SyncViolation` (`instanceof TypeError`) idem.
- E3 `markFailure` + `failureOf` devolvem a mesma informação; o erro não ganha propriedades (`Object.keys(err)` igual antes e depois).
- E4 última marcação vence.
- E5 `failureOf("x")`, `failureOf(null)`, `failureOf(undefined)`, `failureOf(42)` → `undefined`; `markFailure("x", ...)` não lança.
- E6 tipo: `const info: FailureInfo | undefined = failureOf(e)`; `// @ts-expect-error` em `info.phase === "outra"` (checado por `bun check`).

### `clock.test.ts`
- C1 `systemClock.now()` é número próximo de `Date.now()`.
- C2 `systemClock.sleep(1)` resolve.
- C3 `systemClock.sleep(10_000, signal)` rejeita com `signal.reason` ao abortar, imediatamente.
- C4 `systemClock.sleep` com sinal já abortado rejeita sem agendar.
- C5 `manualClock(100).now() === 100`; `advance(50)` → 150.
- C6 `manualClock`: dois sleepers (30 e 10) disparam em ordem de prazo durante `advance(30)`; um sleeper criado dentro do primeiro com prazo dentro da janela também dispara.
- C7 abort de sleeper do manual rejeita com o `reason` e `pending` cai.
- C8 `runAll()` dispara tudo e deixa `now()` no último prazo.

### `frame.test.ts`
- F1 `createFrame` sem nada: `fast === true`, `timed === false`, `trail === undefined`, `sink === undefined`.
- F2 com sink: `fast === false`, `timed === true`, `trail` é array.
- F3 `analyze`: pipe com `(s, ctx) => ...` → `usesCtx`; só `(s) =>` → não; resultado em cache (mesmo objeto em duas chamadas).
- F4 `replace` com caminho desconhecido lança `TypeError` com o caminho na mensagem.
- F5 `resolveNode` devolve o nó trocado com `path` e `name` do original.
- F6 `statusOf`: `StepTimeout` do mesmo caminho → `timeout`; de outro caminho → `error`; sinal abortado → `aborted`; senão `error`.
- F7 `isThenable`: `Promise`, objeto com `then` função → true; `null`, número, `{ then: 1 }` → false.
- F8 `newRunId()` dá valores distintos em 1000 chamadas; com `crypto.randomUUID` removido temporariamente, ainda distintos.
- F9 `closeScope` emite `aborted` para os ativos do escopo e descendentes, mais fundo primeiro, e depois nenhum `emit*` do escopo chega ao sink.

### `run.test.ts` — núcleo
- R1 `accumulates state by key`: três passos; o terceiro recebe `{ input, a, b }`; saída é o valor do último.
- R2 `awaits async steps and keeps sync ones sync`: mistura de passo síncrono e `async`.
- R3 `ctx has runId, path, attempt, pipe and signal`: `ctx.path === "b"`, `ctx.attempt === 1`, `ctx.pipe === "p"`, `options.runId` respeitado.
- R4 `rethrows the original error`: `class Boom extends Error`; `rejects.toBe(err)`, `instanceof Boom`.
- R5 `failureOf gives pipe, path, attempt and phase "step"`.
- R6 `throw "text" rejects with the string and failureOf is undefined`.
- R7 `nested pipe with .from receives the selected input`.
- R8 `ctx.parent is the parent state at mount time` (exemplo `enrich` do plano mestre, lendo `ctx.parent.user.tenant`).
- R9 `root run with options.parent feeds ctx.parent`.
- R10 `pipe mounted without .from receives the whole parent state as input`.
- R11 `nested failure keeps the inner path in failureOf` (`"profile/raw"`), `phase "step"`; erro de `select` → `phase "select"`, caminho do nó montado.
- R12 `strategy runs the chosen case and stores its output under the strategy key`.
- R13 `strategy uses otherwise for unknown keys`.
- R14 `strategy without match throws UnmatchedCase` (pipe compilado à mão ou via `replace` para escapar do tipo), `phase "choice"`.
- R15 `strategy case can be a pipe`: caminhos `payment:card/auth` no `trail`.
- R16 `selector receives ctx and selector errors are phase "choice"`.
- R17 `selector returning a prototype key ("toString") goes to otherwise` (`Object.hasOwn`).
- R18 `when true runs the node; when false stores undefined` (chave presente com `undefined`).
- R19 `when target can be a pipe`.
- R20 `external abort between nodes stops before the next node`: passo 1 aborta o controlador; passo 2 não roda; rejeita com `signal.reason`; `failureOf` → `phase "abort"`, `path "b"`.
- R21 `already aborted signal rejects without running any step`.
- R22 `ctx.signal is the run signal` (mesma instância quando não há timeout/paralelo).
- R23 `a step that resolves after abort keeps its value; the next node does not run`.
- R24 `abort reason is rethrown as is` (`controller.abort(myError)` → `rejects.toBe(myError)`).
- R25 `error from inner pipe.run called inside a step is re-marked with the outer path`.
- R26 `StepTimeout of an inner step bubbles through the parent unchanged` (`rejects.toBeInstanceOf(StepTimeout)`, `err.path === "pay/auth"`).
- R27 `fast path never calls clock.now`: relógio com `now` contador e sem sink → 0 chamadas.
- R28 `fast path shares one ctx per level for functions without a ctx parameter`: duas funções `(s, ...rest) => rest[0]` guardam o `ctx`; são o mesmo objeto (documenta o comportamento).
- R29 `functions that declare ctx get a fresh one`: `(s, ctx) => ctx` em dois passos → objetos diferentes, `path` estável depois da chamada.

### `policy.test.ts` (via `pipe().run` com `clock: manualClock()`)
- P1 `retry runs times + 1 attempts and succeeds on the last`; `ctx.attempt` 1, 2, 3.
- P2 `retry gives up after times + 1 and rethrows the last error`; `failureOf().attempt === 3`.
- P3 `retry.when false stops immediately`.
- P4 `delay number waits on the clock`: depois da falha, `pending === 1`; `advance(199)` não roda; `advance(1)` roda a 2ª tentativa.
- P5 `delay function receives the failed attempt` (1, 2) e o atraso usado sai em `node:retry.delay`.
- P6 `no retry after external abort`: abort durante a tentativa → uma tentativa só.
- P7 `abort during retry delay rejects with the reason and cancels the sleep` (`pending === 0`).
- P8 `timeout rejects with StepTimeout without waiting for the step`: passo nunca resolve; `advance(2000)` → rejeita; `status timeout`.
- P9 `timeout aborts ctx.signal with the StepTimeout as reason`.
- P10 `timeout timer is cancelled when the step finishes first` (`pending === 0`).
- P11 `timeout counts as a failed attempt and is retried`: `{ retry: { times: 1 }, timeout: 100 }`, 1ª tentativa trava, 2ª resolve.
- P12 `late result of a timed-out attempt is discarded`, e uma rejeição tardia do passo não vira rejeição sem tratamento. Detecção no teste: `(globalThis as any).process?.on("unhandledRejection", spy)` (global do Bun, sem import `node:`), removido no `afterEach`; depois de `tick()`, `spy` não foi chamado.
- P13 `step(pipe, { retry }) restarts the nested pipe with clean state`: o 1º filho conta execuções e vê `s` sem a chave do 2º filho em cada tentativa; o 2º filho falha na 1ª tentativa.
- P14 `policyOf caches per options object and returns undefined without retry/timeout`.

### `parallel.test.ts`
- Q1 `branches enter the state and the stage output is the branches object`.
- Q2 `keys follow declaration order, not completion order` (`Object.keys` com o 2º resolvendo antes).
- Q3 `branches receive the state before the parallel` (um ramo não vê a chave do irmão mesmo se o irmão terminou antes).
- Q4 `all branches start together without concurrency` (contador de iniciados com promessas manuais).
- Q5 `concurrency 2 runs at most two at a time, in declaration order`: 4 ramos, ordem de início `a, b`, depois `c` quando um termina, depois `d`.
- Q6 `a failing branch rejects with its original error immediately` (sem esperar irmão que ignora o sinal).
- Q7 `siblings see their ctx.signal aborted with the branch error as reason`.
- Q8 `late sibling results are discarded` e não há rejeição sem tratamento.
- Q9 `queued branches never start after a failure` e recebem `node:end skipped`.
- Q10 `running siblings get node:end aborted; their events stop after that` (sink de teste: nenhum evento do irmão depois do `aborted`, nenhum evento depois do `run:end`).
- Q11 `external abort propagates to branches` → `run:end aborted`.
- Q12 `branch can be a mounted pipe and a step with retry`; `failureOf` de falha num ramo aninhado dá o caminho `profile/raw`.

### `run.test.ts` — ganchos (seção `describe("internal hooks")`)
- H1 `emits run:start, node:start/end and run:end in order` (lista de `types()` exata para `user → parallel(profile, orders) → payment strategy → receipt`).
- H2 `node:start carries the raw state and node:end the raw output in values` (sink de teste; o executor não redige).
- H3 `node:end error carries the error and status`; `run:end` com `status "error"` e `error`.
- H4 `strategy emits node:choice and skipped for the other cases, before the chosen case runs`.
- H5 `when false emits start and end skipped`.
- H6 `retry emits node:start per attempt, node:retry between, one node:end with the final attempt`.
- H7 `durations come from the injected clock` (manual: `advance(30)` dentro de um passo → `duration 30`).
- H8 `sink receives the compiled node as third argument` (e o nó trocado quando há `replace`).
- H9 `no sink: no event objects are built`: `clock.now` contado = 0 (proxy).
- H10 `replace swaps a node by path and keeps its path` (inclusive um caminho aninhado `profile/raw` e um caso `payment:card`).
- H11 `replace with unknown path rejects before run:start`.
- H12 `startAt begins at the given top-level step with the given state`; os passos anteriores não rodam; o objeto de estado passado não é mutado.
- H13 `startAt on a parallel branch runs the whole group`; `startAt` aninhado (`profile/raw`) rejeita com `TypeError`.
- H14 `gate is awaited before each node, after replace and restore`: gate com promessa manual segura o 2º passo; liberar continua; o gate não é chamado para nós `restored` nem casos `skipped`.
- H15 `trail lists ended nodes in order with status, duration, attempts and choice`; `ctx.trail` é o array vivo.
- H16 `trail stays empty when nobody observes and no function declares ctx` (pelo `ctx` compartilhado lido via parâmetro resto: `EMPTY_TRAIL`).

### `run.test.ts` — ganchos 0.2 (`describe("restore and checkpoint")`)
- K1 `restored nodes are skipped with node:end restored and their value enters the state` (função do passo restaurado nunca chamada).
- K2 `restored works at nested paths` (`profile/raw` restaurado, `profile/profile` roda).
- K3 `partially completed parallel keeps restored branches and reruns the others`; ramos restaurados não ocupam vaga de `concurrency`.
- K4 `resumed flag goes to run:start`.
- K5 `checkpoint is called after each completed node with at = path and the outputs so far`, inclusive caminhos aninhados e ramos, e **não** para grupo, raiz, casos, `restored`, `skipped` de caso.
- K6 `checkpoint is awaited before the next node` (promessa manual segura o passo seguinte).
- K7 `checkpoint calls are serialized across parallel branches` (dois ramos terminam no mesmo tick; a 2ª chamada só começa depois que a 1ª resolve; `outputs` não muda durante uma chamada pendente).
- K8 `checkpoint that throws stops the run with the original error; failureOf phase "snapshot", path of the completed node, snapshot = previous`.
- K9 `step failure carries the last snapshot in failureOf` (valor devolvido pelo checkpoint simulado).
- K10 `retry of step(pipe) ignores restored children on attempt 2 and clears their outputs`.

### `run-sync.test.ts`
- S1 `run returns the value directly, not a Promise` (`expect(r).not.toBeInstanceOf(Promise)`).
- S2 `accumulates state, nested pipe with ctx.parent, strategy, when` (mesmos cenários de R1, R8, R12, R18).
- S3 `parallel branches run in declaration order` (registro de ordem) e as chaves seguem a declaração.
- S4 `failing branch stops the remaining branches` (`skipped`).
- S5 `retry is immediate and ignores delay`; `node:retry.delay === 0`; `clock.sleep` nunca chamado.
- S6 `signal is checked between nodes only`: o passo aborta o controlador e termina; o seguinte não roda; `phase "abort"`.
- S7 `step returning a Promise throws SyncViolation "promise"`, a promessa rejeitada não vira rejeição sem tratamento, `failureOf().phase === "step"`.
- S8 `predicate/selector/select returning a Promise throws SyncViolation`.
- S9 `node with timeout (via replace) throws SyncViolation "timeout"`.
- S10 `async node reached by executeSync throws SyncViolation "async-node"` (via `replace` com pipe assíncrono).
- S11 `checkpoint returning a Promise throws SyncViolation with phase "snapshot"`.
- S12 `same events as the async executor for a common pipe`: o mesmo pipe declarado com `pipe` e `pipe.sync` (sem timeout, ramos com `concurrency: 1` no assíncrono), listas `types()` iguais.
- S13 `original error rethrown and failureOf` (R4/R5 no síncrono).
- S14 `sync pipe mounted in an async pipe runs inside execute`, com ramos em ordem (limite 1).
- S15 `restored, startAt, replace and gate work in executeSync` (gate síncrono; gate que devolve `Promise` → `SyncViolation`).
- S16 `throw "text" in sync rejects with the string`.

### Testes de tipo
A Parte 2 quase não tem tipos próprios; os testes de tipo da API ficam em `src/types.test.ts` (Parte 1). Aqui só: E6, e em `run-sync.test.ts` um `const n: number = syncPipe.run(1)` (falha em `bun check` se a Parte 1 tipar errado — serve de aviso cruzado, não de dono).

---

## 6. Riscos e decisões em aberto

1. **Semântica de `retry.times`.** "Tentativas extras" (`times: 3` = até 4 execuções) ou "total"? **Recomendação:** tentativas extras, como `p-retry`; `describe().policy.retry` mostra `times`. Precisa estar igual na Parte 1 (`describe`) e na Parte 3 (README, monitor). Pedido 7.4.
2. **Eventos por tentativa.** `node:start` por tentativa e um só `node:end` (escolha deste plano) contra start/end por tentativa. **Recomendação:** a escolha deste plano: `attempt` em `node:start` passa a significar algo e o otel tem um span por nó. Pedido 7.4.
3. **Rejeitar o paralelo sem esperar irmãos que ignoram o sinal.** Funções que ignoram `ctx.signal` seguem rodando depois do `run` rejeitar. **Recomendação:** aceitar (é o que o plano mestre pede: "descarta resultados tardios") e documentar no README que efeitos de ramos cancelados podem acontecer depois da rejeição.
4. **`ctx` compartilhado no caminho rápido.** Quem guarda o `ctx` de uma função sem segundo parâmetro (por `arguments`/resto) vê `path` mudar depois. **Recomendação:** aceitar e documentar ("`ctx` is valid during the call; declare the parameter to keep it"); a alternativa custa um objeto por nó.
5. **`trail` decidido por `fn.length`.** Funções com parâmetro resto não ligam o registro. **Recomendação:** aceitar e documentar; quem precisa de `trail` declara `(s, ctx)`.
6. **`Date.now` como `now` padrão** (não monotônico). **Recomendação:** manter, porque `at` dos eventos precisa ser hora de parede e há um só `now`; durações negativas por ajuste de relógio são raras. Alternativa futura: `Clock` com `monotonic?()`.
7. **Abort externo durante o paralelo não interrompe ramos que ignoram o sinal.** Coerente com a sequência. **Recomendação:** manter.
8. **Mudança de forma do `Checkpoint`.** Se o pedido 7.2 for negado, `failureOf().snapshot` não pode ser preenchido pelo executor e a Parte 4 precisa de outro canal. **Recomendação:** aceitar 7.2 (muda só o tipo de retorno).
9. **`compileNode` e `compiledOf` ausentes do contrato.** Sem `compileNode`, `replace` não funciona com valores declarativos (`step(...)`, pipe). **Recomendação:** aceitar 7.3; fallback sem ele: `replace` aceita só funções (o executor monta `{ ...original, fn, target: undefined, options: undefined }`).
10. **Teste de rejeição sem tratamento (P12, Q8)** depende de `globalThis.process?.on("unhandledRejection")` em Bun. **Recomendação:** usar esse ouvinte só nos testes, por `globalThis`, sem `import` de `node:`; se ficar instável, trocar por inspeção de que todo `.then` interno tem ramo de rejeição (revisão de código).
11. **`node:start` de pipe com `select` captura o estado do pai, não a entrada selecionada.** Avaliar o `select` antes do `node:start` faria uma falha de `select` acontecer antes do nó começar. **Recomendação:** manter (start → select dentro do corpo), e a entrada selecionada aparece no `node:start` do primeiro filho como `state.input`.
12. **Desempenho de `async` por nível.** Um pipe muito aninhado cria uma `Promise` por nível. **Recomendação:** aceitar; o passo 13 mede. Se ficar acima da meta, trocar `runSequence` por versão "talvez assíncrona" (devolve valor quando tudo é síncrono) — decisão adiada.

---

## 7. Mudanças que a parte precisa na seção de contratos

**7.1 Semântica de `Clock.sleep` (sem mudar a forma).** Acrescentar à seção "Tipos públicos", junto de `Clock`:
> `sleep(ms, signal)` must reject with `signal.reason` when the signal aborts (immediately if already aborted) and must release its timer; it resolves with `undefined` when the time elapses.

Motivo: o timeout cancela o próprio temporizador abortando o sinal passado a `sleep`, e a espera do retry precisa parar no abort. Um relógio que resolvesse no abort seria lido como "prazo vencido". A interface basta com essa regra; nenhum método novo.

**7.2 `Internal.checkpoint` devolve o retrato, e `Checkpoint.at` fica definido.** Forma proposta:
```ts
checkpoint?: (point: Checkpoint) => unknown | Promise<unknown>;   // antes: void | Promise<void>
interface Checkpoint { runId: string; pipe: CompiledPipe; input: unknown; at: string; outputs: ReadonlyMap<string, unknown>; trail: readonly TrailEntry[] }
// at: path of the node that has just completed (any level). outputs: live map, copy before awaiting.
```
Motivo: `failureOf(error).snapshot` precisa do último retrato, e só a Parte 4 o monta; devolvê-lo pelo próprio checkpoint é o canal mais simples (o executor guarda o último valor e o anexa na falha). `at: string | null` era ambíguo (próximo passo ou recém-concluído?); a Parte 4 deriva o `at` do `Snapshot` (próximo passo do nível raiz) a partir de `pipe.root`. Também: checkpoints são serializados e não são chamados para nós `restored`/`skipped`, grupo, raiz, casos de strategy e alvos.

**7.3 Duas funções da Parte 1 em `src/compile.ts`:**
```ts
export function compileNode(value: unknown, at: { name: string; path: string; mode: Mode }): CompiledNode; // aplica as mesmas validações da declaração
export function compiledOf(pipe: Pipe<any, any, any, any, any>): CompiledPipe;                          // internal: CompiledPipe de um Pipe declarado
```
Motivo: `options.replace` recebe valores de declaração (função, `step(...)`, pipe) e o executor precisa compilá-los no caminho do original; os testes desta parte e o walker/resume das Partes 3 e 4 precisam do `CompiledPipe` de um `Pipe`.

**7.4 Semântica de eventos e de retry, para a tabela de Monitoramento:**
- `retry.times` = tentativas extras (total = `times + 1`).
- `node:start` é emitido a cada tentativa, com `attempt` 1, 2, …; `node:retry.attempt` é a tentativa que falhou; há um só `node:end` por nó, com a tentativa final e a duração desde a primeira tentativa.
- `skipped` e `restored` saem só como `node:end`, com `attempt: 0` e `duration: 0`, sem `node:start` — exceto `when` falso, que tem `node:start` e `node:end` `skipped`.
- Casos não escolhidos de strategy recebem `node:end skipped` (sem descendentes) antes do caso escolhido rodar; ramos que não chegaram a começar num paralelo falho recebem `node:end skipped`.
- Quando um escopo é cancelado (timeout ou irmão que falhou), os nós ativos dele recebem `node:end aborted` no momento do cancelamento, do mais fundo para o mais raso, e nada mais desse escopo é emitido, nem depois do `run:end`.
- O alvo de `when` e de `step(alvo)` não tem eventos próprios; os filhos de um pipe-alvo têm.
- `sink.emit` recebe sempre o `CompiledNode` (já trocado por `replace`) como terceiro argumento nos eventos `node:*`.

Motivo: as Partes 3 (monitor, render) e 4 (otel) dependem dessas regras e estão sendo planejadas sem ver este arquivo.

**7.5 (opcional) Nome do pipe em nós aninhados.** Acrescentar `pipe?: string` a `CompiledNode` de `kind: "pipe"` (nome da definição, ex. `"enrich"`), para `ctx.pipe` dar o pipe mais interno. Sem isso, `ctx.pipe` é o nome do pipe raiz da execução (comportamento padrão deste plano).

**7.6 Arquivos e exports.** Registrar `src/frame.ts` (e `src/frame.test.ts`) como da Parte 2 na tabela de donos. `src/errors.ts` exporta também `UnmatchedCase`, `SyncViolation`, `FailureInfo` e `FailurePhase`; `src/clock.ts` exporta `systemClock`, `manualClock` e `ManualClock`, e `esteira/testing` (Parte 3) reexporta `manualClock` em vez de ter outro relógio manual. `startAt.path` aceita só passos do nível raiz; um ramo de paralelo começa o grupo inteiro.

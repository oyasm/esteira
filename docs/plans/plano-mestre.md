# Esteira — pipes de records tipados, com estado, strategy e restauração

Plano mestre. Os planos detalhados de cada parte ficam em `docs/plans/parte-N-<nome>.md` no repositório da Esteira; em caso de conflito, vale este arquivo.

## Contexto

O objetivo é uma esteira em que a pessoa **sabe tudo o que acontece dentro dela**: quais passos existem, quais já passaram, em qual está, por qual ramo foi, o que cada um recebeu e devolveu, e de onde retomar.

- Cada passo é uma **chave de record**; a chave é o nome do passo, a chave no estado e o identificador no monitor.
- As funções recebem o **estado acumulado e tipado** de todos os passos anteriores.
- **Strategy nativa** escolhe o ramo por chave.
- **Restauração**: retomar uma execução a partir de um retrato, e ver o estado do pipe pai.
- Captura de valores **opcional, com redação**.

A Esteira vai servir, mais tarde, de núcleo de processamento do Afora (`/Users/hoy/dev/afora`): o caminho de execução e rodar várias coisas ao mesmo tempo num só processo. O parse de propriedades e blueprints do Afora fica fora da Esteira.

Achado da exploração: o Afora não tem um `pipe` genérico. O parente mais próximo são os `steps` dos casos de uso (`afora/src/core/use-case/steps/run.ts:85-215`), que acumulam um escopo nomeado tipado por dobra recursiva (`check.interface.ts:520-552`). A Esteira é a versão geral disso, com funções.

## Restrições do projeto

- **Privado:** sem publicação no npm e sem push para remoto. `package.json` com `"private": true`.
- **Afora intocado:** nada muda em `/Users/hoy/dev/afora`. Pode-se ler de lá para copiar configuração e padrões.
- **Integração futura com o Afora:** fica numa branch dele, com a Esteira ligada por caminho local, porque o Afora publicado não pode depender de pacote privado.
- **Commits:** locais, no repositório da Esteira, um por parte concluída e verificada, em conventional commits.
- **Idioma:** código, README e documentação em inglês. Os planos ficam em português.

## Onde fica

`/Users/hoy/dev/esteira`, com `git init` próprio.

Ferramentas copiadas do Afora: Bun 1.4.4 (`afora/mise.toml`), flags estritas de `afora/tsconfig.json` (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `moduleResolution: bundler`), TypeScript ^7.0.2, Biome com tabs e aspas duplas (`afora/biome.json`), `bunfig.toml` com `[test] root = "src"`, testes `*.test.ts` ao lado do código, ESM, zero dependências de runtime, sem imports `node:`. Scripts: `bun test`, `bun check` (tipos), `bun run lint`, `bun run build`.

## Versões

| Versão | Conteúdo |
| --- | --- |
| **0.1** | Núcleo (estado acumulado por nome, pipe aninhado com `ctx.parent`, `strategy` e `when`), paralelo com limite de concorrência, modo síncrono, eventos, captura com redação, `monitor()` em memória, retry e timeout, `esteira/testing` e `renderTree` |
| **0.2** | Retratos, `resume` e `toMermaid` |
| **0.3** | Definição por JSON |
| **Depois** | `packages/otel` |

As quatro entram na mesma execução; a versão indica a ordem e o que cada entrada do CHANGELOG cobre.

## API pública

```ts
import { monitor, pipe } from "esteira";

const enrich = pipe<User, Profile, { user: User }>("enrich")(   // 3º genérico: estado exigido do pai
	{ raw: (s, ctx) => fetchProfile(s.input.id, ctx.parent.user.tenant) },
	{ profile: (s) => normalize(s.raw) },
);

const pay = pipe<Order, Payment>("pay")(
	{ auth: authorize },
	{ capture: capturePayment },
);

const checkout = pipe<Input, Receipt>("checkout")(
	{ user: (s) => findUser(s.input.userId) },
	{ parallel: { profile: { pipe: enrich, from: (s) => s.user }, orders: fetchOrders }, concurrency: 2 },
	{ review: { when: (s) => s.profile.score < 50, then: awaitReview } },      // Review | undefined
	{ payment: { strategy: (s) => s.orders.method, cases: {                    // exaustivo sobre o tipo da chave
		pix: payPix,
		card: { run: { pipe: pay, from: (s) => s.orders }, retry: { times: 3, delay: 200 }, timeout: 2_000 },
	} } },
	{ receipt: (s) => build(s.user, s.payment) },
);

const live = monitor();
const receipt = await checkout.run(input, {
	observers: [live],
	signal,
	capture: { redact: (value, info) => mask(value) },   // opcional
	onSnapshot: (snapshot) => save(snapshot),            // opcional, 0.2
});
```

> A forma dos nós é a da seção "Reconciliação > Forma de declarar". Os trechos abaixo que ainda escrevem `step(...)`, `when(...)`, `strategy(...)`, `parallel(...)` e `.from(...)` descrevem o comportamento; a sintaxe é a literal.

- **Estágio:** cada argumento é um record com **exatamente uma chave** (um passo nomeado) ou um `parallel({...})`. Record com mais de uma chave é erro de tipo e erro na declaração.
- **Valor de uma chave:** função `(s, ctx)`, `step(alvo, options)`, `strategy(...)`, `when(...)`, ou um pipe.
- **Estado `s`:** `{ input: Entry }` mais uma chave por passo já concluído. `input` é nome reservado.
- **Saída do pipe:** o valor do último estágio (o objeto de ramos, se for um `parallel`), restrito a `Output`.
- **Chave repetida:** erro de tipo e erro na declaração.
- **`step(alvo, options)`:** só política; o nome vem da chave. O alvo é uma função **ou um pipe** (também `pipe.from(...)`). Opções: `retry`, `timeout`, `capture`, e na 0.2 `encode`, `decode` e `snapshot`.
- **Refazer um trecho:** agrupar os passos num pipe aninhado e envolvê-lo em `step(pipe, { retry })`. Cada tentativa roda o pipe aninhado do início, com estado interno limpo.
- **Erros:** o original sobe sem embrulho, para `instanceof` valer (as exceções do Afora dependem disso, `afora/src/core/exception/exception.ts:74-133`). `failureOf(error)` devolve `{ pipe, path, attempt, phase, snapshot? }`.

### Paralelo

- `parallel(ramos, { concurrency? })` ocupa a posição de um estágio. Cada chave de `ramos` vira um passo nomeado e entra no estado; os ramos recebem o estado de antes do paralelo.
- Motivo da forma explícita: o record de várias chaves se confundia com um erro de digitação, e não tinha onde receber opções.
- **`concurrency`:** quantos ramos rodam ao mesmo tempo; os demais esperam, em ordem de declaração. Sem a opção, todos começam juntos.
- É **concorrência de I/O** num só thread. Paralelismo de CPU com workers fica fora.
- Um ramo que falha cancela os irmãos em andamento e impede os que ainda não começaram.

### Strategy

- `strategy(selector, cases, { otherwise? })`. O seletor devolve uma chave; `cases` precisa cobrir toda a união do tipo devolvido. Se o tipo for `string` aberto, `otherwise` é obrigatório.
- Cada caso aceita o mesmo que um valor de record, inclusive um pipe.
- O tipo da chave no estado é a união das saídas dos casos.
- `when(predicate, node)` é o caso booleano: saída `T | undefined`, nó marcado `skipped` quando não roda.
- O ramo escolhido sai no evento `node:choice` e fica no monitor; os outros casos ficam `skipped`. `describe()` lista todos os casos.

### Pipe aninhado e contexto do pai

- `sub.from((s) => entrada)` monta um pipe dentro de outro. Sem `.from`, o pipe é aceito direto se a entrada dele aceitar o estado inteiro.
- O terceiro genérico declara o estado que o pipe exige do pai; dentro dele, `ctx.parent` tem esse tipo. No ponto de montagem, o estado do pai precisa ser atribuível a ele, senão não compila.
- Rodar sozinho um pipe que exige pai pede `run(input, { parent })`, útil em teste.

### Modo síncrono

`pipe.sync<Entry, Output>(nome)(...)`: mesma declaração, mesmo `describe()`, mesmos eventos e monitor; `run` devolve `Output` direto.

- Passo que devolve `Promise` num pipe síncrono é erro de tipo.
- Pipe síncrono pode ser montado num assíncrono; o contrário é erro de tipo.
- Executor próprio: um laço sem `Promise`.
- O que o modo síncrono **não tem**:
  - `timeout` (erro de tipo e de declaração);
  - espera entre tentativas: o retry é imediato, `delay` não é aceito;
  - paralelo real: os ramos de `parallel` rodam em ordem de declaração e `concurrency` não é aceito;
  - cancelamento no meio de um passo: o `signal` só é conferido entre nós;
  - `onSnapshot` assíncrono: precisa ser síncrono.
- Sem modo que acumula erros: o primeiro erro encerra a execução, como no assíncrono.

### `ctx`

`{ signal, attempt, path, runId, pipe, parent, trail }`. `trail` é a lista, em ordem, dos nós já encerrados nesta execução (`path`, status, duração, tentativas).

## Restauração (0.2)

**Retrato**
- É dado puro: `{ pipe, version, runId, input, at, state, trail }`. `state` guarda a saída de cada nó concluído, por caminho, em todos os níveis.
- **O retrato contém valores em claro por padrão, mesmo com `capture` desligado.** `capture` governa só os eventos.
- **Codec por passo:** `step(fn, { encode, decode })` converte a saída para dado puro e de volta. Sem codec, o valor é guardado como está. O tipo `Snapshot` reflete a forma codificada. Motivo: `Date`, `Map` e instâncias de classe não sobrevivem à serialização; o `encode` também serve para mascarar ou remover campos sensíveis.
- **Fora do retrato:** `step(fn, { snapshot: false })` deixa o passo fora do retrato e o obriga a rodar de novo na retomada.
- Guardar o retrato (arquivo, banco) fica com quem usa. Adaptadores de armazenamento ficam fora.

**`onSnapshot`**
- É chamado a cada passo concluído e **aguardado antes do próximo passo**.
- A garantia é **"pelo menos uma vez"**: se o processo cair depois do efeito de um passo e antes de o retrato ser guardado, o passo roda de novo na retomada. Passos com efeito precisam ser idempotentes.
- **Se `onSnapshot` lançar:** a execução para antes do próximo passo e rejeita com o erro lançado, sem embrulho. `failureOf(error)` devolve `phase: "snapshot"` e o caminho do passo recém-concluído. Seguir sem retrato durável quebraria a garantia.
- Numa falha de passo, o último retrato vem em `failureOf(error).snapshot`.

**`resume`**
- `checkout.resume(snapshot, options)` aplica `decode` aos valores, monta o estado, pula os nós concluídos (evento `node:end` com status `restored`) e segue do ponto `at`.
- Num paralelo interrompido, os ramos concluídos são mantidos e os outros rodam de novo.
- `version` é um hash da estrutura de `describe()`. Se o pipe mudou, `resume` lança `SnapshotMismatch`.
- **Limite:** o hash vem da estrutura (nomes, tipos, caminhos, casos). Mudar o corpo de uma função sem mudar a estrutura não é detectado.

**Ver o contexto do pai:** `ctx.parent`, descrito acima (0.1).

## Utilitários de teste (0.1), em `esteira/testing`

Devolvem dados puros, sem matchers próprios, para funcionar em `bun:test`, vitest e jest.

- **`walker(pipe, input, options)`:** `next()` roda um passo e devolve `{ path, output, state }`; `until(path)` roda até entrar no passo; expõe `state` e `trail`.
- **`pipe.runFrom(path, state, options)`:** começa de um passo, com `state` tipado por `StateAt`. Diferente de `resume`: não usa retrato, não confere `version` e não aplica codec.
- **`run(input, { replace: { [path]: nó } })`:** troca nós por caminho, com caminhos tipados.
- **`clock` injetável** nas opções de `run`, para testar retry e timeout sem espera real. `esteira/testing` exporta um relógio manual.

## Visualização

Funções puras, sem dependências.

- **0.1, `renderTree(describe, estadoDoMonitor?)`:** devolve a árvore em texto. Com o estado do monitor, mostra status, caso escolhido, tentativas e duração.
- **0.2, `toMermaid(describe, estadoDoMonitor?)`:** devolve o diagrama, com status quando há execução.
- Painel web fica fora.

## Definição por JSON (0.3)

- **`pipe.fromJSON(spec, registry)`:** o spec referencia funções registradas por nome; o seletor de `strategy` e o predicado de `when` são um caminho no estado (`"$orders.method"`). Sem linguagem de expressões.
- **`toJSON()`:** devolve o spec quando todos os nós são referências registradas; senão marca o nó como opaco.
- **Validação na carga:** nome não registrado, caminho inexistente, chave repetida.
- **Intenção:** os `steps` do Afora compilam para um spec da Esteira; o JSON da Esteira não substitui o `afora.json`.
- **Um pipe vindo de JSON não tem tipos estáticos** (estado `unknown`); documentar.

Forma de referência do spec, a detalhar na Parte 4:

```json
{ "name": "checkout", "mode": "async", "stages": [
	{ "user": { "use": "findUser" } },
	{ "parallel": { "profile": { "pipe": "enrich", "from": "$user" }, "orders": { "use": "fetchOrders" } }, "concurrency": 2 },
	{ "review": { "when": "$profile.flagged", "then": { "use": "awaitReview" } } },
	{ "payment": { "strategy": "$orders.method", "cases": { "pix": { "use": "payPix" }, "card": { "use": "payCard", "retry": { "times": 3, "delay": 200 }, "timeout": 2000 } } } }
] }
```

## Tipos

- Overloads de 1 a 12 estágios. Cada genérico é restrito pelo estado acumulado dos anteriores, e é essa restrição que dá o tipo de `s` às lambdas inline:

```ts
<R1 extends Stage<S0, P>, R2 extends Stage<S0 & Added<R1>, P>, R3 extends Stage<S0 & Added<R1> & Added<R2>, P, Output>>(r1: R1, r2: R2, r3: R3): Pipe<Entry, Output, P, [R1, R2, R3]>
```

- `Added<R>` mapeia cada chave para a saída do seu nó: função (com `Awaited`), `step`, pipe, `strategy` (união dos casos), `when` (`T | undefined`), e todas as chaves de um `parallel`.
- "Quais passos já passaram", por tipo: `StateOf` (estado completo), `StateAt<P, "payment">` (estado ao entrar no passo), `Snapshot<P>` (união discriminada por `at`, com valores na forma codificada), `StepsOf<P>` (união dos nomes).
- Acima de 12 estágios, a saída é aninhar pipes.

**Risco a validar primeiro (Parte 1):** a inferência do `s` em lambda inline a partir da restrição do genérico, e o custo de checagem com 12 estágios. Se não fechar, a alternativa é o encadeamento (`.step("nome", fn)`), e a execução para para decisão.

## Execução

- A declaração compila os estágios numa árvore com **caminhos por nome**: `user`, `profile`, `profile/raw`, `payment:card`, `payment:card/auth`. Inserir um passo não muda o caminho dos outros.
- Sequência: um laço que aguarda cada estágio. Sem observadores, política, captura e retrato, o caminho não cria objetos por nó além da entrada no estado.
- Paralelo: `AbortController` filho; no primeiro erro aborta os irmãos, marca-os `aborted`, descarta resultados tardios e rejeita com o erro do ramo.
- Timeout aborta o sinal do nó e lança `StepTimeout`. Retry: `{ times, delay, when? }`; não tenta de novo em abort.
- O `signal` de `run` interrompe entre nós e chega a cada função em `ctx.signal`.

## Monitoramento

| Evento | Quando |
| --- | --- |
| `run:start` / `run:end` | início e fim, com status final; `run:start` indica se é retomada |
| `node:start` / `node:end` | status `ok`, `error`, `aborted`, `timeout`, `skipped`, `restored`; com duração |
| `node:retry` | uma tentativa falhou e outra vai começar |
| `node:choice` | uma strategy escolheu um caso |

- **Valores:** por padrão, nenhum evento leva entrada ou saída (mesma regra de `afora/src/core/tracing/tracing.ts:6-12`). Com `capture` ligado na execução, `node:start` leva a entrada e `node:end` a saída, depois de passar por `redact`. Um passo pode desligar com `step(fn, { capture: false })`.
- Um observador que lança não quebra a execução.
- **`monitor()`:** `runs()`, `get(runId)` (árvore com status, caso escolhido, tentativas, duração e valores capturados de cada nó), `current(runId)`, o erro com o nó onde ocorreu, `subscribe(fn)`. Guarda as últimas N execuções (padrão 100). O monitor é ele mesmo um observador.
- **`pipe.describe()`:** árvore estática com nome, tipo, caminho, casos de strategy e política, sem executar.
- **`packages/otel`** (`esteira-otel`, peer de `@opentelemetry/api`): `otelObserver(tracer?)`, um span por nó com o pai explícito, no padrão de `afora/packages/otel/src/index.ts:54-74`. Atributos `esteira.pipe`, `esteira.path`, `esteira.kind`, `esteira.attempt`, `esteira.outcome`, `esteira.choice` e o nome do erro. **Nunca** exporta valores, mesmo com `capture` ligado.

## Contratos compartilhados

O que as quatro partes precisam ter em comum para serem planejadas em separado. Uma parte que precise mudar algo daqui registra o pedido no seu plano; o coordenador reconcilia e atualiza esta seção.

### Partes

| Parte | Escopo |
| --- | --- |
| **1. Declaração e tipos** | Esqueleto e ferramentas, `types.ts`, `pipe()` e `pipe.sync()` com os overloads, `step`, `strategy`, `when`, `parallel`, `compile`, `describe()`, testes de tipo e a prova de inferência e custo |
| **2. Execução** | Executor assíncrono e síncrono, estado acumulado, aninhado com `ctx.parent`, strategy em execução, paralelo com cancelamento e limite, retry, timeout, relógio, cancelamento externo, erros e `failureOf`, e os ganchos internos |
| **3. Observação e testes** | Eventos, captura com redação, `monitor()`, `renderTree`, `toMermaid`, `esteira/testing`, exemplo ao vivo, README |
| **4. Persistência e interoperabilidade** | Retratos, codec, `resume`, `SnapshotMismatch`, definição por JSON com registro e validação, `packages/otel` |

### Tipos públicos (todos em `src/types.ts`, dono: Parte 1)

```ts
type Mode = "async" | "sync";
type NodeKind = "pipe" | "step" | "parallel" | "strategy" | "when";
type NodeStatus = "pending" | "running" | "ok" | "error" | "aborted" | "timeout" | "skipped" | "restored";

interface Pipe<Entry, Output, Parent, Stages, M extends Mode> {
	readonly name: string;
	readonly mode: M;
	run(input: Entry, options?: RunOptions<this>): M extends "sync" ? Output : Promise<Output>;
	runFrom<K extends StepsOf<this>>(path: K, state: StateAt<this, K>, options?: RunOptions<this>): /* como run */;
	resume(snapshot: Snapshot<this>, options?: RunOptions<this>): /* como run */;   // 0.2
	from<S>(select: (state: S) => Entry): Mounted<S, Output, Parent, M>;
	describe(): Description;
	toJSON(): PipeSpec;                                                              // 0.3
}

type Stage<State, Parent, Out = unknown> = /* record de uma chave | Parallel */;
type Added<R> = /* chaves e saídas que o estágio R acrescenta ao estado */;
type StateOf<P> = /* { input } & todas as chaves */;
type StateAt<P, K> = /* estado ao entrar no passo K */;
type StepsOf<P> = /* união dos nomes de passo do nível do pipe */;
type PathsOf<P> = /* união dos caminhos, inclusive aninhados, quando deriváveis; senão string */;
type Snapshot<P> = /* união discriminada por at; valores na forma codificada */;

interface Context<Parent> {
	signal: AbortSignal; attempt: number; path: string; runId: string; pipe: string;
	parent: Parent; trail: readonly TrailEntry[];
}
interface TrailEntry { path: string; status: NodeStatus; duration: number; attempts: number; choice?: string }

interface StepOptions<Out, Encoded = Out> {
	retry?: { times: number; delay?: number | ((attempt: number) => number); when?: (error: unknown) => boolean };
	timeout?: number;
	capture?: false | Redact;
	encode?: (value: Out) => Encoded; decode?: (data: Encoded) => Out;   // 0.2
	snapshot?: false;                                                    // 0.2
}

interface RunOptions<P> {
	observers?: readonly Observer[];
	signal?: AbortSignal;
	parent?: /* Parent de P */;
	capture?: true | { redact?: Redact };
	replace?: Partial<Record<PathsOf<P>, /* nó */>>;
	clock?: Clock;
	runId?: string;
	onSnapshot?: (snapshot: Snapshot<P>) => void | Promise<void>;   // 0.2; síncrono em pipe.sync
}
type Redact = (value: unknown, info: { path: string; side: "input" | "output" }) => unknown;
interface Clock { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> }
type Observer = (event: PipeEvent) => void;

type PipeEvent =
	| { type: "run:start"; runId: string; pipe: string; mode: Mode; resumed: boolean; at: number }
	| { type: "run:end"; runId: string; pipe: string; status: "ok" | "error" | "aborted"; duration: number; error?: unknown; at: number }
	| { type: "node:start"; runId: string; path: string; name: string; kind: NodeKind; attempt: number; at: number; input?: unknown }
	| { type: "node:retry"; runId: string; path: string; attempt: number; delay: number; error: unknown; at: number }
	| { type: "node:choice"; runId: string; path: string; choice: string; at: number }
	| { type: "node:end"; runId: string; path: string; status: NodeStatus; attempt: number; duration: number; at: number; output?: unknown; error?: unknown };
```

A codificação interna dos genéricos de `Pipe` (tupla de estágios ou record acumulado) é decisão da Parte 1; os nomes dos tipos auxiliares acima são fixos.

### Árvore compilada e caminhos (dono: Parte 1, `src/compile.ts`)

```ts
interface CompiledPipe { name: string; mode: Mode; root: CompiledNode; byPath: ReadonlyMap<string, CompiledNode>; describe(): Description }
interface CompiledNode {
	kind: NodeKind;
	name: string;            // a chave; no pipe raiz, o nome do pipe
	path: string;
	mode: Mode;
	fn?: (state: unknown, ctx: Context<unknown>) => unknown;      // kind "step" com função
	target?: CompiledNode;                                         // step(pipe, ...) e when(pred, nó)
	select?: (state: unknown) => unknown;                          // .from() de pipe montado
	selector?: (state: unknown, ctx: Context<unknown>) => string;  // strategy
	predicate?: (state: unknown, ctx: Context<unknown>) => boolean; // when
	cases?: Readonly<Record<string, CompiledNode>>; otherwise?: CompiledNode;
	stages?: readonly CompiledNode[];                              // filhos em ordem; num parallel, os ramos
	concurrency?: number;
	options?: StepOptions<unknown, unknown>;
	ref?: string;                                                  // nome no registro, quando veio de JSON (0.3)
}
interface Description { name: string; kind: NodeKind; path: string; mode: Mode; children: Description[]; cases?: string[]; policy?: { retry?: number; timeout?: number; concurrency?: number } }
```

Regras de caminho:
- Passo do pipe raiz: a chave (`user`). O nó raiz tem caminho `""`.
- Ramo de `parallel`: a própria chave (`profile`), porque as chaves são únicas no pipe. O nó do grupo tem caminho `(profile+orders)` e não entra no estado.
- Dentro de pipe aninhado: `pai/filho` (`profile/raw`).
- Caso de strategy: `passo:caso` (`payment:card`); o alvo de `when` usa o caminho do próprio passo.
- Nomes de passo não podem conter `/`, `:`, `+`, `(`, `)` nem começar com `$`; `input` é reservado. Erro na declaração.

### Ganchos internos do executor (dono: Parte 2)

```ts
// src/run.ts e src/run-sync.ts
function execute(pipe: CompiledPipe, input: unknown, options: RunOptions<any>, internal?: Internal): Promise<unknown>;
function executeSync(pipe: CompiledPipe, input: unknown, options: RunOptions<any>, internal?: Internal): unknown;

interface Internal {
	sink?: Sink;                                   // emissão de eventos
	startAt?: { path: string; state: Record<string, unknown> };          // runFrom: começar de um caminho com um estado dado
	restored?: ReadonlyMap<string, unknown>;       // resume: saídas já decodificadas, por caminho; nó presente é pulado como "restored"
	resumed?: boolean;
	gate?: (node: CompiledNode, state: unknown) => void | Promise<void>;  // antes de cada nó; o walker pausa aqui
	checkpoint?: (point: Checkpoint) => void | Promise<void>;             // ponto de retrato, aguardado antes do próximo nó
}
interface Sink { emit(event: PipeEvent, values?: { input?: unknown; output?: unknown }, node?: CompiledNode): void }
interface Checkpoint { runId: string; pipe: CompiledPipe; input: unknown; at: string | null; outputs: ReadonlyMap<string, unknown>; trail: readonly TrailEntry[] }
```

- **Emissão:** o executor chama `sink.emit` com os valores crus; quem redige e despacha com segurança é o `Sink` da Parte 3 (`createSink(observers, capture)` em `src/events.ts`). Sem `sink`, o executor não monta eventos.
- **Troca de nós:** `options.replace` é aplicado pelo executor ao resolver cada nó por caminho.
- **Relógio:** `options.clock`; o padrão vem de `src/clock.ts`. Todo `now`, espera de retry e timeout passam por ele.
- **Erros:** `src/errors.ts` expõe `StepTimeout`, `failureOf(error)` e `markFailure(error, info)` (uso interno; guarda a informação num `WeakMap`, sem tocar no erro).

### Ligação tardia (dono: Parte 1, `src/runtime.ts`)

As partes são implementadas em sequência, e `pipe.ts` não pode importar módulos que ainda não existem. `src/runtime.ts` guarda as implementações que os métodos do pipe chamam:

```ts
export const runtime: {
	execute?: typeof execute; executeSync?: typeof executeSync;   // instalados pela Parte 2
	createSink?: (observers, capture) => Sink | undefined;         // Parte 3
	createCheckpoint?: (pipe, options) => Internal["checkpoint"];  // Parte 4
	resume?: (pipe, snapshot, options) => unknown;                 // Parte 4
	toJSON?: (pipe) => PipeSpec; fromJSON?: (spec, registry) => unknown;   // Parte 4
};
```

Cada módulo dono se instala ao ser importado, e `src/index.ts` importa todos. Método sem implementação instalada lança erro claro.

### Dono de cada arquivo

| Arquivo | Dono |
| --- | --- |
| `package.json`, `src/index.ts`, `CHANGELOG.md` | Parte 1 cria; depois só o coordenador edita, com a lista de exports e dependências que cada parte devolve |
| `tsconfig.json`, `tsconfig.build.json`, `biome.json`, `bunfig.toml`, `mise.toml`, `.gitignore`, `LICENSE`, `scripts/build.ts` | Parte 1 |
| `src/types.ts`, `src/pipe.ts`, `src/nodes.ts` (`step`, `strategy`, `when`, `parallel`), `src/compile.ts`, `src/describe.ts`, `src/runtime.ts`, `src/types.test.ts`, `tests/type-perf/` | Parte 1 |
| `src/run.ts`, `src/run-sync.ts`, `src/parallel.ts`, `src/policy.ts`, `src/clock.ts`, `src/errors.ts` | Parte 2 |
| `src/events.ts`, `src/monitor.ts`, `src/render.ts`, `src/mermaid.ts`, `src/testing/`, `examples/`, `tests/vitest/`, `README.md` | Parte 3 |
| `src/snapshot.ts`, `src/resume.ts`, `src/version.ts`, `src/json.ts`, `packages/otel/` | Parte 4 |

Cada arquivo de teste `X.test.ts` pertence ao dono de `X.ts`. Uma parte que precise de arquivo novo o cria dentro do seu escopo e o declara no plano.

## Reconciliação dos planos das partes

Os quatro planos estão em `docs/plans/parte-N-*.md`. Onde um plano de parte divergir do que está aqui, vale esta seção. Os agentes de execução leem esta seção antes do plano da sua parte.

### Forma de declarar (decidida pelo usuário)

A prova dos tipos mostrou que a forma `pipe(nome)(r1, ..., r12)` só fecha quando **os nós são objetos literais**. Qualquer auxiliar chamado como função (`step(...)`, `when(...)`, `strategy(...)`, `parallel(...)`, `sub.from(...)`) faz `s` virar `unknown` do 2º estágio em diante. O usuário recusou o encadeamento `.step({...})` e aprovou a forma original com nós literais:

```ts
const checkout = pipe<Input, Receipt>("checkout")(
	{ user: (s) => findUser(s.input.userId) },
	{ parallel: { profile: { pipe: enrich, from: (s) => s.user }, orders: fetchOrders }, concurrency: 2 },
	{ review: { when: (s) => s.profile.score < 50, then: awaitReview } },
	{ payment: { strategy: (s) => s.orders.method, cases: {
		pix: payPix,
		card: { run: { pipe: pay, from: (s) => s.orders }, retry: { times: 3, delay: 200 }, timeout: 2_000 },
	} } },
	{ stamp: { run: (s) => new Date(), encode: (v: Date) => v.toISOString(), decode: (x: string) => new Date(x) } },
	{ receipt: (s) => build(s.user, s.payment) },
);
```

- **Nós:** função `(s, ctx)`; `{ run, retry?, timeout?, capture?, encode?, decode?, snapshot? }` (política; `run` é função ou pipe montado); `{ when, then }`; `{ strategy, cases, otherwise? }`; `{ pipe, from? }` (pipe montado); um pipe direto, se a entrada dele aceitar o estado. O estágio de paralelo é `{ parallel: { ramos }, concurrency? }`.
- **Não existem** as funções `step`, `when`, `strategy`, `parallel` nem o método `.from`. Onde o resto deste plano e os planos das partes escrevem `step(fn, opções)`, `when(p, nó)`, `strategy(sel, casos, { otherwise })`, `parallel(ramos, { concurrency })` e `sub.from(f)`, leia-se a forma literal correspondente. A árvore compilada, os caminhos, os eventos e os ganchos não mudam.
- **`encode`/`decode`** pedem o tipo anotado, ou o auxiliar `codec(encode, decode)` (`{ run, codec: codec(...) }`). É o único ponto sem inferência.
- **Limite de 12 estágios por chamada**; acima disso, continuar com `.pipe(...)` ou aninhar pipes. Um `parallel` e uma `strategy` contam como um estágio. Pipes vindos de JSON não têm limite.
- **Erro de saída final diferente de `Output`:** aparece na linha do último estágio. `run` exige `parent` quando o pipe declara `Parent`.
- **`parallel` é nome reservado** de passo também em TypeScript, porque `{ parallel: ... }` é o estágio de paralelo. Um nó literal é reconhecido pelas chaves `run`, `when`, `strategy` ou `pipe`.
- **A prova está no repositório:** `docs/plans/prova-tipos/` (`RELATORIO.md`, `prototype-variadic.ts`, `prototype-variadic.test-cases.ts`, `run.cjs`, `bench.cjs`). A Parte 1 parte desse protótipo. As duas regras que o fazem fechar (estado provisório `any` enquanto os estágios anteriores não foram inferidos, e validação em duas condicionais distributivas) não podem ser removidas; os tipos são sensíveis, e toda mudança repete os testes de tipo e de custo.
- **Limites de custo** (12 estágios mistos): até 60.000 instanciações checando a fonte e 35.000 como consumidor do `.d.ts`; até 0,5 s de checagem. Medido na prova: cerca de 51.000 e 26.500.
- **Reserva**, só se algum tipo ainda não provado (`PathsOf` com aninhamento, `Snapshot` com forma codificada, `replace`) não fechar: chamadas em sequência, `pipe("x")({ a })({ b })`. Não adotar sem parar e consultar o usuário.
- **Nota de 2026-11-30 (decisão nova, em 0.9):** o encadeamento recusado acima era `.step({...})`, nó a nó, e não inferia os auxiliares aninhados (a prova V4 mostrou `s` virando `unknown`). O `.pipe(...estágios)` aceito encadeia lotes de 1 a 12 estágios, com a mesma máquina de overloads da chamada `pipe(nome)(...)` (`Chain` sobre o estado base), então os nós continuam sendo objetos literais e a inferência de `s` não muda. O pipe encadeado é o pipe declarado plano numa chamada só (mesma versão, mesmos caminhos, snapshots intercambiáveis), e o Output passou a ser inferido quando `O` é omitido (`satisfies Pipe<E, O>` fixa o contrato). O relatório do gate está em `docs/plans/prova-encadeamento/RELATORIO.md`. O limite de 12 vale por chamada, não por pipe.

### Contratos resolvidos

- **Tipos dos ganchos:** `Internal`, `Sink`, `Checkpoint`, `Execute` e `ExecuteSync` são declarados em `src/runtime.ts` (Parte 1); a Parte 2 os importa. `runtime.ts` expõe `install`, `need` e `prepare`.
- **`compiledOf(pipe): CompiledPipe`** fica em `src/pipe.ts` (interno). **`compileNode(value, { name, path, mode }): CompiledNode`** fica em `src/compile.ts`, para o `replace`.
- **Checkpoint:** `interface Checkpoint { runId; pipe; input; completed: string; outputs; trail }`. `completed` é o caminho do nó recém-concluído; o campo `at` sai do `Checkpoint`. `Internal.checkpoint` devolve o retrato (`unknown | Promise<unknown>`); o executor guarda o último valor devolvido e o põe em `failureOf(error).snapshot`. Não há `last()`.
  - É chamado depois de cada passo nomeado concluído, em qualquer nível, inclusive ramos de paralelo e passos com `snapshot: false`; não é chamado para nós `restored` ou `skipped`, grupo, raiz, casos de strategy e alvos. As chamadas são enfileiradas, uma de cada vez.
  - `outputs` é o mapa vivo de tudo que entrou num estado, inclusive `undefined`; a Parte 4 copia antes de aguardar.
- **`Snapshot.at`:** nome do estágio do nível raiz de onde retomar, ou `null` quando terminou. Calculado pela Parte 4. O tipo `Snapshot<P>` discrimina por esse nome.
- **`Internal.choices`:** `ReadonlyMap<string, string>`, caminho de strategy → caso (o seletor não é chamado, `node:choice` é emitido) e caminho de `when` → `"then"`. É como o `resume` preserva o caso já escolhido. `Internal.restored` é lido por presença.
- **Marcação de falhas:** só o executor marca, no ponto de origem, e a última marca vence. Erro vindo do checkpoint (`onSnapshot` ou `encode`) é marcado pelo executor com `phase: "snapshot"` e `path` igual a `completed`, sem retry. A Parte 4 só marca o que acontece fora do executor (`decode` e validação no `resume`). Fases: `step`, `select`, `choice`, `snapshot`, `abort`.
- **Sink:** `createSink(observers, capture, pipe?: CompiledPipe)`. O evento `run:start` ganha `description?: Description`, preenchido pelo sink. O executor passa sempre os valores crus e o `CompiledNode` nos eventos `node:*`.
- **`gate`:** chamado antes do `node:start` de todo nó, menos a raiz, e aguardado no modo assíncrono.
- **Eventos:**
  - `node:start` sai a cada tentativa; `node:retry.attempt` é a tentativa que falhou; um só `node:end` por nó.
  - `skipped` e `restored` saem só como `node:end`, com tentativa e duração zero; `when` falso tem início e fim.
  - Casos não escolhidos recebem `node:end skipped`; o monitor também os marca ao ver `node:choice`, e as duas marcas não conflitam.
  - Ao cancelar um escopo, os nós ativos recebem `aborted`, do mais fundo para o mais raso, e nada mais desse escopo é emitido.
  - O alvo de `when` e de `step(alvo)` não tem eventos próprios.
  - `run:start` com `resumed: true` e `runId` conhecido é continuação da mesma execução; o `resume` usa o `runId` do retrato.
- **`retry.times`:** tentativas extras; o total é `times + 1`.
- **`Clock.sleep(ms, signal)`:** rejeita com `signal.reason` quando o sinal aborta (na hora, se já abortado) e libera o temporizador.
- **Relógio manual:** um só, `manualClock(start?)` em `src/clock.ts` (Parte 2), com `advance(ms)`, `runAll()` e `pending`. Usa só microtarefas, para funcionar com timers falsos do vitest e do jest. `esteira/testing` o reexporta; `src/testing/clock.ts` não existe.
- **Árvore compilada:** `pipe?: string` em `CompiledNode` e `Description`, com o nome do pipe aninhado; `ctx.pipe` é o pipe mais interno. `byPath` cobre todos os níveis; quando o alvo tem o mesmo caminho do passo, guarda o nó de fora. `compile` preserva a identidade das funções. Em `Description`, os casos de strategy são filhos em ordem, com `otherwise` por último (`passo:otherwise`); o alvo de `when` é filho de mesmo caminho; o grupo tem caminho `(a+b)`.
- **Nomes:** também são proibidos o nome vazio, o prefixo `~`, e `__proto__`, `constructor` e `prototype`. Um caso chamado `otherwise` junto com a opção `otherwise` é erro de declaração. Em spec JSON, `parallel` e `parent` também são reservados e a gramática de nome é mais estreita; um pipe TypeScript com passo chamado `parallel` não faz ida e volta por `toJSON`.
- **`runFrom`:** aceita só passos do nível raiz; um ramo de paralelo começa o grupo inteiro.
- **Tipos de spec, registro e `SnapshotData`:** ficam em `src/types.ts` e são escritos pela Parte 1 a partir da seção 3.3 do plano da Parte 4, para o arquivo ter um dono só.
- **Erros públicos novos:** `DeclarationError`, `UnmatchedCase`, `SyncViolation`, `SnapshotMismatch`, `InvalidSpec`.
- **Arquivos novos:** `src/frame.ts` (Parte 2); `src/tree.ts` e `src/testing/{walker,deferred,record,fixtures}.ts` (Parte 3); `scripts/smoke.mjs`, `src/portability.test.ts` e `tests/type-perf/` (Parte 1).
- **Configuração:** `package.json` sem o campo `sideEffects`; `workspaces: ["packages/*"]`; export `./testing`; scripts `test:vitest`, `test:otel`, `example`, `example:node`. `tsconfig.json` inclui `src` e `examples` e exclui `packages`, `tests/vitest` e `.tmp`. O vitest fica num pacote privado em `tests/vitest/`. Edições em `package.json`, `src/index.ts` e `CHANGELOG.md` depois da Parte 1 são do coordenador.

### Acréscimos dos planos que vão além do pedido

- **JSON:** nó `value` (devolve um molde resolvido) e `from` como molde com `$caminhos` e `{ "$literal": x }`. Não é linguagem de expressões, mas é mais que um caminho simples; existe para os `steps` do Afora caberem no spec.
- **Testes:** `recordEvents()` em `esteira/testing`. Sem suíte jest: a compatibilidade vem de não usar globais de framework.
- **Custo de tipos:** teste em `tests/type-perf/` com limites de 50.000 instanciações para 12 passos mistos e 0,5 s de checagem.

## Ordem de implementação

1. **Parte 1**: esqueleto, tipos, declaração, `compile`, `describe`. A prova dos tipos vem antes de tudo.
2. **Parte 2**: executores, política, relógio, erros.
3. **Partes 3 e 4**: em paralelo, porque os arquivos são disjuntos.
4. Integração do coordenador: `src/index.ts`, `package.json`, CHANGELOG.

Depois de cada parte: `bun test`, `bun check` e `bun run lint` passando, e então um commit local.

## Verificação

- `bun test`: estado acumulado, paralelo (chaves no estado, cancelamento dos irmãos, limite de concorrência, erro original preservado), aninhado com `ctx.parent`, strategy (caso escolhido, `otherwise`, casos não escolhidos `skipped`), `when`, retry de função e de pipe aninhado, timeout, abort externo, observador que lança, `describe()`, e o monitor respondendo "em que passo está" no meio de uma execução, com nós controlados por promessas manuais.
- Modo síncrono: mesmo comportamento e mesmos eventos do assíncrono nos casos comuns; `run` devolve o valor sem `Promise`; retry imediato; ramos em ordem.
- Restauração: falhar num passo, retomar do retrato e conferir que os passos concluídos não rodam de novo; retrato de pipe alterado lança `SnapshotMismatch`; codec faz `Date` e `Map` sobreviverem a `JSON.stringify`/`parse`; `snapshot: false` roda de novo; `onSnapshot` é aguardado e, se lançar, para a execução.
- Captura: desligada, nenhum evento tem valor; ligada, os valores passam por `redact`; `capture: false` no passo vence.
- Testes: `walker`, `runFrom`, `replace` e relógio manual, com exemplos rodando em `bun:test` e em vitest.
- JSON: ida e volta de um spec; os três erros de validação; nó opaco em `toJSON`.
- `bun check` com `types.test.ts`: `s` inferido em lambda inline; `@ts-expect-error` para leitura de passo que ainda não rodou, chave repetida, record com duas chaves, strategy sem um caso, montagem de pipe cujo pai exigido não bate, `Promise` em pipe síncrono, pipe assíncrono montado em síncrono, saída final diferente de `Output`; estreitamento de `Snapshot` por `at`.
- `bun run lint` limpo.
- `bun run build` e rodar o exemplo compilado em Node puro.
- `bun test` em `packages/otel` com o exportador em memória: um span por nó, aninhados, sem nenhum valor mesmo com `capture` ligado.
- `bun examples/checkout.ts`: conferir a árvore ao vivo, o caso com erro e a retomada.

## Fora desta versão

- **`ctx.back`** (voltar a um passo anterior): removido. Volta só se aparecer um caso que o retry de pipe aninhado não cubra.
- Adaptadores de armazenamento de retratos (SQLite, Postgres), suspensão para aprovação humana, compensação (desfazer), iteração sobre coleção, paralelo que devolve parciais, modo que acumula erros, paralelismo de CPU com workers, validação de schema nas bordas, linguagem de expressões no JSON, painel web, publicação no npm e a integração no core do Afora.

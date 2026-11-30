# Parte 3 — Observação e testes

Plano detalhado da Parte 3 da Esteira. Vale o plano mestre (\`docs/plans/plano-mestre.md\`) em caso de conflito. Este plano foi escrito sem ver os planos das Partes 1, 2 e 4; tudo o que ele consome delas está listado na seção 3 e confirmado no passo 0 da seção 4.

Pré-condição para executar: Partes 1 e 2 concluídas e verificadas (\`bun test\`, \`bun check\`, \`bun run lint\` verdes). A Parte 4 roda em paralelo; os itens que dependem dela estão marcados **[após Parte 4]**.

---

## 1. O que a parte entrega, e em qual versão

| Item | Versão | Observação |
| --- | --- | --- |
| \`createSink(observers, capture, pipe?)\` em \`src/events.ts\`: captura, redação, despacho seguro, instalação em \`runtime\` | 0.1 | Sem observadores devolve \`undefined\` |
| \`monitor(options?)\`: \`get\`, \`runs\`, \`current\`, \`subscribe\`, retenção | 0.1 | Status \`restored\` já tratado; teste de integração com \`resume\` **[após Parte 4]** |
| \`renderTree(description, run?)\` | 0.1 | Função pura |
| \`esteira/testing\`: \`walker\`, \`manualClock\`, \`deferred\`, \`recordEvents\` | 0.1 | \`recordEvents\` é um acréscimo pequeno desta parte (coletor de eventos como dado) |
| Suíte vitest em \`tests/vitest/\` | 0.1 | Fora do \`bun test\` raiz; dependência só de desenvolvimento, isolada |
| \`examples/checkout.ts\`, etapa A (árvore ao vivo, caso ok, caso com erro) | 0.1 | |
| \`README.md\` (inglês) | 0.1, com seções de 0.2/0.3 | Seções de retrato/JSON reconciliadas **[após Parte 4]** |
| \`toMermaid(description, run?)\` | 0.2 | Função pura; pode ser implementada já, entra no CHANGELOG como 0.2 |
| \`examples/checkout.ts\`, etapa B (retomada + Mermaid) | 0.2 | **[após Parte 4]** |
| Seção de definição por JSON no README | 0.3 | Texto a partir do plano mestre, conferido com a Parte 4 |
| Menção a \`esteira-otel\` no README | depois | Uma linha em "Roadmap" |

Fora desta parte: \`runFrom\` e \`replace\` são implementados pelas Partes 1 e 2; aqui eles só aparecem em testes de exemplo, no README e no exemplo.

---

## 2. Arquivos

| Arquivo | Responsabilidade |
| --- | --- |
| \`src/events.ts\` | \`createSink\`: aplica \`capture\`/\`redact\` (com precedência do passo e herança para descendentes), anexa \`description\` ao \`run:start\`, despacha para cada observador com isolamento de erro. Instala-se em \`runtime.createSink\` ao ser importado. |
| \`src/events.test.ts\` | Testes do sink (unitários com eventos sintéticos e de integração com \`pipe.run\`). |
| \`src/tree.ts\` | Utilitários puros de árvore e caminho usados por \`monitor\`, \`render\`, \`mermaid\` e \`events\`: \`parentPath\`, \`ancestorPaths\`, \`isWithin\`, \`mergedChildren\`, \`kindChain\`. Arquivo novo, dentro do escopo da Parte 3. Não exportado publicamente. |
| \`src/tree.test.ts\` | Testes dos utilitários. |
| \`src/monitor.ts\` | Tipos \`MonitorNode\`, \`RunSummary\`, \`RunView\`, \`RunStatus\`, \`MonitorOptions\`, \`Monitor\`; função \`monitor()\` (máquina de estados alimentada por eventos). |
| \`src/monitor.test.ts\` | Eventos sintéticos e integração com pipes reais e \`deferred\`. |
| \`src/render.ts\` | \`renderTree\`. Pura; importa só tipos e \`src/tree.ts\`. |
| \`src/render.test.ts\` | Saída exata em texto. |
| \`src/mermaid.ts\` | \`toMermaid\` (0.2). Pura; importa só tipos e \`src/tree.ts\`. |
| \`src/mermaid.test.ts\` | Saída exata. |
| \`src/testing/index.ts\` | Ponto de entrada de \`esteira/testing\`: reexporta \`walker\`, \`manualClock\`, \`deferred\`, \`recordEvents\` e seus tipos. |
| \`src/testing/walker.ts\` | \`walker(pipe, input, options)\` sobre o gancho \`gate\` e um sink próprio. |
| \`src/testing/clock.ts\` | \`manualClock(start?)\`, implementa \`Clock\`. |
| \`src/testing/deferred.ts\` | \`deferred<T>()\`. |
| \`src/testing/record.ts\` | \`recordEvents()\`: observador que guarda os eventos num array. |
| \`src/testing/fixtures.ts\` | Só para testes: o pipe \`checkout\` de referência, \`Description\` e \`RunView\` escritos à mão. Não é exportado por \`index.ts\`. |
| \`src/testing/walker.test.ts\`, \`clock.test.ts\`, \`deferred.test.ts\`, \`record.test.ts\` | Testes em \`bun:test\`. |
| \`src/testing/types.test.ts\` | Testes de tipo de \`esteira/testing\`, \`monitor\` e \`renderTree\` (rodam em \`bun check\`). |
| \`tests/vitest/package.json\` | Pacote privado só com \`vitest\` em \`devDependencies\`. |
| \`tests/vitest/bun.lock\` | Lock gerado por \`bun install\`, versionado. |
| \`tests/vitest/tsconfig.json\` | Estende \`../../tsconfig.json\`, inclui \`*.ts\` desta pasta. |
| \`tests/vitest/vitest.config.ts\` | \`include: ["*.spec.ts"]\`, \`environment: "node"\`. |
| \`tests/vitest/checkout.ts\` | Pipe de exemplo usado pelos specs (cópia independente do fixture, escrita como um usuário escreveria). |
| \`tests/vitest/walker.spec.ts\`, \`run-from.spec.ts\`, \`clock.spec.ts\`, \`monitor.spec.ts\`, \`render.spec.ts\` | Exemplos de uso em vitest. |
| \`examples/checkout.ts\` | Exemplo executável com árvore ao vivo, caso de erro e (etapa B) retomada. |
| \`README.md\` | Documentação em inglês. |

---

## 3. Assinaturas

### 3.1 Consumidas de outras partes

Confirmar no passo 0 que existem com esta forma. Divergência de nome ou de local: usar o que existe e anotar; divergência de semântica: parar e reportar ao coordenador.

**\`src/types.ts\` (Parte 1)**: \`Mode\`, \`NodeKind\`, \`NodeStatus\`, \`Pipe<Entry, Output, Parent, Stages, M>\`, \`StateOf<P>\`, \`StateAt<P, K>\`, \`StepsOf<P>\`, \`PathsOf<P>\`, \`Snapshot<P>\`, \`Context<Parent>\`, \`TrailEntry\`, \`StepOptions\`, \`RunOptions<P>\`, \`Redact\`, \`Clock\`, \`Observer\`, \`PipeEvent\` — exatamente como na seção "Contratos compartilhados".

**\`src/compile.ts\` (Parte 1)**: \`CompiledPipe\`, \`CompiledNode\`, \`Description\`.

**\`src/runtime.ts\` (Parte 1)**: \`runtime\` (objeto mutável). Esta parte escreve \`runtime.createSink\`.

**\`src/pipe.ts\` (Parte 1)**: \`pipe\`, \`pipe.sync\` e, pedido na seção 7, \`compiledOf(pipe): CompiledPipe\`.

**\`src/nodes.ts\` (Parte 1)**: \`step\`, \`strategy\`, \`when\`, \`parallel\` (só em testes, fixture e exemplo).

**\`src/run.ts\` (Parte 2)**:
\`\`\`ts
function execute(pipe: CompiledPipe, input: unknown, options: RunOptions<any>, internal?: Internal): Promise<unknown>;
interface Internal { sink?: Sink; startAt?: ...; restored?: ...; resumed?: boolean;
	gate?: (node: CompiledNode, state: unknown) => void | Promise<void>; checkpoint?: ... }
interface Sink { emit(event: PipeEvent, values?: { input?: unknown; output?: unknown }, node?: CompiledNode): void }
\`\`\`
(Se \`Internal\`/\`Sink\` estiverem declarados em outro arquivo da Parte 2, importar de lá.)

**\`src/run-sync.ts\` (Parte 2)**: \`executeSync(pipe, input, options, internal?): unknown\`.

**\`src/errors.ts\` (Parte 2)**: \`failureOf\`, \`StepTimeout\` (testes e exemplo).

**Parte 4** (só etapa B do exemplo, README e um teste de integração do monitor): \`pipe.resume(snapshot, options)\`, \`RunOptions.onSnapshot\`, \`SnapshotMismatch\`.

**Semântica que esta parte assume do executor (confirmar no passo 0; se não valer, ver seção 7):**

1. Um único \`run:start\` e um único \`run:end\` por execução de topo; pipes aninhados aparecem só como eventos \`node:*\` com o mesmo \`runId\`. (O monitor tolera \`run:*\` extras com o mesmo \`runId\`, ignorando-os.)
2. \`node:start\` precede o \`node:end\` do mesmo caminho, exceto \`node:end\` com \`status: "restored"\`, que vem sem \`node:start\`.
3. \`sink.emit\` recebe \`values.input\` em todo \`node:start\` e \`values.output\` em todo \`node:end\` com status \`ok\`/\`restored\`, **independentemente de \`capture\`** (o sink decide). E recebe o terceiro argumento \`node\` em todo evento \`node:*\`.
4. O \`gate\` é chamado antes do \`node:start\` de cada nó (exceto a raiz, caminho \`""\`), e no executor assíncrono o próximo passo espera a promessa devolvida. No síncrono o retorno é ignorado.
5. Em strategy, \`node:choice.choice\` é a chave devolvida pelo seletor; o executor **não** precisa emitir \`node:end skipped\` para os casos não escolhidos (o monitor marca).
6. \`Description\` de uma strategy tem como \`children\` os casos em ordem de declaração e, se houver, \`otherwise\` por último; \`cases\` lista só as chaves declaradas. \`Description\` de um \`when\` tem um único filho, o alvo, com o **mesmo caminho**. \`step(pipe, opts)\` vira um nó \`step\` com um filho \`pipe\` de mesmo caminho (ou um nó \`pipe\` direto com \`policy\` — os dois casos são tratados pela regra de fusão de \`src/tree.ts\`). O nó do grupo \`parallel\` tem caminho \`(a+b)\` e os ramos como filhos.
7. Toda preparação de opções (\`runId\` padrão, relógio padrão, \`replace\`, \`parent\`, validação) acontece dentro de \`execute\`/\`executeSync\`, e não em \`pipe.run\`; assim o \`walker\`, que chama \`execute\` direto, se comporta como \`run\`.

### 3.2 Expostas — públicas, em \`esteira\`

\`\`\`ts
// src/monitor.ts
import type { Description } from "./compile.ts";
import type { Mode, NodeKind, NodeStatus, Observer, PipeEvent } from "./types.ts";

export type RunStatus = "running" | "ok" | "error" | "aborted";

export interface MonitorNode {
	readonly path: string;
	readonly name: string;
	readonly kind: NodeKind;            // tipo do nó externo de uma cadeia fundida (ver tree.ts)
	readonly mode: Mode;
	readonly status: NodeStatus;
	readonly attempts: number;          // 0 enquanto pending; maior attempt visto
	readonly choice?: string;           // strategy: chave escolhida
	readonly cases?: readonly string[]; // strategy: casos declarados
	readonly startedAt?: number;        // at do último node:start
	readonly endedAt?: number;
	readonly duration?: number;         // do node:end
	readonly input?: unknown;           // presente ("input" in node) só se capturado
	readonly output?: unknown;          // idem
	readonly error?: unknown;
	readonly children: readonly MonitorNode[];
}

export interface RunSummary {
	readonly runId: string;
	readonly pipe: string;
	readonly mode: Mode;
	readonly status: RunStatus;
	readonly resumed: boolean;
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly duration?: number;
}

export interface RunView extends RunSummary {
	readonly root: MonitorNode;        // caminho ""; status espelha o da execução
	readonly error?: unknown;          // de run:end
	readonly failedAt?: string;        // caminho do primeiro node:end com status error ou timeout
	readonly current: readonly string[]; // = current(runId)
}

export interface MonitorOptions {
	/** Quantas execuções guardar. Padrão 100. Inteiro >= 1, senão RangeError. */
	readonly limit?: number;
	/** Pipes cuja descrição é usada quando o run:start não traz description. Casamento por name. */
	readonly pipes?: readonly { readonly name: string; describe(): Description }[];
}

export interface Monitor extends Observer {
	(event: PipeEvent): void;
	/** Resumo das execuções guardadas, da mais antiga para a mais nova. */
	runs(): RunSummary[];
	/** Cópia da árvore da execução; undefined se desconhecida ou já descartada. */
	get(runId: string): RunView | undefined;
	/** Caminhos dos nós running mais profundos, em ordem de início. [] se terminou; undefined se desconhecida. */
	current(runId: string): string[] | undefined;
	/** Chamado depois que o evento foi aplicado. Devolve a função que cancela a inscrição. */
	subscribe(listener: (event: PipeEvent) => void): () => void;
}

export function monitor(options?: MonitorOptions): Monitor;
\`\`\`

\`\`\`ts
// src/render.ts
export function renderTree(description: Description, run?: RunView): string;

// src/mermaid.ts (0.2)
export function toMermaid(description: Description, run?: RunView): string;
\`\`\`

Exports que o coordenador acrescenta em \`src/index.ts\`:
\`\`\`ts
import "./events.ts"; // instala runtime.createSink
export { monitor } from "./monitor.ts";
export type { Monitor, MonitorNode, MonitorOptions, RunStatus, RunSummary, RunView } from "./monitor.ts";
export { renderTree } from "./render.ts";
export { toMermaid } from "./mermaid.ts";
\`\`\`

### 3.3 Expostas — públicas, em \`esteira/testing\`

\`\`\`ts
// src/testing/deferred.ts
export interface Deferred<T> {
	readonly promise: Promise<T>;
	resolve(value: T | PromiseLike<T>): void;
	reject(reason?: unknown): void;
	readonly settled: boolean;   // true depois do primeiro resolve/reject; chamadas seguintes são ignoradas
}
export function deferred<T = void>(): Deferred<T>;

// src/testing/record.ts
export interface EventRecorder extends Observer {
	(event: PipeEvent): void;
	readonly events: readonly PipeEvent[];
	/** Eventos de um tipo, com o tipo estreitado. */
	of<T extends PipeEvent["type"]>(type: T): Extract<PipeEvent, { type: T }>[];
	clear(): void;
}
export function recordEvents(): EventRecorder;

// src/testing/clock.ts
export interface ManualClock extends Clock {
	now(): number;
	sleep(ms: number, signal?: AbortSignal): Promise<void>;
	/** Avança o tempo em ms, disparando em ordem os timers vencidos, inclusive os criados durante o avanço. */
	advance(ms: number): Promise<void>;
	/** Avança até não haver timers. Lança Error após 10_000 disparos (laço infinito de retry). */
	runAll(): Promise<void>;
	/** Quantos sleeps estão pendentes. */
	pending(): number;
}
export function manualClock(start?: number): ManualClock;   // start padrão 0

// src/testing/walker.ts
type AnyPipe = Pipe<any, any, any, any, Mode>;
type InputOf<P> = P extends Pipe<infer E, any, any, any, any> ? E : never;
type OutputOf<P> = P extends Pipe<any, infer O, any, any, any> ? O : never;
export type WalkState<P> = Readonly<Pick<StateOf<P>, "input" & keyof StateOf<P>> & Partial<Omit<StateOf<P>, "input">>>;

export interface WalkStep<P> {
	readonly path: string;     // caminho do estágio raiz que rodou; num parallel, o caminho do grupo "(a+b)"
	readonly output: unknown;  // saída do estágio; num parallel, record { ramo: saída }; no último estágio, = saída do pipe
	readonly state: WalkState<P>; // cópia rasa do estado acumulado depois do estágio
	readonly done: boolean;    // true quando a execução terminou depois deste estágio
}
export interface WalkPause {
	readonly path: string;
	readonly state: unknown;   // cópia rasa do estado que o nó vai receber (no aninhado, o estado do pipe aninhado)
}
export interface Walker<P> {
	next(): Promise<WalkStep<P>>;
	until(path: PathsOf<P>): Promise<WalkPause>;
	readonly state: WalkState<P>;
	readonly trail: readonly TrailEntry[];
	readonly done: boolean;
	readonly error: unknown;   // undefined se não falhou
	readonly output: OutputOf<P> | undefined;
}
export function walker<P extends AnyPipe>(pipe: P, input: InputOf<P>, options?: RunOptions<P>): Walker<P>;
\`\`\`

\`src/testing/index.ts\` reexporta as quatro funções e os tipos \`Deferred\`, \`EventRecorder\`, \`ManualClock\`, \`Walker\`, \`WalkStep\`, \`WalkPause\`, \`WalkState\`.

### 3.4 Internas

\`\`\`ts
// src/events.ts
export type RunStartEvent = Extract<PipeEvent, { type: "run:start" }> & { description?: Description };
export function createSink(
	observers: readonly Observer[] | undefined,
	capture: RunOptions<any>["capture"],
	pipe?: CompiledPipe,   // opcional para ser atribuível ao tipo atual de runtime.createSink (2 parâmetros)
): Sink | undefined;
runtime.createSink = createSink; // efeito ao importar

// src/tree.ts
export function parentPath(path: string): string | undefined;   // "payment:card/auth" -> "payment:card" -> "payment" -> "" -> undefined
export function ancestorPaths(path: string): string[];           // do mais próximo ao mais distante, sem o próprio e sem ""
export function isWithin(path: string, ancestor: string): boolean; // path === a, ou começa com a+"/" ou a+":"; ancestor "" contém tudo
export function mergedChildren(d: Description): Description[];  // filhos depois de fundir cadeias de mesmo caminho
export function kindChain(d: Description): NodeKind[];           // kinds da cadeia fundida, do externo ao interno
export function mergedPolicy(d: Description): NonNullable<Description["policy"]> | undefined;
\`\`\`

**Regra de fusão** (uma só, usada por monitor, render e events): enquanto um nó tiver exatamente um filho com o mesmo \`path\` que ele, esse filho é fundido no pai: os filhos do filho passam a ser os filhos do pai, o kind do filho entra em \`kindChain\` e a \`policy\` é mesclada (valores do externo vencem). Exceção: \`toMermaid\` **não** funde o alvo de \`when\` (precisa do losango e do alvo separados); funde só \`step\` → \`pipe\`.

---

### 3.5 Semântica de \`createSink\` (delicada)

\`\`\`ts
const identity: Redact = (v) => v;
export function createSink(observers, capture, pipe) {
	if (!observers || observers.length === 0) return undefined;
	const list = observers.slice();
	const runRedact: Redact | undefined =
		capture === true ? identity
		: capture && typeof capture === "object" ? (capture.redact ?? identity)
		: undefined;                               // undefined = captura desligada
	const overrides = new Map<string, false | Redact>(); // por caminho, registrado em node:start
	return { emit(event, values, node) { ... dispatch(list, out) } };
}
\`\`\`

- **\`run:start\`**: se \`pipe\` foi dado, o evento despachado é \`{ ...event, description: describeOf(pipe) }\`, com \`describeOf\` memorizado num \`WeakMap<CompiledPipe, Description>\`.
- **\`node:start\`**: se \`node?.options?.capture !== undefined\`, registra \`overrides.set(event.path, node.options.capture)\` (sempre, mesmo com captura desligada na execução — barato e mantém a regra simples).
- **Política de um evento \`node:start\`/\`node:end\`**: se \`runRedact === undefined\` → sem valores. Senão, a política é a do próprio nó (\`node.options.capture\`, se definido), senão a do ancestral mais próximo em \`overrides\` (via \`ancestorPaths\`), senão \`runRedact\`. \`false\` → sem valores. Uma função \`Redact\` do passo **substitui** a da execução (não compõe).
- Valor presente: \`"input" in values\` (em \`node:start\`) ou \`"output" in values\` (em \`node:end\`). Um passo que devolve \`undefined\` gera \`output: undefined\` (a chave existe).
- Com valor: o evento despachado é \`{ ...event, input: redact(values.input, { path, side: "input" }) }\` (ou \`output\`/\`"output"\`). Sem valor, despacha o **mesmo objeto** recebido (nenhuma alocação).
- **\`redact\` que lança**: o valor é omitido (a chave não aparece) e o erro é engolido. Motivo: na dúvida, não vazar.
- \`run:end\`, \`node:retry\`, \`node:choice\` nunca ganham valores. \`error\` nos eventos passa como veio.
- **Despacho**: para cada observador, em ordem, \`try { const r = o(e); if (r && typeof r.then === "function") r.then(undefined, noop) } catch {}\`. O mesmo objeto vai para todos. Sem clonagem dos valores capturados (documentar: o monitor guarda referências).

### 3.6 Semântica de \`monitor()\` (delicada)

Estado interno: \`Map<runId, RunState>\` (ordem de inserção) e, por execução, \`Map<path, MutableNode>\` mais a árvore. Aplicação de cada evento:

- **\`run:start\`**: se já existe execução \`running\` com esse \`runId\` e \`pipe\` diferente → ignora (pipe aninhado). Se existe com o mesmo pipe ou terminada → descarta a antiga (runId reaproveitado). Se \`size >= limit\`, remove a mais antiga **terminada**; se nenhuma terminou, a mais antiga. Monta a árvore: \`description\` do evento → senão \`options.pipes\` por nome → senão só a raiz (modo preguiçoso). Todos os nós \`pending\`, \`attempts: 0\`. Raiz: \`running\`, \`startedAt = at\`. \`resumed\` do evento.
- Eventos de \`runId\` desconhecido (sem \`run:start\` ou já descartado): ignorados.
- **\`node:start\`**: nó do caminho (no modo preguiçoso, criado sob \`parentPath\`, criando ancestrais faltantes como \`kind: "step"\`). \`status = "running"\`, \`attempts = max(attempts, attempt)\`, \`startedAt = at\`. Se \`attempt > 1\`: apaga \`output\`, \`error\`, \`duration\`, \`endedAt\`. \`input\` se \`"input" in event\`.
- **\`node:retry\`**: \`attempts = max(attempts, attempt)\`; guarda \`error\`; todos os descendentes (\`isWithin\`, exceto o próprio) voltam a \`pending\`, \`attempts: 0\`, sem \`choice\`, valores, erro e tempos.
- **\`node:choice\`**: \`choice = event.choice\`. Caso escolhido: filho cujo caminho é \`\${path}:\${choice}\`; senão o filho cujo \`name\` não está em \`cases\` (o \`otherwise\`). Os demais filhos e seus descendentes → \`skipped\`.
- **\`node:end\`**: \`status\`, \`duration\`, \`endedAt = at\`, \`attempts = max(attempts, attempt)\`, \`output\` se \`"output" in event\`, \`error\` se presente. Se \`skipped\`: descendentes \`pending\` → \`skipped\`. Se \`error\` ou \`timeout\` e \`failedAt\` ainda vazio → \`failedAt = path\` (o primeiro a terminar com erro é o mais profundo).
- **\`run:end\`** (do pipe da execução): raiz e resumo recebem \`status\`, \`duration\`, \`endedAt\`, \`error\`. Nós ainda \`running\` → \`aborted\`.
- **Restaurados**: \`node:end\` com \`restored\` sem \`node:start\`; nada especial além da regra geral (\`attempts\` fica no valor do evento).
- Caminhos repetidos por fusão (alvo de \`when\`, \`step(pipe)\`): os eventos do interno e do externo caem no mesmo nó; o último \`node:end\` (o externo) define o status final.
- **\`current(runId)\`**: nós \`running\` sem descendente \`running\`, excluindo a raiz, ordenados por \`startedAt\` e, empate, pela ordem da árvore.
- **\`get\`**: cópia estrutural recursiva da árvore (valores capturados por referência); \`current\` calculado na hora.
- **\`subscribe\`**: ouvintes chamados depois de aplicar o evento, inclusive quando ignorado; erro de ouvinte engolido.

---

## 4. Ordem de implementação

Cada passo termina com \`bun test <arquivos do passo>\`, \`bun check\` e \`bun run lint\` verdes. Ao fim da parte: \`bun test\`, \`bun check\`, \`bun run lint\`, \`cd tests/vitest && bun install && bun run test\`, \`bun examples/checkout.ts all --plain --fast\`.

### Passo 0 — Conferência (qualquer modelo)
Ler \`src/types.ts\`, \`src/compile.ts\`, \`src/describe.ts\`, \`src/runtime.ts\`, \`src/pipe.ts\`, \`src/run.ts\`, \`src/run-sync.ts\`, \`src/errors.ts\`, \`package.json\`, \`tsconfig.json\`, \`scripts/build.ts\`, \`bunfig.toml\`. Conferir cada item da 3.1 e os pedidos da seção 7. Rodar o pipe \`checkout\` do plano mestre com um observador que imprime eventos e \`console.log(JSON.stringify(checkout.describe(), null, 2))\` num script temporário fora do repositório (scratchpad) para confirmar a forma de \`Description\` e a ordem dos eventos. **Pronto quando**: lista de divergências anotada; se houver divergência de semântica nos itens 1–7 da 3.1 ou se \`compiledOf\` não existir (nem acessor equivalente por símbolo/WeakMap em \`src/pipe.ts\`), parar e reportar.

### Bloco A — trabalho bem definido (bom para um modelo menor)

**A1. \`src/testing/deferred.ts\`** + \`deferred.test.ts\`. Pronto: testes da 5.8 passam.

**A2. \`src/testing/record.ts\`** + \`record.test.ts\`. Implementação: função \`(e) => { events.push(e) }\` com \`Object.assign\` de \`events\`, \`of\`, \`clear\` (\`clear\` esvazia o mesmo array com \`length = 0\`). Pronto: 5.9.

**A3. \`src/tree.ts\`** + \`tree.test.ts\` (funções da 3.4). Pronto: 5.1.

**A4. Tipos de \`src/monitor.ts\`**: só as interfaces da 3.2 (sem \`monitor()\` ainda). Pronto: \`bun check\`.

**A5. \`src/testing/fixtures.ts\`**: exportar \`checkoutDescription: Description\` (escrita à mão conforme a 3.1 item 6 e a árvore do exemplo da 3.7), \`checkoutFailedRun: RunView\` (o estado do exemplo com erro da 3.7), \`orderDescription\`/\`orderOkRun\` (o pipe pequeno da 3.8). Depois do B1 acrescentar \`makeCheckout(deps)\`, o pipe real do plano mestre com funções injetáveis. Pronto: \`bun check\`.

**A6. \`src/render.ts\`** + \`render.test.ts\`, seguindo a 3.7 ao caractere. Pronto: 5.4.

**A7. \`src/mermaid.ts\`** + \`mermaid.test.ts\`, seguindo a 3.8 ao caractere. Validar uma vez à mão as duas saídas de exemplo em https://mermaid.live (só leitura, sem dados do projeto além do diagrama de exemplo). Pronto: 5.5.

**A8. Esqueleto de \`tests/vitest/\`**: \`package.json\`, \`tsconfig.json\`, \`vitest.config.ts\`, um \`deferred.spec.ts\` mínimo. Pronto: \`cd tests/vitest && bun install && bun run test\` passa; \`bun test\` na raiz não pega nada desta pasta; \`bun check\` na raiz continua verde.

### Bloco B — semântica delicada (modelo maior)

**B1. \`src/events.ts\`** (3.5) + \`events.test.ts\`. Conferir que \`src/index.ts\` importa \`./events.ts\` (se o coordenador ainda não integrou, o teste importa \`./events.ts\` diretamente antes de criar pipes). Pronto: 5.2.

**B2. \`monitor()\`** (3.6) + \`monitor.test.ts\`. Pronto: 5.3, inclusive o caso "em que passo está" com \`deferred\`.

**B3. \`src/testing/clock.ts\`** + \`clock.test.ts\`. Regras:
- Timers num array \`{ due, seq, resolve, reject, signal, onAbort }\`, ordenados por \`(due, seq)\`.
- \`sleep(ms, signal)\`: \`signal?.aborted\` → \`Promise.reject(signal.reason)\`. \`ms <= 0\` agenda com \`due = now\` (dispara no próximo \`advance(0)\`). Com \`signal\`, \`addEventListener("abort", ..., { once: true })\` remove o timer e rejeita com \`signal.reason\`.
- \`advance(ms)\`: \`target = now + ms\`. Laço: \`await flush()\`; pegar o timer de menor \`(due, seq)\` com \`due <= target\`; se não houver, sair; \`now = due\`; remover; remover listener; \`resolve()\`. Depois do laço, \`now = target\` e \`await flush()\`.
- \`flush()\`: \`for (let i = 0; i < 100; i++) await Promise.resolve()\`. Só microtarefas nativas, para funcionar com timers falsos do jest/vitest ativos (nada de \`setTimeout\`). A constante \`FLUSH_TICKS = 100\` fica exportada só internamente e documentada.
- \`runAll()\`: repete \`advance(nextDue - now)\` até \`pending() === 0\`; após 10_000 disparos lança \`Error("manualClock.runAll: more than 10000 timers fired; is a retry looping?")\`.
- Pronto: 5.6, inclusive os de integração com retry e timeout da Parte 2.

**B4. \`src/testing/walker.ts\`** + \`walker.test.ts\` + \`types.test.ts\`. Algoritmo:
- \`compiled = compiledOf(pipe)\`. \`rootStagePaths\` = caminhos de \`compiled.root.stages\`. \`stateKeys\` = para cada estágio raiz, o próprio caminho, ou os caminhos dos ramos se for \`parallel\`.
- Sink do walker: \`inner = createSink(options?.observers, options?.capture, compiled)\`; \`emit(e, v, n)\` registra e repassa a \`inner?.emit(e, v, n)\`. Registro: \`node:choice\` → \`choices.set(path, choice)\`; \`node:end\` → \`trail.push({ path, status, duration, attempts: attempt, choice: choices.get(path) })\` (sem \`choice\` se ausente); \`node:end\` com status \`ok\`/\`skipped\`/\`restored\` e \`path\` em \`stateKeys\` → \`state[path] = v?.output\`. Estado inicial \`{ input }\`.
- **Assíncrono**: execução iniciada no primeiro \`next()\`/\`until()\` com \`execute(compiled, input, options ?? {}, { sink, gate })\`; o resultado (ou erro) é guardado e acorda quem espera. \`gate(node, s)\`: se \`node.path\` é estágio raiz diferente de \`currentStage\` **ou** igual ao alvo atual de \`until\`, guarda \`paused = { path, state: { ...s }, release }\` e devolve uma promessa liberada por \`release\`; em qualquer outro caso devolve \`undefined\` (sem pausar; reentrada do mesmo estágio raiz por retry não pausa). Ao pausar num estágio raiz, \`currentStage = node.path\`.
- \`next()\`: se \`done\` → rejeita \`Error("walker: run already finished")\`. Espera a primeira pausa (ou o fim). Se pausado: guarda o estágio raiz corrente, libera, espera a próxima pausa num estágio raiz ou o fim (pausas de \`until\` não acontecem aqui porque o alvo foi limpo). Se a execução rejeitou: \`done = true\`, \`error = e\`, rejeita com \`e\` original. Monta \`WalkStep\`: \`path\` do estágio rodado; \`output\` = \`state[path]\`, ou, num grupo, \`{ ramo: state[ramo] }\`; \`done\` se terminou; \`state\` cópia rasa.
- \`until(path)\`: \`compiled.byPath.has(path)\` falso → rejeita \`TypeError(\\\`walker.until: unknown path "\${path}"\\\`)\`. Se já pausado nesse caminho → resolve. Senão define o alvo, libera a pausa atual (se houver) e espera pausa com \`paused.path === path\` → resolve \`{ path, state }\`. Se a execução terminar antes → rejeita \`Error(\\\`walker.until: "\${path}" was not reached\\\`)\` (ou o erro da execução, se ela falhou).
- **Síncrono** (\`compiled.mode === "sync"\`): no primeiro \`next()\`/\`until()\`, roda \`executeSync\` inteiro com o mesmo sink e um \`gate\` que só grava \`{ path, state: { ...s } }\` em ordem e o estado após cada estágio raiz; captura o erro se houver. \`next()\` e \`until()\` reproduzem a gravação com a mesma API e as mesmas mensagens de erro. Documentar no JSDoc e no README: os efeitos de todos os passos acontecem na primeira chamada.
- Pronto: 5.7 e 5.10.

**B5. \`src/testing/index.ts\`** e acréscimo de \`makeCheckout\` em \`fixtures.ts\`. Pronto: testes de integração do bloco B usando o fixture.

**B6. Specs vitest** (5.11). Pronto: \`cd tests/vitest && bun install && bun run test\` verde.

**B7. \`examples/checkout.ts\`, etapa A.**
- Importa de \`../src/index.ts\` e de \`../src/testing/index.ts\` não é necessário. Declara o \`checkout\` do plano mestre com passos falsos que esperam \`delay(ms)\` (\`setTimeout\` real; 0 com \`--fast\`).
- \`const live = monitor()\`; \`live.subscribe((e) => frame(e))\`, onde \`frame\` imprime \`renderTree(checkout.describe(), live.get(e.runId))\`. Com terminal interativo (\`globalThis.process?.stdout?.isTTY\`) e sem \`--plain\`, limpa a tela (\`"\\x1b[2J\\x1b[H"\`) antes de cada quadro; com \`--plain\`, imprime só o quadro final de cada cenário, precedido de \`== <cenário> ==\`.
- Cenários por argumento \`ok | error | resume | all\` (padrão \`all\`): \`ok\` (pix, review pulado); \`error\` (método card, \`capture\` lança \`CardDeclined\` nas 3 tentativas; imprime \`failureOf(error)\` e \`error instanceof CardDeclined\`); \`resume\` na etapa A imprime \`resume: available from 0.2 (snapshots)\` e sai com 0.
- Captura ligada com \`redact\` que mascara \`cardNumber\` (mostra a redação em ação no \`live.get(id).root\`, impresso em JSON resumido para o nó \`user\`).
- Pronto: \`bun examples/checkout.ts all --plain --fast\` sai com 0 e a saída contém \`✓ ok\`, \`✗ error\`, \`attempts=3\` e \`→ pix\`; \`bun run example:node\` (seção 7) roda em Node.

**B8. \`README.md\`** (estrutura abaixo). Pronto: cada trecho de código do README existe, quase igual, num teste (\`src/**.test.ts\` ou \`tests/vitest\`) — anotar em comentário no teste \`// README: <seção>\`.

Estrutura do README (inglês):
1. **Esteira** — uma frase; status: private, not published to npm.
2. **Why** — você sabe quais passos existem, quais rodaram, onde está, por qual ramo foi, de onde retomar.
3. **Install** — dependência por caminho local (\`"esteira": "file:../esteira"\` ou \`bun link\`); zero dependências de runtime; Bun, Node >= 22 e navegador; ESM.
4. **Quick start** — o \`checkout\` do plano mestre, \`run\`, \`monitor\`, \`renderTree\` com a saída.
5. **Concepts** — passo = chave de record; estado \`s\` acumulado e tipado; \`input\` reservado; um estágio = record de uma chave ou \`parallel\`; caminhos (\`user\`, \`profile/raw\`, \`payment:card\`, \`(profile+orders)\`) e nomes proibidos.
6. **Building pipes** — funções, \`step(target, options)\`, \`parallel\` com \`concurrency\`, \`strategy\` exaustiva e \`otherwise\`, \`when\`, pipes aninhados, \`.from\`, \`ctx.parent\` e o 3º genérico, \`ctx\`.
7. **Errors, retry, timeout, cancellation** — erro original sem embrulho (\`instanceof\`), \`failureOf\`, \`StepTimeout\`, retry de trecho via pipe aninhado, \`signal\`.
8. **Concurrency is I/O concurrency** — um só thread; \`parallel\` não paraleliza CPU; trabalho de CPU pesado bloqueia todos os ramos; workers estão fora.
9. **Sync mode** — \`pipe.sync\`; mesma declaração/eventos/monitor; lista exata dos limites: sem \`timeout\`, retry imediato sem \`delay\`, ramos em ordem e sem \`concurrency\`, \`signal\` só entre nós, \`onSnapshot\` síncrono; montável em assíncrono, não o contrário.
10. **Observing a run** — tabela de eventos; valores desligados por padrão; \`capture: true | { redact }\`; \`step(fn, { capture: false | redact })\` vence e vale para descendentes; observador que lança é isolado; \`monitor()\` com \`get/runs/current/subscribe\`, \`limit\`, aviso de que valores capturados ficam em memória por referência; \`renderTree\` e \`toMermaid\` com saídas de exemplo.
11. **Snapshots and resume** (0.2) — \`onSnapshot\` aguardado; **at-least-once**: "If the process dies after a step's side effect and before its snapshot is stored, that step runs again on resume. Steps with side effects must be idempotent."; **aviso em destaque**: "> **Warning:** snapshots store step outputs in clear text, even when \`capture\` is off. \`capture\` only governs events. Use \`encode\` to mask or drop sensitive fields, or \`snapshot: false\` to keep a step out of the snapshot."; codec \`encode/decode\`; \`snapshot: false\`; \`resume\`, status \`restored\`; \`SnapshotMismatch\` e o limite do hash estrutural; \`onSnapshot\` que lança.
12. **JSON definitions** (0.3) — \`pipe.fromJSON(spec, registry)\`, \`toJSON\`, caminhos \`"$a.b"\`, validação, nó opaco, sem tipos estáticos.
13. **Testing** — \`esteira/testing\`: \`walker\` (inclusive o comportamento em pipe síncrono), \`runFrom\` vs \`resume\`, \`replace\` por caminho, \`manualClock\` com retry/timeout, \`deferred\` para parar um passo no meio e perguntar \`current\`, \`recordEvents\`; "returns plain data, no matchers: works with bun:test, vitest and jest"; nota sobre timers falsos.
14. **Types** — \`StateOf\`, \`StateAt\`, \`StepsOf\`, \`PathsOf\`, \`Snapshot\`; limite de 12 estágios → aninhar.
15. **Out of scope / roadmap** — lista "Fora desta versão" do plano mestre; \`esteira-otel\` depois.
16. **License**.

**B9 [após Parte 4]** — etapa B do exemplo, teste de integração de \`restored\` no monitor, \`resume\` no vitest, conferência do README.
- Exemplo, cenário \`resume\`: \`let last: Snapshot<typeof checkout> | undefined\`; \`onSnapshot: (s) => { last = structuredClone(s) }\` (simula armazenamento); primeira execução com \`capture\` falhando uma vez por flag \`flaky = true\` sem retry → erro; imprime a árvore com erro; \`flaky = false\`; \`await checkout.resume(last!, { observers: [live] })\`; imprime a árvore com \`↺ restored\` nos passos concluídos e \`resumed\` verdadeiro; ao final imprime \`toMermaid(checkout.describe(), live.get(runId))\`.
- Pronto: \`bun examples/checkout.ts resume --plain --fast\` mostra \`↺ restored\` para \`user\`, \`profile\`, \`orders\`.

### Ordem resumida e divisão

| Ordem | Passo | Modelo |
| --- | --- | --- |
| 0 | Conferência | qualquer |
| 1–8 | A1 deferred, A2 record, A3 tree, A4 tipos do monitor, A5 fixtures, A6 render, A7 mermaid, A8 esqueleto vitest | menor |
| 9–17 | B1 events, B2 monitor, B3 relógio manual, B4 walker, B5 index testing, B6 specs vitest, B7 exemplo A, B8 README, B9 após Parte 4 | maior |

---

### 3.7 Formato exato de \`renderTree\`

Linha = \`prefixo + rótulo + tags + políticas + status\`.

- **Prefixo**: raiz sem prefixo. Filhos: \`"├─ "\` ou \`"└─ "\` (último); continuação \`"│  "\` ou \`"   "\`.
- **Rótulo**: \`name\`; para \`kind: "parallel"\`, o texto \`parallel\`.
- **Tags**: \` [k1 k2]\` com os kinds de \`kindChain\` exceto \`step\` e \`parallel\`; na raiz, nenhuma tag de kind, mas \` [sync]\` se \`mode === "sync"\`; num pipe aninhado com \`mode\` diferente da raiz, acrescentar \`sync\` dentro dos colchetes (\`[pipe sync]\`). Sem tags, nada.
- **Políticas**: de \`mergedPolicy\`, na ordem \`retry=N\`, \`timeout=Nms\`, \`concurrency=N\`, separadas por espaço, precedidas de dois espaços.
- **Status** (só com \`run\`): dois espaços + \`símbolo status\` + extras separados por espaço: duração (se \`duration\` definido e status não for \`pending\`/\`running\`/\`skipped\`), \`attempts=N\` (se N > 1), \`→ caso\` (se \`choice\`), rótulo do erro (só \`error\`/\`timeout\`). Nó ausente no \`run\` = \`pending\`. A raiz usa o status/duração/erro da execução.
- Símbolos: \`pending ·\`, \`running ▶\`, \`ok ✓\`, \`error ✗\`, \`aborted ⊘\`, \`timeout ⏱\`, \`skipped –\`, \`restored ↺\`.
- Duração: \`< 1000\` → \`Math.round(ms) + "ms"\`; senão \`(ms / 1000).toFixed(1) + "s"\`.
- Erro: \`Error\` → \`\${name}: \${message}\` (sem \`: \` se mensagem vazia); outro valor → \`String(v)\`; quebras de linha viram espaço; corte em 80 caracteres com \`…\` no fim (79 + \`…\`).
- Linhas unidas com \`"\\n"\`, sem quebra final.

Sem execução (\`renderTree(checkout.describe())\`):
\`\`\`
checkout
├─ user
├─ parallel  concurrency=2
│  ├─ profile [pipe]
│  │  ├─ raw
│  │  └─ profile
│  └─ orders
├─ review [when]
├─ payment [strategy]
│  ├─ pix
│  └─ card [pipe]  retry=3 timeout=2000ms
│     ├─ auth
│     └─ capture
└─ receipt
\`\`\`

Com execução que falhou no cartão (\`checkoutFailedRun\`):
\`\`\`
checkout  ✗ error 1.2s CardDeclined: insufficient funds
├─ user  ✓ ok 12ms
├─ parallel  concurrency=2  ✓ ok 230ms
│  ├─ profile [pipe]  ✓ ok 230ms
│  │  ├─ raw  ✓ ok 180ms
│  │  └─ profile  ✓ ok 50ms
│  └─ orders  ✓ ok 95ms
├─ review [when]  – skipped
├─ payment [strategy]  ✗ error 910ms → card
│  ├─ pix  – skipped
│  └─ card [pipe]  retry=3 timeout=2000ms  ✗ error 905ms attempts=3 CardDeclined: insufficient funds
│     ├─ auth  ✓ ok 100ms
│     └─ capture  ✗ error 200ms CardDeclined: insufficient funds
└─ receipt  · pending
\`\`\`
(Duração da raiz 1234 ms → \`1.2s\`.)

### 3.8 Formato exato de \`toMermaid\` (0.2)

- Cabeçalho \`flowchart TD\`. Depois, declarações (indentação de 2 espaços por nível, subgraphs aumentam o nível), depois todas as arestas (2 espaços), depois, com \`run\`, \`classDef\`, \`class\` e \`linkStyle\`.
- IDs: \`n0\` para o nó inicial da raiz; \`n1, n2, …\` na ordem em que os nós são declarados (pré-ordem); subgraphs \`s1, s2, …\` em contador próprio.
- Raiz: \`n0(["<name>"]) \` (formato estádio), com \` [sync]\` no rótulo se síncrono. O primeiro estágio liga a partir de \`n0\`.
- \`step\` sem filhos: \`nK["<name>"]\`; com política, \`nK["<name><br/>retry=3 timeout=2000ms"]\`.
- \`step\` com filho \`pipe\` de mesmo caminho, e \`pipe\` aninhado: \`subgraph sK ["<name>[<br/>políticas]"]\` … \`end\`, com os estágios dentro. Entradas = entradas do primeiro estágio; saídas = saídas do último.
- \`parallel\`: nenhum nó; ramos declarados em ordem; entradas = união das entradas; saídas = união das saídas.
- \`strategy\`: losango \`nK{"<name>"}\`; para cada caso, em ordem: declara o caso e acrescenta \`nK -->|"<caso>"| <entrada>\` para cada entrada; saídas = união das saídas dos casos.
- \`when\` (não fundido): losango \`nK{"<name>?"}\`; declara o alvo; \`nK -->|"yes"| <entrada>\`; saídas = saídas do alvo + \`{ id: nK, label: "no" }\`.
- Sequência: para cada estágio, primeiro o estágio é declarado (com suas arestas internas), depois as arestas de cada saída anterior para cada entrada dele: \`a --> b\` ou \`a -->|"<label>"| b\` se a saída tem rótulo.
- Escape em rótulos: \`"\` → \`#quot;\`, \`<\` → \`#lt;\`, \`>\` → \`#gt;\`, aplicado ao nome antes de inserir \`<br/>\`.
- Com \`run\`: rótulo ganha \`<br/>\` + resumo (\`status\`, duração se aplicável, \`attempts=N\` se > 1, \`→ caso\`), sem símbolos e sem erro. Status por caminho (losango e alvo de \`when\` compartilham). \`classDef\` só dos status usados, na ordem \`pending, running, ok, error, aborted, timeout, skipped, restored\`; depois \`class <ids separados por vírgula> <status>\` na mesma ordem, ids em ordem de criação (subgraphs incluídos, \`sK\` depois dos \`nK\`). Aresta do caso escolhido: \`linkStyle <índice> stroke-width:3px\` (índice 0-based na ordem de emissão).
- Cores: \`pending fill:#f5f5f5,stroke:#9e9e9e,color:#616161\`; \`running fill:#e3f2fd,stroke:#1e88e5\`; \`ok fill:#e8f5e9,stroke:#43a047\`; \`error fill:#ffebee,stroke:#e53935\`; \`aborted fill:#fff3e0,stroke:#fb8c00\`; \`timeout fill:#fff8e1,stroke:#f9a825\`; \`skipped fill:#fafafa,stroke:#bdbdbd,stroke-dasharray:4 2,color:#9e9e9e\`; \`restored fill:#ede7f6,stroke:#5e35b1\`.

Exemplo sem execução (\`checkout\`):
\`\`\`
flowchart TD
  n0(["checkout"])
  n1["user"]
  subgraph s1 ["profile"]
    n2["raw"]
    n3["profile"]
  end
  n4["orders"]
  n5{"review?"}
  n6["review"]
  n7{"payment"}
  n8["pix"]
  subgraph s2 ["card<br/>retry=3 timeout=2000ms"]
    n9["auth"]
    n10["capture"]
  end
  n11["receipt"]
  n0 --> n1
  n2 --> n3
  n1 --> n2
  n1 --> n4
  n5 -->|"yes"| n6
  n3 --> n5
  n4 --> n5
  n7 -->|"pix"| n8
  n9 --> n10
  n7 -->|"card"| n9
  n6 --> n7
  n5 -->|"no"| n7
  n8 --> n11
  n10 --> n11
\`\`\`

Exemplo com execução, pipe pequeno \`order\` = \`{ load }\`, \`{ pay: strategy(sel, { pix, card }) }\`, \`{ notify: when(pred, send) }\`, pix escolhido, notify pulado:
\`\`\`
flowchart TD
  n0(["order<br/>ok 40ms"])
  n1["load<br/>ok 10ms"]
  n2{"pay<br/>ok 25ms → pix"}
  n3["pix<br/>ok 24ms"]
  n4["card<br/>skipped"]
  n5{"notify?<br/>skipped"}
  n6["notify<br/>skipped"]
  n0 --> n1
  n2 -->|"pix"| n3
  n2 -->|"card"| n4
  n1 --> n2
  n5 -->|"yes"| n6
  n3 --> n5
  n4 --> n5
  classDef ok fill:#e8f5e9,stroke:#43a047
  classDef skipped fill:#fafafa,stroke:#bdbdbd,stroke-dasharray:4 2,color:#9e9e9e
  class n0,n1,n2,n3 ok
  class n4,n5,n6 skipped
  linkStyle 1 stroke-width:3px
\`\`\`

---

## 5. Testes

Todos em \`bun:test\`, ao lado do código, salvo a 5.11. Nomes são os títulos dos \`test(...)\`.

### 5.1 \`src/tree.test.ts\`
- \`parentPath walks "/" and ":" boundaries\` — \`"payment:card/auth"\` → \`"payment:card"\` → \`"payment"\` → \`""\` → \`undefined\`; \`"(profile+orders)"\` → \`""\`.
- \`ancestorPaths excludes self and root\`.
- \`isWithin matches self, children and cases but not name prefixes\` — \`isWithin("payments", "pay") === false\`.
- \`mergedChildren fuses same-path chains\` — when→step, step→pipe, when→pipe.
- \`kindChain lists kinds outer to inner\` e \`mergedPolicy prefers the outer node\`.

### 5.2 \`src/events.test.ts\`
- \`returns undefined without observers\` — \`undefined\` e \`[]\`.
- \`dispatches every event to every observer in order\`.
- \`an observer that throws does not stop other observers\`.
- \`an observer that throws does not break the run\` — integração: \`run\` resolve com a saída correta.
- \`an observer returning a rejected promise causes no unhandled rejection\` — registrar \`process.on("unhandledRejection")\` só no teste (o teste pode usar globais do Bun).
- \`capture off: no event carries input or output\` — sink recebe valores, nenhum evento despachado tem as chaves.
- \`capture true: node:start has input and node:end has output, unredacted\`.
- \`capture with redact: values pass through redact with path and side\`.
- \`capture {}: behaves like true\`.
- \`step capture false wins over run capture\`.
- \`step capture false also hides descendants of a nested pipe\` — \`step(sub, { capture: false })\`; nenhum evento \`sub/*\` tem valor.
- \`step redact replaces run redact for the node and its descendants\`.
- \`redact that throws drops the value and keeps the run\`.
- \`output undefined is kept as a captured value\` — \`"output" in event\`.
- \`run:end, node:retry and node:choice never carry values\`.
- \`run:start carries the pipe description when the pipe is given\` — e \`describe\` memorizado (mesma referência em duas execuções).
- \`event without captured value is dispatched as the same object\` — identidade.
- \`installs createSink in runtime\` — \`runtime.createSink === createSink\`.
- \`sync pipe: same event types and paths as the async twin\` — compara a sequência \`type/path/status\`.

### 5.3 \`src/monitor.test.ts\`
Sintéticos (eventos montados à mão com \`checkoutDescription\`):
- \`get returns undefined for an unknown run\`.
- \`run:start builds the tree from description with every node pending\`.
- \`node lifecycle sets running, then ok with duration and attempts\`.
- \`strategy choice is recorded and other cases become skipped\`.
- \`otherwise is resolved when no case matches the choice\`.
- \`when skipped marks the node and its merged target skipped\`.
- \`retry counts attempts and resets descendants of a nested pipe\`.
- \`failedAt points to the first node that ended with error or timeout\`.
- \`parallel failure: failing branch error, siblings aborted\`.
- \`timeout status is recorded\`.
- \`captured values are stored only when present in events\` — \`"input" in node\`.
- \`restored nodes come without node:start and keep status restored\` — e \`resumed: true\` no resumo.
- \`run:end marks still running nodes aborted\`.
- \`keeps the last N runs, evicting the oldest finished first\` — \`limit: 2\`, 3 execuções, uma ainda rodando.
- \`limit below 1 throws RangeError\` — \`0\`, \`-1\`, \`1.5\`.
- \`events for unknown or evicted runs are ignored\`.
- \`a reused runId replaces the previous entry\`.
- \`nested run:start with the same runId and another pipe is ignored\`.
- \`without description, the tree is built lazily from paths\`.
- \`pipes option supplies the description when the event has none\`.
- \`get returns a copy\` — mutar o retorno não muda o próximo \`get\`.
- \`subscribe is called after apply; unsubscribe stops it; a throwing listener is isolated\`.
- \`runs lists summaries oldest first\`.

Integração (pipe real, \`deferred\`):
- \`current answers which step is running mid-run\` — \`raw\` espera um \`deferred\`; antes de resolver, \`current(id)\` = \`["profile/raw", "orders"]\` ou só \`["profile/raw"]\` se \`orders\` já terminou (o teste controla \`orders\` com outro \`deferred\` para ter resultado determinístico: \`["profile/raw", "orders"]\`).
- \`full checkout run ends with every node in a final status\`.
- \`works with pipe.sync\`.
- \`[após Parte 4] resume shows restored nodes and resumed true\`.

### 5.4 \`src/render.test.ts\`
- \`renders the static checkout tree\` — igual ao primeiro bloco da 3.7.
- \`renders statuses from a run view\` — igual ao segundo bloco.
- \`merges same-path chains into one line\`.
- \`shows policy tags in fixed order\`.
- \`shows [sync] on a sync root and [pipe sync] on a sync nested pipe in an async root\`.
- \`formats durations\` — 0 → \`0ms\`, 999.4 → \`999ms\`, 1000 → \`1.0s\`, 12_345 → \`12.3s\`.
- \`error label: name and message, single line, cut at 80 chars\`; \`non-Error values use String()\`.
- \`a node missing from the run renders as pending\`.
- \`running node shows ▶ running without duration\`.
- \`integration: renderTree(checkout.describe()) matches the fixture\` — confirma a forma de \`describe()\` da Parte 1.

### 5.5 \`src/mermaid.test.ts\`
- \`renders the static checkout flowchart\` — primeiro bloco da 3.8.
- \`renders statuses, classes and the chosen edge\` — segundo bloco.
- \`escapes quotes and angle brackets in labels\`.
- \`sync root gets [sync] in the start label\`.
- \`parallel followed by parallel connects every exit to every entry\`.
- \`integration: toMermaid(checkout.describe()) matches the fixture\`.

### 5.6 \`src/testing/clock.test.ts\`
- \`now starts at the given value\` (padrão 0).
- \`sleep resolves only after advancing past its due time\`.
- \`timers fire in due order, ties in creation order\`.
- \`advance fires timers created during the advance when due within the window\` — cadeia \`sleep(100).then(() => sleep(100))\` com \`advance(200)\`.
- \`advance does not fire timers beyond the window\`.
- \`sleep with an already aborted signal rejects with its reason\`.
- \`aborting a pending sleep rejects with the reason and removes the timer\` — \`pending()\` cai.
- \`runAll drains every timer\` e \`runAll throws after 10000 fires\`.
- \`drives retry delays of a real pipe\` — retry \`{ times: 3, delay: 200 }\`; após \`advance(199)\` a tentativa 2 não começou; após \`advance(1)\`, começou.
- \`drives a real timeout\` — passo com \`deferred\` nunca resolvido e \`timeout: 1000\`; \`advance(1000)\` → rejeita com \`StepTimeout\`; \`pending() === 0\` depois.

### 5.7 \`src/testing/walker.test.ts\`
- \`next runs one root step and returns path, output and state\`.
- \`next on the last step returns done true and the pipe output\`.
- \`next after done rejects\`.
- \`until pauses before a root step; state has only previous keys\`.
- \`until a nested path pauses inside the nested pipe with its state\` — \`"profile/raw"\`.
- \`until a path inside a parallel branch lets the sibling continue\`.
- \`until an unknown path rejects with TypeError\`.
- \`until a path that is never reached rejects\` — caso de strategy não escolhido.
- \`parallel stage: next returns the group path and a record of branch outputs\`.
- \`trail lists ended nodes in order with choice on strategies\`.
- \`a failing step makes next reject with the original error\` — \`instanceof\`, \`walker.done\`, \`walker.error\`.
- \`forwards events to user observers and honours capture\` — com \`recordEvents\`.
- \`passes replace and clock through to the executor\`.
- \`a root step with retry pauses once\`.
- \`sync pipe: replays recorded steps with the same API\` — inclusive \`until\` e erro.

### 5.8 \`src/testing/deferred.test.ts\`
- \`resolve settles the promise and sets settled\`; \`reject settles with the reason\`; \`calls after settling are ignored\`.

### 5.9 \`src/testing/record.test.ts\`
- \`records events in order\`; \`of narrows by type\`; \`clear empties the same array\`.

### 5.10 \`src/testing/types.test.ts\` (verificado por \`bun check\`)
\`\`\`ts
const w = walker(checkout, input);
expectType<Input>(w.state.input);
expectType<User | undefined>(w.state.user);
// @ts-expect-error unknown key
w.state.nope;
w.until("profile/raw");
// @ts-expect-error unknown path (só se PathsOf<typeof checkout> for derivável; se for string, apagar este caso e anotar)
w.until("nope");
// @ts-expect-error input of the wrong type
walker(checkout, { wrong: true });
const c: Clock = manualClock();
const o: Observer = monitor();
const r: Observer = recordEvents();
renderTree(checkout.describe(), monitor().get("x")); // RunView | undefined aceito
expectType<Promise<WalkStep<typeof checkout>>>(w.next());
\`\`\`
Com \`expectType\` local: \`function expectType<T>(_: T): void {}\` (não depender de helper da Parte 1). Envolver tudo em \`function _types() { ... }\` para não executar.

### 5.11 \`tests/vitest/\`
- \`package.json\`:
  \`\`\`json
  { "name": "esteira-vitest-examples", "private": true, "type": "module",
    "scripts": { "test": "vitest run" },
    "devDependencies": { "vitest": "^4" } }
  \`\`\`
  (fixar a versão que o \`bun install\` resolver no \`bun.lock\`; se a 4 não existir no momento, a maior estável.)
- \`walker.spec.ts\`: \`walks the checkout step by step\`; \`until stops before payment\`.
- \`run-from.spec.ts\`: \`runFrom("payment", state) skips earlier steps\` (com \`StateAt\` tipado); \`replace swaps a nested node by path\` (\`replace: { "payment:card/capture": () => fakeCapture }\`).
- \`clock.spec.ts\`: \`retry with delay under a manual clock\`; \`timeout under a manual clock\`; \`manual clock still works with vi.useFakeTimers()\` (prova do flush só com microtarefas).
- \`monitor.spec.ts\`: \`current mid-run with a deferred step\`.
- \`render.spec.ts\`: \`renderTree after a failed run\` com \`toBe\` de string exata.
- Imports: \`../../src/index.ts\` e \`../../src/testing/index.ts\`. Rodam em Node (o \`bun run test\` executa o binário do vitest pelo shebang, em Node), o que também prova Node >= 22.

---

## 6. Riscos e decisões em aberto

1. **O monitor precisa de \`describe()\`, mas um observador só recebe eventos.** Decisão: o sink anexa \`description\` ao \`run:start\` (pedido 7.1/7.2). Alternativas mantidas como recuo: \`monitor({ pipes })\` e árvore preguiçosa. Recomendação: aprovar o pedido; o custo é nulo sem observadores e uma referência memorizada com eles.
2. **Walker precisa da árvore compilada a partir do \`Pipe\` público.** Sem \`compiledOf\` (7.3) não há walker. Recomendação: \`compiledOf\` exportado de \`src/pipe.ts\`, lendo uma chave \`Symbol.for("esteira.compiled")\` (resiste a módulos duplicados num bundle).
3. **Instância única de \`runtime\` no build.** Se \`scripts/build.ts\` empacotar \`index\` e \`testing/index\` separadamente sem \`splitting\`, haverá duas cópias de \`runtime.ts\`/\`pipe.ts\`. Recomendação: \`Bun.build\` com os dois pontos de entrada e \`splitting: true\` (7.4); o \`Symbol.for\` do item 2 é a segunda defesa.
4. **\`"sideEffects": false\` derruba a instalação por import.** \`src/index.ts\` importa \`./events.ts\` só pelo efeito; bundlers de quem usa podem removê-lo. Recomendação (7.5): \`"sideEffects"\` listando os módulos que se instalam, ou não declarar o campo.
5. **Walker em pipe síncrono não pode pausar.** Decisão: grava tudo na primeira chamada e reproduz. Recomendação: manter; documentar que os efeitos acontecem de uma vez. Alternativa (rodar estágio a estágio com \`runFrom\`) duplica efeitos e depende de \`StateAt\` em tempo de execução; rejeitada.
6. **Flush do relógio manual só com microtarefas** (100 ticks). Uma cadeia com mais de ~100 \`await\` entre o fim de um \`sleep\` e o próximo não seria vista no mesmo \`advance\`. Recomendação: manter 100 (o executor faz poucas dezenas), e o teste \`advance fires timers created during the advance\` com um passo que faz 20 \`await\` encadeados protege contra regressão. Se falhar com o executor real, subir para 1000.
7. **Herança de \`capture: false\` para descendentes.** O plano mestre só diz "o passo pode desligar". Decisão: herda (privacidade por padrão em \`step(pipe, { capture: false })\`); \`Redact\` do passo substitui a da execução e também herda. Documentar no README.
8. **Erros de observador engolidos em silêncio** dificultam depurar. Recomendação: manter em 0.1 (o contrato diz "não quebra a execução"); se aparecer a necessidade, uma opção \`onObserverError\` em \`RunOptions\` numa versão futura — não pedida agora.
9. **jest não tem suíte.** Configurar jest com ESM e TS exigiria transformador e \`--experimental-vm-modules\`. Recomendação: sem suíte jest em 0.1; garantir por construção (nenhum global de framework, nenhum matcher, nenhum \`setTimeout\` em \`esteira/testing\`, ESM puro) e pelo spec vitest com timers falsos. Revisitar se o Afora rodar jest.
10. **Formato do Mermaid** (\`subgraph id ["título"]\`, \`<br/>\`, \`class\` em subgraph) varia entre versões do Mermaid. Recomendação: validar as duas saídas em mermaid.live no passo A7; se \`class\` em subgraph não pegar, deixar subgraphs sem classe e anotar.
11. **README descreve recursos da Parte 4 antes de ela terminar.** Recomendação: escrever as seções 11 e 12 a partir do plano mestre e reconciliar no B9; o coordenador confere antes do commit final.
12. **\`node\` ausente no \`emit\`** quebraria a precedência de \`capture\` do passo. Se o executor não passar \`node\` em algum evento, o sink cai para a política da execução e dos ancestrais — aceitável, mas pedido em 7.6.
13. **Valores capturados por referência no monitor** podem mudar depois se o passo mutar o objeto. Recomendação: não clonar (\`structuredClone\` falha em funções e perde classes); documentar.
14. **\`src/testing/fixtures.ts\` em \`src/\`** pode gerar \`.d.ts\` em \`dist\`. Baixo impacto; se \`tsconfig.build.json\` aceitar \`exclude\`, pedir a exclusão (7.8).

---

## 7. Mudanças pedidas na seção de contratos

1. **\`runtime.createSink\` recebe o pipe compilado.** Forma: \`createSink?: (observers: readonly Observer[] | undefined, capture: RunOptions<any>["capture"], pipe?: CompiledPipe) => Sink | undefined\`. Quem chama (\`pipe.run\`, \`pipe.runFrom\` na Parte 1; \`resume\` na Parte 4) passa o \`CompiledPipe\`. Motivo: o sink anexa \`description\` ao \`run:start\` para o monitor montar a árvore. O parâmetro é opcional, então a implementação da Parte 3 compila contra o tipo atual.
2. **\`PipeEvent\` \`run:start\` ganha \`description?: Description\`.** Forma: \`{ type: "run:start"; runId; pipe; mode; resumed; at; description?: Description }\`. Preenchido só pelo sink; o executor não muda. Motivo: igual ao item 1. (\`packages/otel\` ignora o campo.)
3. **\`src/pipe.ts\` exporta \`compiledOf\`** (interno, não sai em \`src/index.ts\`). Forma: \`export function compiledOf(pipe: Pipe<any, any, any, any, Mode>): CompiledPipe\`, lendo \`pipe[Symbol.for("esteira.compiled")]\`. Motivo: o \`walker\` chama \`execute\`/\`executeSync\` com \`gate\` e sink próprio.
4. **Build e pacote de \`esteira/testing\`.** \`scripts/build.ts\` (Parte 1): pontos de entrada \`src/index.ts\` e \`src/testing/index.ts\` com \`splitting: true\`. \`package.json\` (coordenador): \`"exports": { "./testing": { "types": "./dist/testing/index.d.ts", "import": "./dist/testing/index.js", "default": "./dist/testing/index.js" } }\`; scripts \`"test:vitest": "cd tests/vitest && bun install && bun run test"\`, \`"example": "bun examples/checkout.ts"\`, \`"example:node": "bun build examples/checkout.ts --target node --outdir .tmp/examples && node .tmp/examples/checkout.js all --plain --fast"\`; \`.tmp/\` no \`.gitignore\`. Nenhuma dependência nova no pacote raiz.
5. **\`sideEffects\`** em \`package.json\`: não declarar \`false\`; usar \`["./dist/index.js", "./dist/*.js"]\` ou omitir. Motivo: a ligação tardia depende de imports por efeito.
6. **Esclarecimentos de semântica do executor** (para a seção de ganchos, Parte 2): os itens 1 a 5 e 7 da 3.1 desta parte — em especial: \`values\` sempre passados em \`node:start\` (input) e \`node:end\` ok/restored (output), independentemente de \`capture\`; \`node\` sempre passado em \`node:*\`; \`gate\` chamado antes de \`node:start\` de todo nó exceto a raiz e aguardado no assíncrono; preparação de opções dentro de \`execute\`/\`executeSync\`.
7. **Esclarecimento de \`Description\`** (Parte 1): item 6 da 3.1 — casos de strategy como \`children\` em ordem com \`otherwise\` por último (caminho \`passo:otherwise\`), alvo de \`when\` como filho de mesmo caminho, grupo \`parallel\` com caminho \`(a+b)\` e os ramos como filhos.
8. **\`tsconfig.json\`** (Parte 1): \`include\` com \`src\`, \`examples\`; \`exclude\` com \`tests/vitest\` (tem \`tsconfig\` próprio e depende de \`vitest\` instalado só lá) e \`.tmp\`. \`tsconfig.build.json\`: excluir \`src/**/*.test.ts\` e \`src/testing/fixtures.ts\`. \`biome.json\`: ignorar \`tests/vitest/node_modules\` e \`.tmp\` (ou \`vcs.useIgnoreFile: true\`).

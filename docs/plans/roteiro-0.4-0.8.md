# Plano: Esteira, de lib tipada a orquestrador operável (0.4 → 0.8, API ainda em teste)

## Contexto

A resenha encontrou um núcleo de boa qualidade, mas com dívidas estruturais e lacunas.

**Dívidas estruturais:**
- `run.ts` e `run-sync.ts` são gêmeos de cerca de 400 linhas cada.
- `frame.ts` virou um módulo-deus (733 linhas, 42 exports).
- `CompiledNode` é um saco de campos opcionais, o que obriga a uns 26 casts.
- `json.ts` tem 1069 linhas, e `types.ts` tem 1578.
- A ligação entre módulos depende de imports com efeito colateral (`runtime.ts`).
- Cada tipo de nó está escrito em cerca de 10 lugares.

**Lacunas:**
- map sobre coleção, `wait` (suspensão), compensação, paralelo com `settle`;
- expressões no JSON;
- versão manual de retrato;
- timeout que deixa trabalho órfão;
- a armadilha do thenable em `{ when, then }`;
- o span do otel não fica ativo durante o passo.

**Objetivo:** chegar a um orquestrador tipado para desenvolvedores. Os fluxos são escritos em TS com inferência completa e operados numa UI (árvore ao vivo, histórico, retomar e aprovar), com um editor em blocos que gera o JSON spec. O código segue **Código Limpo e Arquitetura Limpa**, e a migração roda **rápido**, com agentes em paralelo.

**Decisões do usuário:**
- Continua privada e prepara a abertura no fim.
- **A API ainda está em teste**: tudo fica em 0.x, sem RC nem 1.0. Quebras são permitidas e vão para o CHANGELOG.
- Armazenamento **só por interfaces**, com uma referência em memória para teste e dev.
- Dashboard e editor como pacotes separados.
- Refatorar primeiro.

**Afora:** foi citado só como inspiração para o tipo de integração que a lib deve permitir (ser embutida num framework hospedeiro). **Nenhuma etapa deste plano lê, cita ou modifica `~/dev/afora`**, e não há entregável específico para ele. Os ganchos genéricos da Fase 2.1 (`around`, `noRetry`, `ctx` congelado, erros sem embrulho) servem para qualquer hospedeiro.

**Restrições:**
- Código e README em inglês; planos em português.
- Um commit local por parte verificada, em conventional commits, sem push.

---

## 1. Arquitetura-alvo (Arquitetura Limpa)

As dependências apontam só para dentro. Uma camada nunca importa outra mais externa.

```
src/
  domain/        PURO. Sem I/O, sem relógio, sem Promise obrigatória.
    node.ts        CompiledNode como união discriminada (StepNode | PipeNode | ParallelNode | StrategyNode | WhenNode | MapNode | WaitNode)
    kinds/         KindDef por tipo (shape, compile, children, describe, structure, symbol, spec): uma tabela, sem switch espalhado
    path.ts        regras de nome, separadores, normalizePath (~i), parentPath/isWithin (vindo de tree.ts)
    description.ts, version.ts, status.ts, errors.ts, expr.ts (avaliador seguro)
  declare/       Entrada em TS: pipe.ts, nodes.ts (shapeOf), compile.ts, types/ (tipos públicos de declaração)
  exec/          Casos de uso de execução: engine.ts (escrito uma vez), driver-async.ts, driver-sync.ts,
                 policy.ts, parallel.ts, map.ts, scope.ts, context.ts, emit.ts, failure.ts, checkpoint.ts, restore.ts
  persist/       snapshot.ts, resume.ts, codec, suspensão: casos de uso sobre o retrato
  spec/          Adaptador JSON ↔ domínio: paths.ts, validate.ts, build.ts, serialize.ts, tags.ts
  observe/       Apresentadores: events.ts (sink), monitor.ts (+ applyEvent puro), render.ts, mermaid.ts
  durable/       ports.ts (RunStore, EventStore, Scheduler, Trigger, Transport) + engine.ts (casos de uso sobre as portas)
  testing/       walker, manualClock, memoryStore, contratos de porta
packages/        adaptadores externos: otel, http, ui-model, dashboard, editor, codegen
```

**Regra de dependência:** `domain` ← `declare` ← `exec` ← `persist` / `spec` / `observe` ← `durable` ← `packages/*`.
- Ela é imposta por `src/layers.test.ts`: lê os imports de cada arquivo e falha quando um aponta para fora. Durante a migração há uma lista de exceções que precisa terminar vazia.
- **Ports & adapters:** relógio (`Clock`), observadores, armazenamento e transporte são interfaces declaradas por dentro e implementadas por fora.
- **Fim do late binding:** `pipe.ts` importa os casos de uso direto, e o `package.json` ganha `"sideEffects": false`.

## 2. Regras de Código Limpo (checklist de todo agente, verificado na revisão)
1. Uma responsabilidade por módulo. Meta de no máximo cerca de 300 linhas, e mais que isso exige justificativa. O único teto que não se aplica é o de `declare/types/` (overloads), e mesmo ele fica dividido por assunto.
2. Funções pequenas, com um nível de abstração cada. Nada de **argumento booleano de controle**: por exemplo, `runNode(..., holds)` vira duas funções com nomes próprios.
3. Nada de casts para contornar o modelo: `as CompiledNode`, `as NonNullable<...>` e `as unknown as` ficam fora do código de produção. A exceção é a fronteira de tipos públicos, com `biome-ignore` justificado.
4. Nomes que revelam a intenção. Sem abreviações novas (`f`, `lvl` e `s` só onde já são convenção documentada, como `s` = state).
5. Comentários explicam o **porquê**. O cabeçalho do módulo diz a responsabilidade e a camada.
6. Erros do usuário sobem sem embrulho, e as falhas da lib são classes com `code`.
7. Cada mudança vem com teste. As refatorações só movem código: nenhum teste muda de asserção, só de import.
8. Sem duplicação de regra. Um tipo de nó é definido uma vez, em `domain/kinds/`.

## 2b. API pública mínima e TSDoc

**Hoje:** a raiz `esteira` exporta 13 valores e cerca de 50 tipos, entre eles 20 tipos de spec JSON e `systemClock`, e o `.d.ts` publica todos os módulos internos. Se as Fases 2 a 4 fossem somando exports, a raiz passaria de 30 valores. O plano faz o contrário: **encolhe a raiz e põe o opcional em subpaths**.

### Orçamento por entrada

| Entrada | Valores | Tipos (só os que o usuário precisa nomear) |
|---|---|---|
| `esteira` | **4**: `pipe` (com `.sync` e `.fromJSON`; métodos `run`, `start`, `resume`, `describe`, `toJSON`), `codec`, `failureOf`, `EsteiraError` | **≤ 12**: `Pipe`, `StateOf`, `StateAt`, `StepsOf`, `PathsOf`, `Snapshot`, `RunOptions`, `RunOutcome`, `Context`, `PipeEvent`, `Observer`, `FailureInfo` |
| `esteira/observe` | `monitor`, `renderTree`, `toMermaid` | `RunView`, `MonitorNode` |
| `esteira/spec` | `validateSpec`, `parseExpr`, `specSchema` | `PipeSpec`, `Registry`, `SpecIssue`, `Expr` (os outros cerca de 20 tipos de spec ficam internos) |
| `esteira/durable` (Fase 3) | `createEngine` | `RunStore`, `EventStore`, `Scheduler`, `Transport`, `RunRecord` |
| `esteira/testing` | `walker`, `manualClock`, `deferred`, `recordEvents`, `memoryStore`, `runStoreContract` | os tipos dos próprios helpers |

### Decisões que mantêm a superfície pequena
- **Nós novos são objetos literais, sem helpers**, seguindo a regra que já existe (helpers quebram a inferência):
  - `{ items: { map, run } }`
  - `{ approval: { wait: { validate, deadline } } }`: o tipo do payload vem do `validate`, então não há `wait<P>()`.
  - `{ run, undo }`
  - `{ when, run }`

  Nenhum valor exportado novo por causa deles.
- **Uma classe de erro só:** `EsteiraError` com `code` discriminado.
  - Códigos: `"timeout" | "unmatched-case" | "sync-violation" | "declaration" | "invalid-spec" | "snapshot-mismatch" | "suspended" | "conflict"` (o último entrou na Fase 3, para o CAS do motor durável).
  - Os detalhes vêm tipados por código: `path`, `issues`, `reason`, `snapshot`...
  - Ela substitui `StepTimeout`, `UnmatchedCase`, `SyncViolation`, `DeclarationError`, `InvalidSpec` e `SnapshotMismatch`, além do `Suspended` que estava planejado.
  - Uso: `e instanceof EsteiraError && e.code === "timeout"`.
  - **Os erros do usuário continuam sem embrulho.**
- **Sem helpers de opção:**
  - "Sem retry" é `run(input, { retry: false })`, não `nonRetryable()`.
  - `systemClock` sai do público: o relógio padrão é interno, e `clock` aceita a interface `Clock`.
- **Ferramentas de editor ficam fora do core:** `RegistryManifest`, `scopeAt` e as operações de bloco moram em `packages/ui-model`, não em `esteira`.
- **Internos fora do `.d.ts`:** `stripInternal: true` em `tsconfig.build.json`; o que não é público recebe `@internal`; os módulos internos deixam de ser alcançáveis pelo `exports`.

### Guarda automática
- `tests/api/api.test.ts` gera a lista de exports de cada entrada a partir do `dist/*.d.ts` (com o compilador TS 5.9 que já está nas devDependencies) e compara com `tests/api/api.snapshot.txt`.
- O teste falha se um export aparecer sem atualizar o snapshot, ou se o orçamento da tabela for estourado.
- Todo export novo precisa de uma linha no commit explicando por que não cabe como opção de um export que já existe.

### Política de TSDoc
- **Todo export público tem TSDoc:**
  - resumo em uma frase;
  - `@param` e `@returns` só quando não são óbvios;
  - `@throws` com os `EsteiraError.code` possíveis;
  - `@example` curto em `pipe`, `run`, `start`, `resume`, `fromJSON`, `monitor` e `createEngine`;
  - `@deprecated` com a alternativa;
  - `@see` apontando a seção do README.
- **As chaves dos nós literais são documentadas no tipo:** `retry`, `timeout`, `capture`, `encode`, `map`, `wait`, `undo`, `concurrency`, `settle`... Como não existem funções-helper, o hover do editor nessas chaves é a documentação principal.
- **Código interno:** sem TSDoc obrigatório. Basta o cabeçalho do módulo (responsabilidade e camada) e comentários de porquê, conforme a seção 2.
- **Guarda:** `tests/api/tsdoc.test.ts` percorre os exports e as propriedades das interfaces públicas no `.d.ts` e falha se faltar comentário, ou se faltar `@example` nos pontos de entrada listados acima.

## 3. Portão comum (todo commit)
```
bun test && bun check && bun run check:packages && bun run lint && bun run test:type-perf && bun run smoke \
  && bun run test:otel && bun run test:http && bun run test:ui-model && bun run test:codegen && bun run test:dashboard && bun run test:editor && bun run test:vitest && bun run example -- all --plain --fast \
  && bun run example:workflows && bun run example:errors && bun run test:golden && bun run test:api \
  && bun scripts/bench.ts --compare --threshold=35
```
- Os tetos de type-perf não sobem sem justificativa no commit.
- O bench pode perder no máximo 10% contra a linha de base, medido com a máquina quieta no fim de cada fase. Por commit, a margem é de 35%, porque com carga a medição oscila até ±40% sem mudança de código.
- `tests/golden/` (retratos v1 e specs reais) precisa continuar lendo e retomando.

---

## 4. Como a execução roda com agentes

**Coordenador** (sessão principal, Opus):
- copia este plano para `docs/plans/roteiro-0.4-0.8.md`, para que os agentes leiam as seções em vez de receber tudo no prompt;
- dispara cada onda;
- integra os worktrees;
- roda o portão;
- faz os commits.

**Agentes:**
- Agentes em paralelo usam `isolation: "worktree"` e têm **arquivos donos disjuntos**. Um agente nunca edita um arquivo que não é dele: se precisar, para e relata.
- Agentes sequenciais rodam no próprio repositório.
- **Escolha de modelo:**
  - **Opus** para inferência de tipos (`types`, overloads), semântica nova de execução (executor unificado, map, wait, saga, settle), desenho de portas e motor durável, e codegen tipado.
  - **Sonnet** para mover código sem mudar comportamento, testes e cobertura, adaptadores, docs, pacotes de UI sobre um modelo pronto, e módulos puros bem especificados (expr, http).
- **Revisão:** ao fim de cada onda, um agente Opus revisor (sem worktree) roda o portão e confere a diferença contra a seção 2. O coordenador roda `/code-review high` antes de cada commit de fase.

### Molde de prompt (o coordenador preenche os campos entre <>)
```
Você é um agente de implementação no repositório /Users/hoy/dev/esteira (TypeScript, Bun 1.4.4, TS 7, Biome com tabs,
zero dependências de runtime, ESM, sem imports node:, testes *.test.ts ao lado do código; código e comentários em inglês).
Leia antes: docs/plans/roteiro-0.4-0.8.md, seções 1 (arquitetura), 2 (regras de Código Limpo) e <seção da tarefa>.

TAREFA: <objetivo em 1-3 frases>
ARQUIVOS DONOS (só estes podem ser criados ou editados): <lista/globs>
NÃO TOQUE: <lista>. Se precisar mudar algo fora dos donos, pare e relate o que e por quê.
REUSAR: <funções/arquivos existentes>
CRITÉRIOS DE ACEITE:
- <critério verificável 1>
- <critério verificável 2>
- O portão da seção 3 passa (rode-o inteiro e cole o resumo final).
NÃO faça commit. Ao terminar, responda só com: arquivos alterados; decisões tomadas e o porquê;
o resultado do portão; riscos ou pendências.
```

---

## 5. Ondas

### Fase 1, refatoração (0.4): mesmo comportamento

| Onda | Agente | Modelo | Tarefa | Donos | Aceite |
|---|---|---|---|---|---|
| 0 | A | Sonnet | Montar `tests/golden/` (retratos v1 e specs dos examples e de `src/checkout.fixtures.ts`, com teste que retoma cada um) e `scripts/bench.ts` (o microbench da resenha, com `--compare` contra `bench.baseline.json`) | `tests/golden/**`, `scripts/bench.ts`, `bench.baseline.json`, `package.json` (só scripts) | Golden passam; baseline gravada |
| 0 | B | Sonnet | Escrever `src/layers.test.ts` com o mapa de pastas da seção 1 e uma lista de exceções com as violações atuais; escrever `tests/api/{api,tsdoc}.test.ts` (seção 2b) com o snapshot da API **atual** e a lista de lacunas de TSDoc | `src/layers.test.ts`, `tests/api/**` | Os testes passam, com as listas de exceções explícitas |
| 1 | C | **Opus** | Criar `domain/node.ts` (união discriminada), `domain/kinds/*` (KindDef) e `domain/path.ts` (de `tree.ts` e das regras de nome em `compile.ts:105-130`); mover `compile.ts`, `nodes.ts` e `pipe.ts` para `declare/`; trocar os switch de `describe`, `version`, `render`, `mermaid` e monitor pela tabela | `src/domain/**`, `src/declare/**`, `compile/nodes/describe/version/tree/render/mermaid.ts` | Nenhum cast `as CompiledNode`/`as NonNullable` nesses arquivos; mesmos testes |
| 2 ∥ | D | **Opus** | Executor unificado: `exec/engine.ts` escrito uma vez sobre `Maybe<T>` + `chain(v,k)`, que continua síncrono sem thenable; `driver-async`/`driver-sync` (o `guard()` de `run-sync.ts:78-96` vira regra do driver sync); `policy` e `parallel` parametrizados pelo driver; `frame.ts` dividido em `exec/{scope,context,emit,failure,checkpoint,restore}.ts`; trocar `runNode(holds)` por duas funções | `src/exec/**`, `run.ts`, `run-sync.ts`, `frame.ts`, `policy.ts`, `parallel.ts` (removidos ou movidos) | `run*.ts` e `frame.ts` deixam de existir; cobertura de `exec` ≥ 94%; bench dentro de 10% (se `chain` falhar, plano B com geradores) |
| 2 ∥ | E | Sonnet | Dividir `json.ts` em `spec/{paths,validate,build,serialize,tags}.ts` (fronteiras em 45-111, 142-683, 697-927 e 929-1069) e levar a cobertura de ramos de 87% para 95% ou mais | `src/spec/**`, `json.ts`, `json.test.ts` | Só moveu código; ramos ≥ 95% |
| 2 ∥ | F | **Opus** | Dividir `types.ts` em `declare/types/{core,declare,state,snapshot,spec,options}.ts`, com `types.ts` virando barrel; respeitar as regras A1/A2 (`docs/plans/prova-tipos`) | `src/types.ts`, `src/declare/types/**` | Mesmos números de type-perf, com ±2% de tolerância |
| 3 ∥ | G | Sonnet | Tirar o late binding: `runtime.ts` vira `exec/hooks.ts` (só tipos); `declare/pipe.ts` importa os casos de uso; `index.ts` sem imports de efeito; `"sideEffects": false`; teste de bundle (`pipe().run` sem `toJSON`/`resume`); ajustar `packages/otel`; mover `snapshot`/`resume` para `persist/` e `events`/`monitor` para `observe/` | `runtime.ts`, `index.ts`, `declare/pipe.ts`, `persist/**`, `observe/**`, `packages/otel/**`, `package.json` | `layers.test.ts` com a lista de exceções **vazia** |
| 3 ∥ | H | **Opus** | `{ when, run, ...policy }` como forma nova (`When = Run & { when }`); `{ when, then }` com `@deprecated`; JSON aceita os dois e serializa `run` | `declare/types/declare.ts`, `domain/kinds/when.ts`, `spec/{validate,build,serialize}.ts` (só o caso when), testes de tipos | Testes de tipo novos passam; type-perf dentro do teto |
| 3 ∥ | G2 | Sonnet | Reduzir a API (seção 2b):<br>• criar `EsteiraError` com `code` no lugar das 6 classes, ajustando onde se lança e os testes<br>• subpaths `esteira/observe` e `esteira/spec` no `package.json` e no `scripts/build.ts`<br>• `systemClock` interno<br>• `stripInternal`<br>• TSDoc completo nos exports e nas chaves dos nós<br>• snapshot de API novo dentro do orçamento | `src/domain/errors.ts`, os pontos de `throw`, `src/index.ts` (só exports), `src/observe/index.ts`, `src/spec/index.ts`, `tsconfig.build.json`, `scripts/build.ts`, `tests/api/**` | `api.test` e `tsdoc.test` sem exceções; raiz com 4 valores |
| R | Revisor | **Opus** | Revisar a fase: portão completo, regras da seção 2, módulos com mais de 300 linhas, casts que sobraram | só leitura | Relatório; o coordenador corrige ou reabre a tarefa |

Commits, na ordem: `test: golden + bench + layers`, `refactor: domain nodes and kind table`, `refactor: unify executors and split frame`, `refactor: split json spec`, `refactor: split types`, `refactor!: drop late binding and enforce layers`, `feat: accept { when, run }`.

### Fase 2, nós novos (0.5): tudo em memória
Cada nó entra como um `KindDef` (domínio), mais o tratamento em `exec`, o caso de JSON em `spec`, um símbolo em `observe`, o tratamento em otel, e testes nos dois modos.

| Onda | Agente | Modelo | Tarefa (detalhes no fim da seção) |
|---|---|---|---|
| 4 ∥ | I | Sonnet | **2.1** ganchos de integração: `around`, `retry: false` por execução, `ctx` congelado, otel com span ativo |
| 4 ∥ | J | Sonnet | **2.2** `pipe(name, { version })` e `timeout: { ms, settle }` |
| 4 ∥ | K | Sonnet | **2.3** `domain/expr.ts` (AST JSON, `parseExpr` em Pratt, `evaluate` total, fuzz) e ligação em `spec` |
| 5 | L | **Opus** | **2.4** `parallel` com `settle`, e depois **2.5** `map`, em sequência no mesmo agente, porque dividem `Settled` e paths `~i` |
| 6 | M | **Opus** | **2.6** `wait`, `pipe.start()`, `RunOutcome`, retrato v2 |
| 7 | N | **Opus** | **2.7** compensação (`undo`, `node:undo`, `pipe.cancel`) |
| R | Revisor | **Opus** | Revisão da fase, mais cenários novos em `examples/workflows.ts` e `examples/errors.ts` (Sonnet escreve os exemplos depois da revisão) |

**Especificação dos itens da Fase 2:**
- **2.1:**
  - `RunOptions.around?: (node: NodeInfo, next: () => unknown) => unknown`, com `NodeInfo = { path, name, kind, pipe, runId, attempt }`, sem valores.
  - `RunOptions.retry: false` (sem helper novo).
  - `Object.freeze(ctx)`.
  - Teste `e === original`.
  - O otel usa `around` com `context.with`.
- **2.2:** a versão manual substitui o hash de `domain/version.ts`. Com `settle`, o retry espera o fn abortado terminar.
- **2.3:**
  - Operadores `eq/ne/lt/lte/gt/gte/and/or/not/in/exists`, sobre `$paths` e `{ $literal }`.
  - Um path ausente vale `undefined`, e comparação de tipos diferentes dá `false`.
  - Profundidade máxima de 32.
  - `SpecIssue` `invalid_expr`.
  - Vale em `when`, `strategy` e `map`.
- **2.4:**
  - Os ramos viram `Settled<T> = { ok: true, value } | { ok: false, error }`, e o grupo termina `ok`.
  - O retrato guarda o erro como `{ name, message }`.
  - `resume(..., { rerun: [path] })` reexecuta um ramo.
- **2.5:**
  - `{ items: { map: (s) => list, run: node | pipe, concurrency?: 1, settle? } }`, ou em JSON `{ "map": Expr, "run": NodeSpec }`.
  - A saída é `R[]`; `ctx.index` é novo.
  - Paths `items/~3/x`, com o molde `items/~` em `byPath` e `normalizePath` em todos os pontos de busca.
  - Um registro de retrato por item. Se a lista recalculada tiver outro tamanho, sai `SnapshotMismatch` com a razão `"items"`.
- **2.6:**
  - Literal `{ approval: { wait: { data?, validate?, deadline? } } }`, com o payload tipado pelo `validate`.
  - O status novo é `"suspended"`, e o que não depende do `wait` continua até acabar ou também suspender.
  - `run()` lança `EsteiraError` com `code: "suspended"` (e `snapshot` e `waits`), e `start()` devolve `RunOutcome` sem lançar (para hospedeiros que não querem exceção de controle).
  - A retomada é `resume(snap, { signals: { [path|token]: payload } })`.
  - O retrato passa a `esteira-snapshot/2`, e a v1 continua sendo lida.
- **2.7:**
  - `{ run, undo }`.
  - Na falha, os `undo` rodam em ordem reversa de conclusão, pelo trail, incluindo os restaurados.
  - O erro original continua sendo o que se lança; as falhas de undo vão para `failureOf(e).compensation`.
  - Status `"undone"`, opção `compensate: false`.

### Fase 3, portas duráveis (0.6): só interfaces, mais referência em memória

| Onda | Agente | Modelo | Tarefa |
|---|---|---|---|
| 8 | O | **Opus** | Escrever `durable/ports.ts`:<br>• `RunStore`: `create`, `get`, `update(rec, expectedRevision)` (CAS), `findWait`, `list`<br>• `EventStore`<br>• `Scheduler`<br>• `Trigger`<br>• `Transport`, com `Command` como união JSON<br>Escrever `durable/engine.ts` com `createEngine({ pipes, store, events?, scheduler?, clock? })`, que oferece `start`, `signal`, `retry`, `cancel`, `get`, `list` e `history`. O motor persiste via `onSnapshot` com CAS; a chave de idempotência por passo é `${ctx.runId}:${ctx.path}` (documentada, sem API nova) |
| 9 ∥ | P | Sonnet | Escrever, em `testing/`, as referências `memoryStore`, `memoryEvents` e `manualScheduler`, e as suítes de contrato `runStoreContract` e `schedulerContract` |
| 9 ∥ | Q | Sonnet | Criar `packages/http` com `fetchHandler(engine)` (Web `Request`/`Response` e SSE) e `httpTransport(url)` |
| R | Revisor | **Opus** | Revisar com os cenários de aprovação, prazo, crash depois de N checkpoints e dois workers disputando o CAS |

### Fase 4, UI (0.7): pacotes externos, core sem dependências

Decisão no início da fase: framework React como peer, com o app servido pelo bundler de HTML do Bun.

| Onda | Agente | Modelo | Tarefa |
|---|---|---|---|
| 10 | T | Sonnet | Pré-requisitos: no core, só `applyEvent` (redutor puro, exportado em `esteira/observe`) e `validateSpec`/`specSchema` em `esteira/spec`; em `packages/ui-model`, `RegistryManifest` e `scopeAt(spec, pointer, manifest)` |
| 11 ∥ | U | Sonnet | `packages/ui-model`: operações de bloco imutáveis (`insert`, `move`, `remove`, `wrapInParallel`, `convertToMap`) e árvore viva |
| 11 ∥ | V | **Opus** | `packages/codegen`: `toTypeScript(spec, { imports })`, que quebra em subpipes acima de 12 estágios; teste de equivalência com `fromJSON` sobre os golden |
| 12 ∥ | W | Sonnet | `packages/dashboard`: primeiro a leitura (runs, árvore ao vivo, linha do tempo, mermaid); depois as ações (aprovar `wait`, retry, cancelar), só via `Transport` |
| 12 ∥ | X | **Opus** | `packages/editor`: blocos 1:1, construtor de `Expr`, validação ao vivo por `pointer`; saída só em JSON spec |
| R | Revisor | **Opus** | Revisar e fazer o roteiro manual: criar um fluxo no editor, rodar, aprovar pela UI e ver a árvore ao vivo |

### Fase 5, preparação da abertura (0.8): sem RC, sem 1.0

| Onda | Agente | Modelo | Tarefa |
|---|---|---|---|
| 13 ∥ | Y | Sonnet | Checklist npm (sem publicar):<br>• `exports` de `.`, `./testing` e `./durable`<br>• `files`<br>• provenance<br>• snapshot de API do `.d.ts`<br>• smoke a partir do tarball<br>• build `dist` dos pacotes |
| 13 ∥ | Z | Sonnet | README novo, guias, `docs/comparison.md` (Effect, Temporal, XState, Inngest, com "quando escolher o outro"), `SECURITY.md`, `CONTRIBUTING.md` |
| 14 | AA | Sonnet | `{ when, then }` continua deprecado; removê-lo fica para quando a API se estabilizar. Revisar o CHANGELOG da série 0.x |

Publicar, tirar o `private` de fato ou declarar RC ou 1.0 depende de decisão explícita do usuário, quando a API estiver validada.

---

## 6. Riscos
- **Inferência e type-perf** (agentes F, H, L, M, V): um commit por mudança de união e uma prova nova em `prova-tipos` quando surgir regra nova. **Só Opus mexe em tipos.**
- **Conflito entre worktrees:** donos disjuntos por onda, e o coordenador integra na ordem da tabela. A onda 2 depende da 1 já integrada.
- **Desempenho do executor unificado:** o bench, com plano B em geradores.
- **Retrato v1 para v2 e paths `~i`:** os golden e `normalizePath` em um único lugar (`domain/path.ts`).
- **Escopo da UI:** o dashboard só leitura é entregável sozinho.

## 7. Verificação ponta a ponta
- **Todo commit:** o portão da seção 3.
- **Fim da Fase 1:**
  - `rg "as CompiledNode|as NonNullable" src` vazio;
  - `run.ts`, `run-sync.ts`, `frame.ts`, `json.ts` e `runtime.ts` não existem mais;
  - `layers.test.ts` sem exceções;
  - nenhum módulo de `src/` com mais de 300 linhas, exceto `declare/types/*`, com justificativa;
  - o teste de tree-shaking passa;
  - a raiz `esteira` exporta 4 valores, e `api.test` e `tsdoc.test` passam sem exceções.
- **Fim da Fase 2:** os exemplos de map, aprovação, settle e saga rodam, e os golden v1 retomam.
- **Fim da Fase 3:** as suítes de contrato passam com as referências em memória, e os quatro cenários duráveis passam.
- **Fim da Fase 4:** o roteiro manual da UI, e a equivalência codegen ↔ `fromJSON`.
- **Fim da Fase 5:** `npm pack --dry-run` revisado, e smoke em Node 22 e Bun a partir do tarball.

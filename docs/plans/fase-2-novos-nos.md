# Fase 2: como adicionar um kind (checklist)

Este checklist vale para os agentes de `map` (2.5) e `wait` (2.6). Depois da preparação da 0.4, cada camada tem **uma** tabela por kind (ou por forma de literal/JSON). As tabelas marcadas como *exaustivas* usam um tipo mapeado (`{ readonly [K in NodeKind]: ... }` ou `[S in Forma]`): ao acrescentar o kind em `NodeKind`, ou a forma no tipo de formas, o `bun check` aponta cada tabela que falta preencher. Nada de `switch` novo por kind.

Regra das camadas (`src/layers.test.ts`): `domain` ← `declare` ← `exec` ← `persist` | `spec` | `observe`. Cada tabela importa só da própria camada ou de camadas internas.

## Kind e forma: duas chaves diferentes

- **NodeKind** é o que o nó compilado é (`step`, `pipe`, `parallel`, `strategy`, `when`, depois `map` e `wait`). Domain, exec, persist, observe e a serialização (`toJSON`) são indexados por ele.
- **Forma** é como o nó é escrito. A compilação a partir do literal (`NodeShape`) e a leitura do JSON (`SpecShape`) despacham pela chave que distingue o objeto, porque várias formas compilam para o mesmo kind: uma função e `{ run }` dão `step`; `use`, `value` e `pipe` no JSON dão `step` ou `pipe`.
- Um kind novo normalmente traz uma forma nova nos dois lados: `map` (literal `{ items: { map, run } }`, JSON `{ "map": Expr, "run": NodeSpec }`) e `wait` (literal `{ approval: { wait: {...} } }`).

## 1. domain

- [ ] `src/domain/node.ts`: acrescentar o kind em `NodeKind`, a interface do nó (`MapNode`, `WaitNode`, com `NodeBase<"map">`) e a entrada em `NodeMap`. A partir daqui o compilador cobra todas as tabelas exaustivas abaixo.
- [ ] `src/domain/kinds/<kind>.ts`: o `KindDef` (`src/domain/kinds/def.ts`), com:
  - `children` (ordem da descrição; é o que `index` usa para preencher `byPath`);
  - `functions` (funções do usuário que o nó guarda; entram na versão);
  - `describe` (extras da `Description`: `policy`, `cases`, `pipe`);
  - `structure` (marcas que mudam o formato do retrato: `codec`, `snapshot: false`);
  - `entries` (os nós que um estágio de topo desse kind representa para `runFrom` e `snapshot.at`: o próprio nó, ou os ramos de um grupo).
- [ ] `src/domain/kinds/index.ts`: registrar em `KINDS` (exaustiva).
- [ ] Se o nó tiver campos novos na `Description`, acrescentá-los em `Description` (`node.ts`) e em `DescriptionExtras` (`def.ts`).
- [ ] Se tiver opções de política próprias, revisar `optionsOf` (`node.ts`): hoje só `step` carrega `options`.

## 2. declare (compilação a partir do literal)

- [ ] `src/declare/nodes.ts`: acrescentar a forma em `NodeShape` e em `LITERAL_SHAPES` (exaustiva sobre `LiteralShape`): a `key` que distingue o literal e as chaves que ele aceita (`accepts`). A ordem da tabela é a ordem das chaves nas mensagens de erro (geradas a partir dela).
  - Atenção: em `shapeKeys`, `run` deixa de ser forma quando há `when` (o `run` é o alvo). Uma forma nova que também tenha `run` como alvo (o `map` tem) precisa da mesma exceção ali.
- [ ] `src/declare/compile.ts`: a função de compilação da forma em `COMPILE` (exaustiva sobre `NodeShape`). Um nó que guarda outros nós por valor recebe o compilador como parâmetro (padrão de `src/declare/compile-branches.ts`: `compileWhen`/`compileStrategy` com `Compile`); um módulo novo `compile-<kind>.ts` segue esse padrão. Paths dos filhos: `path/` para estágios, `path:` para casos; o `map` usa o molde `items/~` (com `normalizePath`).
- [ ] Tipos públicos do literal (`src/declare/types/`): a forma em `stage.ts` (união de formas e `OutOf`/`EncOf`), a validação em `check.ts` e, se mudar o estado ou os paths, `state.ts`. TSDoc nas chaves do literal (seção 2b do roteiro). Rodar `bun run test:type-perf`.
  - Uma forma nova com uma chave que outra forma já tem (`run` no `map`) entra na união `NodeV`, e o TypeScript não distingue as formas pelo valor de uma lambda: se a chave comum tiver tipos de função diferentes, as lambdas de `run` de TODOS os nós perdem o tipo contextual (TS7006). O `map` resolve com `run: Function | pipe` (sem assinatura) e confere a função no `Check`; e ganha `map?: never` em `Run`/`When`, para que um `{ map, run }` mal formado não passe como `Run`.
  - Inferência dentro do mesmo literal (o tipo do item no `run` a partir do retorno de `map`) não funciona, como o `encode`/`decode` (prova-tipos 1.3): o item é anotado na lambda.
  - `Added` (`declare.ts`) é o ponto mais caro: uma condicional aninhada ou um alias importado ali custou de 3% a 17%; escrever o tipo por extenso dentro do tipo mapeado (`settle`) saiu mais barato que o original.

## 3. exec

- [ ] `src/exec/kinds.ts`: o trabalho de uma tentativa do kind em `WORK` (exaustiva). Funções que precisam do motor recebem `Runners` (sem import cíclico); o que roda lado a lado vai pelo `Driver` (`d.group`, o grupo genérico de `src/exec/parallel.ts`, usado pelo `parallel` e pelo `map`), para valer nos dois modos. Um nó cujos filhos podem "assentar" (settle) usa `Runners.settled` no lugar de `Runners.stage`.
- [ ] Pontos fora da tabela, que dependem de kind e precisam ser revistos (não são tabela porque estão no caminho quente ou tratam o grupo como estágio):
  - `runTarget` (`src/exec/kinds.ts`): `step` e `when` rodam como alvo, sem eventos próprios; os outros caem em `body`.
  - `nodeWork` (`src/exec/engine.ts`): `when` emite `node:start` antes do predicado.
  - `runAny` (`src/exec/engine.ts`) e `store` (`src/exec/sequence.ts`): só `parallel` não grava saída própria no estado.
  - caminho rápido de `runSequence` (`src/exec/sequence.ts`): só `step` com `fn` e sem política.
  - escolhas retomadas: `presetCase` (`src/exec/restore.ts`) e `choose` (`src/exec/choose.ts`) leem `Internal.choices`.
  - `Level` (`src/exec/state.ts`): um kind que cria um nível próprio (o item do `map`) diz o que o `ctx` mostra (`index`) e como um pipe montado nele recebe entrada e pai (`item`, lido por `runNested`). `newContext`/`levelContext` (`src/exec/context.ts`) copiam esses campos.
  - nós com path concreto diferente do compilado (itens `~i`): `resolveNode` e `compileReplace` (`src/exec/state.ts`) procuram o `replace` pelo path e pelo molde (`normalizePath`).
  - evento próprio: um evento novo entra em `PipeEvent` (`src/declare/types/core.ts`), no `emit.ts`, no `applyEvent` do monitor e no `packages/otel` (o `map` trouxe `node:items`).

## 4. persist (retrato e plano de restore)

- [ ] `src/persist/kinds.ts`: a entrada em `PERSIST_KINDS` (exaustiva):
  - `partial(value)` (opcional): o valor guardado no path do nó diz que ele começou e não terminou (a contagem de itens do `map`); `atOf` e o plano de restore o tratam como não concluído.
  - `choice(node, done, at)` recebe o path do nó na execução (`at`), que difere de `node.path` dentro de um item.
  - `stored`: `false` quando o nó não tem saída própria em `snapshot.state` (como o grupo `parallel`, cujos ramos têm);
  - `choice(node, done)`: a escolha que o resume mantém para um nó não concluído com algo concluído abaixo (o caso de uma `strategy`, `"then"` para um `when`), ou `undefined`. O executor lê essas escolhas em `Internal.choices`.
- [ ] `src/persist/validate-snapshot.ts` só muda se o kind trouxer uma razão nova de `snapshot-mismatch` (o `map` traz `"items"`: tamanho da lista recalculada diferente).
- [ ] `src/persist/restore-plan.ts` só muda se o kind tiver mais de um registro por nó (o `map` tem um por item, em `items/~i`): toda busca em `byPath` passa por `normalizePath` (`restore-plan.ts`, `validate-snapshot.ts`, `snapshot.ts`: `buildSnapshot`, `isExcluded`, `settledPaths`).
- [ ] Saídas guardadas em outra forma (`settle`: `{ ok, value }`/`{ ok: false, error: { name, message } }`): `settledPaths` (`snapshot.ts`) e `decodeValue` (`restore-plan.ts`).
- [ ] `src/persist/snapshot.ts`: `atOf` usa `entries` do domínio; nada a fazer por kind.

## 5. spec (JSON)

- [ ] `src/spec/serialize.ts`: a serialização do kind em `SERIALIZE` (exaustiva sobre `NodeKind`), devolvendo o `NodeSpec` ou `opaque(node, reason)` quando o JSON não consegue expressar (função não registrada). Se surgir razão nova, acrescentá-la em `OpaqueReason`.
- [ ] `src/spec/tags.ts`: um `Tag` novo se o build gerar uma função que o `toJSON` precisa reconhecer (o `map` do JSON é uma `Expr`).
- [ ] `src/spec/validate-shared.ts`: a chave em `SPEC_SHAPES` (ordem das mensagens) e a entrada em `SHAPE_DEFS` (exaustiva sobre `SpecShape`): `accepts` e `takesWhenPolicy` (se pode ser o `run` de um `when` com política).
- [ ] `src/spec/validate-node.ts`: a validação do corpo em `CHECK_BODY` (exaustiva sobre `SpecShape`); filhos são validados por `w.node(...)` com o path deles.
- [ ] `src/spec/build.ts`: o nó de declaração que a forma constrói, em `BUILD` (exaustiva sobre `SpecShape`), normalmente um método novo do `Builder`. O parâmetro `item` diz se o nó está no nível de um item de `map` (lá um `"pipe"` sem `"from"` recebe o item); `when` e `strategy` o repassam.
- [ ] Tipos do JSON em `src/declare/types/spec.ts`: o `<Kind>Spec` (com `Not<Exclude<Kinds, "...">>`) na união `NodeSpec`.
- [ ] Estágio de topo: `stagesOf` (`serialize.ts`) e `Builder.stage` (`build.ts`) tratam `parallel` como forma de estágio, não de nó; só mudam se o kind novo for um estágio (nem `map` nem `wait` são).

## 6. observe e pacotes

- [ ] `src/observe/kinds.ts`: a entrada em `OBSERVE_KINDS` (exaustiva): `render` (tag/label) e `mermaid` (forma do desenho).
- [ ] `src/observe/events.ts` (`captureOf`): só se o kind envolver um alvo que herda o `capture` (como `when` e `{ run: pipe }`).
- [ ] `packages/otel`: usa `Description.kind` como atributo; conferir se o kind precisa de span ou atributo próprio.

## 7. Testes e portão

- [ ] Testes nos dois modos (async e sync) do kind novo, incluindo resume no meio dele e round trip `toJSON`/`fromJSON`.
- [ ] `tests/golden` (`pipes.ts` e os specs) se o kind entrar nos pipes de referência; `tests/api` se algum tipo novo virar público (orçamento da seção 2b).
- [ ] Portão completo (seção 3 do roteiro).

## Notas do `wait` (2.6): o que um kind que interrompe o fluxo toca fora das tabelas

O `wait` seguiu as tabelas acima (`domain/kinds/wait.ts`, `LITERAL_SHAPES`/`COMPILE` com `compile-wait.ts`, `WORK` com `exec/wait.ts`, `PERSIST_KINDS`, `SERIALIZE`/`SPEC_SHAPES`/`SHAPE_DEFS`/`CHECK_BODY` com `validate-wait.ts`/`BUILD` com `build-wait.ts`, `OBSERVE_KINDS`). O que não é tabela por kind, e um próximo kind com semântica de controle (a compensação da 2.7) deve rever:

- [x] **Status novo** (`"suspended"` em `NodeStatus`, `domain/context.ts`): as tabelas `Record<NodeStatus, ...>` de `observe/render.ts` (`SYMBOLS`) e `observe/mermaid.ts` (`ORDER`, `STYLES`) cobram pelo `bun check`; `RunStatus` (`observe/monitor-types.ts`), o `status` de `run:end` (`PipeEvent`, `declare/types/core.ts`) e `emitRunEnd` (`exec/emit.ts`) não são exaustivos e foram estendidos à mão.
- [x] **Sinal que sobe como erro sem ser erro** (`WaitSuspension`, `exec/suspension.ts`): `statusOf` (`exec/failure.ts`) dá o status; `retryDelay` (`exec/policy.ts`) não repete; `runSettled` (`exec/engine.ts`) não o vira `{ ok: false }`; os grupos (`runGroup`/`runGroupSync`, `exec/parallel.ts`) não cancelam os irmãos e o repassam no fim; `observed` (`exec/run.ts`) monta o retrato e lança `EsteiraError` `"suspended"`.
- [x] **Ganchos que precisam existir sem `onSnapshot`**: `analyze(pipe).waits` (`exec/state.ts`) liga a trilha; `createCheckpoint` (`persist/snapshot.ts`) devolve um checkpoint que só registra as saídas; `createSuspend` (`persist/suspend.ts`, novo `Internal.suspend` e terceiro argumento de `makePrepare`) monta o retrato da suspensão. `replace` não pode pôr um `wait` num pipe sem nenhum (os ganchos não existiriam): `TypeError` em `compileReplace`.
- [x] **Retrato**: `SNAPSHOT_FORMAT` (`domain/snapshot.ts`, `"esteira-snapshot/2"`) entra em todo retrato novo, com `suspended` quando há espera; `validate-snapshot.ts` lê a v1 (sem `format`) e confere `suspended` (só caminhos de `wait`). O `VERSION_FORMAT` de `domain/version.ts` (entrada do hash) não muda: o formato do retrato não é a estrutura do pipe, e trocá-lo invalidaria todos os retratos gravados.
- [x] **Resume com dados novos**: `RunOptions.signals` é resolvido em `persist/signals.ts` (path ou token → path; o resto é `"snapshot-mismatch"` com a razão nova `"signal"`) e chega ao executor por `Internal.signals`/`Internal.waiting` (`Frame.signals`/`Frame.waiting`).
- [x] **API**: `pipe.start()` (`declare/pipe.ts`) e `RunOutcome` (`declare/types/outcome.ts`); `RunOutcome` ocupou na raiz o lugar de `EsteiraErrorCode` (orçamento de 12 tipos).

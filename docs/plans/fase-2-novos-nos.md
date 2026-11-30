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

## 3. exec

- [ ] `src/exec/kinds.ts`: o trabalho de uma tentativa do kind em `WORK` (exaustiva). Funções que precisam do motor recebem `Runners` (sem import cíclico); o que roda em paralelo vai pelo `Driver` (como `d.parallel`), para valer nos dois modos.
- [ ] Pontos fora da tabela, que dependem de kind e precisam ser revistos (não são tabela porque estão no caminho quente ou tratam o grupo como estágio):
  - `runTarget` (`src/exec/kinds.ts`): `step` e `when` rodam como alvo, sem eventos próprios; os outros caem em `body`.
  - `nodeWork` (`src/exec/engine.ts`): `when` emite `node:start` antes do predicado.
  - `runAny` (`src/exec/engine.ts`) e `store` (`src/exec/sequence.ts`): só `parallel` não grava saída própria no estado.
  - caminho rápido de `runSequence` (`src/exec/sequence.ts`): só `step` com `fn` e sem política.
  - escolhas retomadas: `presetCase` (`src/exec/restore.ts`) e `choose` (`src/exec/choose.ts`) leem `Internal.choices`.

## 4. persist (retrato e plano de restore)

- [ ] `src/persist/kinds.ts`: a entrada em `PERSIST_KINDS` (exaustiva):
  - `stored`: `false` quando o nó não tem saída própria em `snapshot.state` (como o grupo `parallel`, cujos ramos têm);
  - `choice(node, done)`: a escolha que o resume mantém para um nó não concluído com algo concluído abaixo (o caso de uma `strategy`, `"then"` para um `when`), ou `undefined`. O executor lê essas escolhas em `Internal.choices`.
- [ ] `src/persist/validate-snapshot.ts` só muda se o kind trouxer uma razão nova de `snapshot-mismatch` (o `map` traz `"items"`: tamanho da lista recalculada diferente).
- [ ] `src/persist/restore-plan.ts` só muda se o kind tiver mais de um registro por nó (o `map` tem um por item, em `items/~i`).
- [ ] `src/persist/snapshot.ts`: `atOf` usa `entries` do domínio; nada a fazer por kind.

## 5. spec (JSON)

- [ ] `src/spec/serialize.ts`: a serialização do kind em `SERIALIZE` (exaustiva sobre `NodeKind`), devolvendo o `NodeSpec` ou `opaque(node, reason)` quando o JSON não consegue expressar (função não registrada). Se surgir razão nova, acrescentá-la em `OpaqueReason`.
- [ ] `src/spec/tags.ts`: um `Tag` novo se o build gerar uma função que o `toJSON` precisa reconhecer (o `map` do JSON é uma `Expr`).
- [ ] `src/spec/validate-shared.ts`: a chave em `SPEC_SHAPES` (ordem das mensagens) e a entrada em `SHAPE_DEFS` (exaustiva sobre `SpecShape`): `accepts` e `takesWhenPolicy` (se pode ser o `run` de um `when` com política).
- [ ] `src/spec/validate-node.ts`: a validação do corpo em `CHECK_BODY` (exaustiva sobre `SpecShape`); filhos são validados por `w.node(...)` com o path deles.
- [ ] `src/spec/build.ts`: o nó de declaração que a forma constrói, em `BUILD` (exaustiva sobre `SpecShape`), normalmente um método novo do `Builder`.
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

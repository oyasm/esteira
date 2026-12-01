# Prova de tipos: `needs` em grupos paralelos

Data: 2026-12-01. Branch `refactor/0.4`. Compiladores: TypeScript 7.0.2 (`bun check`, `node_modules/.bin/tsc`) e TypeScript 5.9.3 (`typescript-language-service`, pela API). Números de `bun run test:type-perf` (instanciações; determinísticas).

## Veredito

**Passa com o fecho transitivo.** Um branch com `needs` anota o `s`, e o `Check` confere a anotação contra `StateBefore & { [N in ancestrais]: OutOf<B[N]> }` (outcomes com `settle: true`). Os ancestrais são o fecho transitivo de `needs`: o caso novo custa 2.663 instanciações como consumidor e 10.827 no fonte, e os casos existentes subiram de 0,4% a 2%, dentro dos tetos. Não foi preciso cair para os `needs` diretos.

## Forma

`src/declare/types/stage.ts`:

- `ParallelStage` ganha `needs?: { readonly [branch: string]: readonly string[] }`. A restrição não conhece os nomes dos branches (ela não pode citar o próprio `R`). A forma exata, `{ [K in keyof B]?: readonly Exclude<keyof B & string, K>[] }`, é cobrada pelo `Check`. O `const` dos parâmetros infere os nomes como literais.
- O registro `parallel` aceita `NodeV<S, M> | Annotated<M>`. `Annotated<M>` tem duas assinaturas com parâmetros `never`, uma delas genérica:

  ```ts
  export type Annotated<M extends Mode> = {
  	(state: never, ctx: never): Ret<M>;
  	<_Free>(state: never, ctx: never): Ret<M>;
  };
  ```

  Os parâmetros `never` aceitam qualquer anotação, e um branch `async` num pipe sync continua recusado por `Ret<M>`. As duas assinaturas existem para que o TypeScript não tire dela uma assinatura contextual (`getIntersectedSignatures` desiste quando os parâmetros de tipo diferem). Assim, um branch sem anotação continua tipado por `Fn<S, M>`.

`src/declare/types/check.ts` (A2 intacta: `ParPart` e `KeyedPart` não mudaram):

- `Up<N, X>` são os `needs` diretos, e `Closure<N, A>` repete `A | Up<N, A>` até não entrar nome novo, o que também para num ciclo.
- `BranchOf<R, B, J, V, S>`, **dentro** do tipo mapeado de `parallel`, confere um branch função contra o seu estado: `NeedsState<S, B, Closure<...>, T>` se `J` tem `needs`, `S` se não tem. O segundo caso é necessário porque `Annotated` afrouxou a restrição, e sem ele uma anotação errada num branch comum passaria.
- `needs?: NeedsOf<R, B>` cobra, por chave, que a chave seja um branch (`"esteira: needs names a branch that is not in the group"`), que cada nome seja outro branch (`readonly Exclude<keyof B & string, K>[]`, o que recusa a auto-dependência) e que não haja ciclo (`"esteira: needs forms a cycle through this branch"`).
- Os erros de anotação vêm como `{ "esteira: the branch does not accept its state, the state before the group plus the outputs of what it needs": <estado esperado> }` ou `{ "esteira: the branch does not accept the state before the group": S }`.

`src/declare/types/declare.ts`: **sem mudança.** `Added`, `LastOut` e `Out` continuam com uma chave por branch.

## Variantes descartadas

| Variante | Resultado |
| --- | --- |
| `NodeV<S, M> \| ((state: never, ctx: never) => Ret<M>)` | Branch sem anotação vira `any` implícito (TS7006) nos dois compiladores: assinaturas diferentes numa união não dão tipo contextual |
| `NodeV<S, M> \| Function` | O tipo contextual funciona, mas perde `Ret<M>`: um branch `async` passaria num pipe sync, e o `Check` não conhece `M` |
| Condicional `R extends { needs: infer N }` no topo de `ParCheck` | Avaliado no estágio provisório de toda sobrecarga (A1): +2% a 3% em **todos** os casos, inclusive os sem parallel. "twenty-four chained mixed" (*package*) foi a 54.278, com teto 54.300 |
| O mesmo com `string extends keyof B ? unknown` antes | Ainda +1,9% em "thirty-six chained plain" |
| **Forma final**: o despacho de `needs` dentro do tipo mapeado e numa chave opcional (`needs?`), ambos resolvidos sob demanda | Estágios sem parallel pagam só a restrição (+6 instanciações por chamada em "one stage") |

## Números

Antes = `bun run test:type-perf` nesta árvore, antes da mudança, no mesmo dia.

| Caso | Modo | TS 5.9 antes | TS 5.9 depois | TS 7 antes | TS 7 depois |
| --- | --- | --- | --- | --- | --- |
| one stage | source | 8.288 | 8.465 | 8.869 | 9.048 |
| twelve stages plain | source | 19.254 | 19.523 | 20.843 | 21.114 |
| twelve stages mixed | source | 27.896 | 28.350 | 29.709 | 30.168 |
| checkout | source | 22.011 | 22.310 | 24.148 | 24.452 |
| twenty-four chained mixed | source | 58.787 | 59.631 | 60.836 | 61.685 |
| thirty-six chained plain | source | 71.715 | 72.168 | 73.370 | 73.825 |
| chained checkout types | source | 27.945 | 28.252 | 29.851 | 30.163 |
| **parallel with needs** | source | n/a | 10.179 | n/a | 10.827 |
| one stage | package | 695 | 701 | 695 | 701 |
| twelve stages plain | package | 12.669 | 12.767 | 12.669 | 12.767 |
| twelve stages mixed | package | 21.619 | 21.927 | 21.702 | 22.010 |
| checkout | package | 16.105 | 16.258 | 16.208 | 16.361 |
| twenty-four chained mixed | package | 52.577 | 53.275 | 52.830 | 53.528 |
| thirty-six chained plain | package | 65.197 | 65.479 | 65.197 | 65.479 |
| chained checkout types | package | 22.219 | 22.380 | 21.911 | 22.072 |
| **parallel with needs** | package | n/a | 2.663 | n/a | 2.661 |

- Tempo de checagem do caso novo: 39 ms (TS 7, *source*) e 17 a 40 ms (TS 7, *package*), com a máquina carregada.
- Limites globais: "twelve stages mixed" fica em 30.168 (*source*, teto de 60 mil) e 22.010 (*package*, teto de 35 mil). "twenty-four chained mixed" fica em 53.528 (teto de 70 mil). Todos os tempos do TS 7 ficam abaixo de 0,5 s.
- `CEILING` do caso novo, que é o medido mais 10%: 12.000 (*source*) e 3.000 (*package*). Os tetos dos casos existentes não mudaram.
- Testes de tipos no TS 5.9 (`node docs/plans/prova-encadeamento/run.cjs check ...`), sem diagnósticos:

  | arquivo | instanciações |
  | --- | --- |
  | `src/declare/needs.types.test.ts` | 36.186 |
  | `src/types.test.ts` | 151.700 |
  | `src/chain.types.test.ts` | 227.459 |

## Erros (`src/declare/needs.types.test.ts` sem as diretivas; mesmas linhas nos dois compiladores)

| Caso | Diagnóstico |
| --- | --- |
| `settle` com ancestral anotado como valor, e não como outcome | TS2322, `... & { "esteira: the branch does not accept its state, ...": NeedsState<...> }` |
| tipo errado na anotação (`build: string`) | idem |
| anotação lê um irmão que não está nos `needs` | idem |
| anotação errada num branch sem `needs` | TS2322, `{ "esteira: the branch does not accept the state before the group": S0<Repo, unknown> }` |
| branch com `needs` sem anotação lê o irmão | TS2339 `Property 'build' does not exist on type 'S0<Repo, unknown>'` |
| nome inexistente em `needs` | TS2322 `Type '"nope"' is not assignable to type '"build"'` |
| chave inexistente em `needs` | TS2322, `{ "esteira: needs names a branch that is not in the group": "nope" }` |
| auto-dependência | TS2322 `Type '"test"' is not assignable to type '"build"'` |
| ciclo `a -> b -> a` | TS2322, `{ "esteira: needs forms a cycle through this branch": "a" }`, nas duas chaves |
| branch `async` anotado num pipe sync | TS2322, `... is not assignable to type 'Annotated<"sync"> \| NodeV<...>'` (`SyncValue`) |

## Limitações (para B1 e as docs)

- **Só um branch função tem o estado ampliado no tipo.** Um branch `{ run, ...policy }`, `{ when, run }`, `{ pipe, from }`, strategy ou map com `needs` é tipado pelo estado de antes do grupo. Em runtime ele recebe mais, mas o tipo não mostra. Estender `Annotated` a `Target` afrouxaria a restrição de todo nó e exigiria checar todo `run` no `Check`. Com uma política (`retry`, `timeout`), anotar o `s` dentro de `run` com as saídas dos irmãos falha na restrição, e o branch lê só o estado de antes do grupo. Isso precisa entrar nas docs.
- A saída de um irmão não é inferida dentro do mesmo literal, como o item de `map`. Um branch com `needs` e sem anotação vê só o estado de antes do grupo.
- Os nomes em `needs` precisam ser literais. Um `string[]` é recusado pelo `Check`.
- O tipo recusa ciclos. Mesmo assim, o runtime (passo 2 do plano) precisa validar nome, auto-dependência e ciclo, porque JSON e `fromJSON` não passam pelo `Check`.
- `Annotated` e `needs` são internos: `tests/api` não mudou.

## Comandos

```sh
bun check && bun test src/declare && bun run test:type-perf
node docs/plans/prova-encadeamento/run.cjs check src/declare/needs.types.test.ts src/types.test.ts src/chain.types.test.ts
node docs/plans/prova-encadeamento/run.cjs strip src/declare/needs.types.test.ts   # os erros esperados, por linha (TS 5.9)
```

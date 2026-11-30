# Relatório: prova de tipos do `.pipe(...)` encadeado (Fase 6)

Data: 2026-11-30. Worktree `esteira-0.9-d`, branch `stream/d`. Compiladores do repositório: TypeScript 7.0.2 (`bun check` e `node_modules/.bin/tsc`) e TypeScript 5.9.3 (`typescript-language-service`, pela API). Os números de custo vêm de `bun run test:type-perf` (`tests/type-perf`, modos *source* e *package*). Os demais vêm de `node docs/plans/prova-encadeamento/run.cjs` (ver seção 7).

## 0. Veredito

**PASSA**, com três desvios em relação ao desenho pedido, todos medidos:

1. **A guarda de chave repetida saiu da restrição do estágio e foi para o `Check`.** Com a base genérica `B` dentro de `Guard<...>`, a *declaração* de `Chain` estoura a memória no TS 5.9 (seção 2, V1). Agora a restrição só barra chaves malformadas (`Stage<S, M, unknown>`). A repetição (do prefixo, da mesma chamada ou `input`) é recusada por `Fresh<K, S>` dentro do `Check`. Efeito colateral: todos os casos ficaram **mais baratos** (12 mistos, *package*: 27.533 → 20.645).
2. **`.pipe` não é membro de `Pipe`: é o Plano B.** O declarador e o `.pipe` devolvem `Chained<...> = Pipe<...> & Chainable<...>`. Como membro (propriedade), o `.pipe` funciona nos dois compiladores, mas a primeira atribuição a `AnyPipe` ou o primeiro `satisfies Pipe<E, O>` do programa custa cerca de 49 mil instanciações, contra 3,9 mil antes (seção 2, V4).
3. **A base de `Chain` continua sendo `B`**, o estado inteiro: `S0<E, P>` no declarador, `BaseOf<E, P, Stages>` no `.pipe`. Não existe um `Prev` separado. `Pre` não tem restrição, e `Join<Pre, [...]>` devolve `unknown` quando `Pre` é `unknown` (pipe sem tipos).

| Item do checklist | Resultado |
| --- | --- |
| `s` inline no `.pipe` depois de 12 estágios clássicos: parallel, when, strategy, map (item anotado), wait, `{ pipe, from }`, `ctx.parent` de P | **PASSA** (TS 7 e TS 5.9) |
| Erros dentro do elo: chave do prefixo repetida (keyed e ramo de parallel), chave repetida no próprio elo, Many, Empty, case faltando, passo futuro, chave com `/`, async e timeout em `pipe.sync(...).pipe` | **PASSA**: cada `@ts-expect-error` foi usado e, sem as diretivas, os dois compiladores acusam as mesmas linhas pelo motivo certo (seção 4) |
| Pipe encadeado de 24 estágios: `Snapshot<P>` estreitado por `at` (inclusive `"s20"`), `StepsOf`, `PathsOf`, `StateAt`, `runFrom("s20", ...)` | **PASSA** |
| `satisfies Pipe<E, O>` | **PASSA** na forma direta, sem custo extra com o Plano B (6.718 instanciações no caso mínimo, contra 7.061 antes da mudança) |
| Atribuível a `AnyPipe`, montável como nó (`{ pipe, from }`, direto e em `{ run: { pipe, from } }`), aceito por `createEngine({ pipes })` | **PASSA** |
| Emissão de `.d.ts` de um pipe encadeado de 24 estágios exportado, sem TS7056/TS2742 | **PASSA** com o fonte mapeado (51.456 bytes, sem erros nos dois compiladores, e o `.d.ts` emitido é usado sem erros). Ressalva **pré-existente**: contra o pacote publicado, os dois compiladores dão TS2742/TS2883 (`S0`, `WithParent`), **e o pipe clássico de 12 estágios também dá**, conferido na base sem esta mudança (seção 5) |
| 36 estágios (12+12+12) sem TS2590 | **PASSA** (`plain36` no teste; "thirty-six chained plain" no type-perf) |
| `src/types.test.ts` e todos os testes existentes | **PASSA**. Uma única asserção existente mudou (seção 6) |
| Custo: casos atuais sem subir mais de ~3% | **PASSA**, com uma exceção pequena: "one stage" *package* foi de 605 para 670 (+65 instanciações), o preço da inferência do Output. Todos os outros caíram de 18% a 69% |
| 24 mistos ≤ 70 mil (*package*) e ≤ 500 ms (TS 7) | **PASSA**: 49.357 instanciações e 22 ms (teste novo em `type-perf.test.ts`) |

## 1. Forma final

`src/declare/types/declare.ts`:

```ts
export type Out<O, R> = unknown extends O ? LastOut<R> : O;           // um unknown explícito também infere
type LastOut<R> = R extends { parallel: infer B; settle?: infer T }
	? { [K in keyof B]: [T] extends [true] ? { ok: true; value: OutOf<B[K]> } | { ok: false; error: unknown } : OutOf<B[K]> }
	: OutOf<R[keyof R]>;
type Join<Pre, R extends readonly unknown[]> = Pre extends readonly unknown[] ? [...Pre, ...R] : unknown;
type Fold<St, Acc> = St extends readonly [infer H, ...infer T] ? Fold<T, Acc & Added<H>> : Acc;
export type BaseOf<E, P, St> = Fold<St, S0<E, P>>;

export type Chained<E, O, P, St, M extends Mode> = Pipe<E, O, P, St, M> & Chainable<E, P, St, M>;
export interface Chainable<E, P, St, M extends Mode> {
	/** ...TSDoc com @example */
	readonly pipe: Chain<BaseOf<E, P, St>, E, unknown, P, St, M>;      // os elos não conferem O
}
export interface Chain<B, E, O, P, Pre, M extends Mode> {             // 12 sobrecargas; a n-ésima:
	<const R1 extends Stage<B, M, unknown>, /* ... */ const Rn extends Stage<B & Added<R1> & ... & Added<Rn-1>, M, unknown>>(
		r1: R1 & Check<R1, B, unknown>, /* ... */ rn: Rn & Check<Rn, B & Added<R1> & ... & Added<Rn-1>, O>,
	): Chained<E, Out<O, Rn>, P, Join<Pre, [R1, ..., Rn]>, M>;
}
export type Declarator<E, O, P, M extends Mode> = Chain<S0<E, P>, E, O, P, [], M>;
// PipeFactory.fromJSON devolve Chained<unknown, unknown, unknown, unknown, M>: os estágios do .pipe veem { input: unknown }.
```

`stage.ts`: `Keyed<S, M, G = S>`, `ParallelStage<S, M, G = S>` e `Stage<S, M, G = S>`. `G` é o estado cujas chaves `Guard` recusa. Sem `G`, o tipo público não muda; o declarador passa `unknown`.

`check.ts`: as duas partes de A2 continuam iguais. Cada chave do estágio (e cada ramo de parallel) ganha `& Fresh<K, S>`:

```ts
type Fresh<K, S> = string extends K ? unknown        // estágio provisório (A1)
	: unknown extends S ? unknown                       // estado provisório (any, A1)
	: K extends keyof S ? never : unknown;
```

`core.ts` **não muda**: `Pipe` não ganha membro, e `UntypedPipe` continua com `Stages = unknown`. `src/types.ts` reexporta `BaseOf`, `Chain`, `Chainable`, `Chained` e `Out`, só no barril interno (`@esteira/core` não exporta nada novo).

## 2. Variantes tentadas

**V1: o desenho pedido** (`Chain<B, ...>` com `Stage<B & Added<...>, M>` e a guarda sobre `B`; `.pipe` como propriedade de `Pipe`).
- No TS 7, o arquivo de casos inteiro passa.
- No **TS 5.9, estoura a memória** (heap de 4 GB) já em `src/types.test.ts`, sem nenhum `.pipe`. Basta *declarar* a interface, mesmo sem usá-la. Dados medidos só com `declare.ts` (TS 5.9):

  | sobrecargas | checagem |
  | --- | --- |
  | 8 | 0,6 s |
  | 9 | 1,8 s |
  | 10 | 8,3 s |
  | 11 | estoura a memória |

  - `B extends object`: 6,8 s em 10 sobrecargas.
  - `B extends { input: unknown }` e `S0<E, P> & B`: estoura a memória.
  - **Sem `Guard` na restrição: 0,3 s.**

  Leitura (pelo efeito medido): com `B` genérico, `keyof Guard<B & ...>` é genérico, e o teste A1 de `Added` (`string extends keyof R`) fica adiado. Cada `Added<Ri>` contribui então os dois ramos para a restrição do estágio seguinte, o que dá 2^n. Com `S0<E, P>` concreto (o declarador antigo), `keyof` se resolve e `Added` vira `any` na hora.

**V2: `Chain<Prev, ...>`** (estado `S0 & Prev & Added...`, guarda só sobre `S0 & Added...`, chaves do prefixo recusadas no `Check` por `Clash<keyof R & keyof Prev>`).
- A declaração ficou rápida no TS 5.9 (0,26 s).
- Um **parallel dentro do elo caía para a restrição** nos dois compiladores: `'parallel' does not exist in type 'Empty & Clash<never> & {}'`, mais TS7006 em cascata. Na passada provisória, `keyof B` do ramo é `string`, e `Clash` exigia `never` em todas as chaves do prefixo, o que quebra A1.
- Com `Fresh<K, Prev>` por chave, tudo passou, mas o custo subiu além dos 3%:

  | caso (TS 7) | antes | V2 |
  | --- | --- | --- |
  | *source*: 1 / 12 plain / 12 mixed / checkout | 27.946 / 47.675 / 54.710 / 45.745 | 29.981 / 50.384 / 57.666 / 48.345 |
  | *package*: 1 / 12 plain / 12 mixed / checkout | 605 / 20.336 / 27.533 / 18.635 | 723 / 21.128 / 28.581 / 19.327 |

  Ablações sobre V2 (*source*, TS 7, 12 mistos): sem `Fresh`, −224; sem `Out`, −53; sem `Join`, −201; sem o membro, −28; sem `Prev`, −1.641. Voltar a base para `B` com a guarda sobre `S0 & Added...` deu 57.270 (ainda +4,7%).

**V3: guarda estática na restrição e repetição só no `Check` (forma final).**
- A primeira versão de `Fresh` não tinha `unknown extends S`. No estado provisório (`any`, A1), toda chave parecia repetida, e o repositório ganhou cerca de 30 erros falsos: `'() => number' is not assignable to type 'never'` em `examples/`, `exec/*.test.ts` e outros. Com o teste de `any`, tudo passa.
- O custo caiu muito, porque `Guard<S>` (um tipo mapeado com `as` sobre o estado inteiro, em cada estágio) era a maior parte do preço. Ver a seção 3.

**V4: onde mora o `.pipe`** (sobre V3).
- *Propriedade em `Pipe`* (`readonly pipe: Chain<...>`): a inferência fecha nos dois compiladores. Mas a primeira comparação `Pipe → Pipe` do programa mede a variância de `Pipe`, e agora isso inclui as 12 sobrecargas de `Chain`. Caso mínimo (3 pipes, *package*, TS 7):

  | caso | instanciações |
  | --- | --- |
  | sem atribuição | 2.771 |
  | 1 atribuição a `Pipe<any, ...>` | 51.604 |
  | 3 atribuições | 51.604 (custo único) |
  | `satisfies` | 51.604 |

  Na base sem mudança, 1 atribuição custava 7.061. "chained checkout types" custava 66.802 (*package*). Com `satisfies` em qualquer forma (`Pipe<E, O>`, `Pipe<E, O, unknown, any, "async">`, `Pipe<E, O, any, any, any>`, `Pipe<E, O, unknown, unknown, "async">`), o custo foi o mesmo, porque é a variância e não o alvo. **Este é o gatilho do Plano B.**
- *Plano B* (`Chained = Pipe & Chainable`, forma final):

  | caso (TS 7, *package*) | instanciações |
  | --- | --- |
  | 1 atribuição | 6.718 |
  | `satisfies` | 6.718 |
  | "chained checkout types" | 21.460 |

- *Método em `Chainable`* (`pipe<const R1 ...>(...)`, 12 sobrecargas com `BaseOf<E, P, St>` no lugar de `B`): **também fecha** nos dois compiladores. A regra R2 da prova anterior não reapareceu, provavelmente porque a restrição ficou sem `Guard<S>`. Mas custa mais (*source*, TS 7): "one stage" 11.817 contra 8.803, "twenty-four chained mixed" 61.383 contra 57.322, "chained checkout types" 32.588 contra 29.359. **Ficou a propriedade.**

## 3. Números

Instanciações (tempo de checagem). Tempos do TS 5.9 pela API, numa segunda checagem já aquecida; tempos do TS 7 pelo `Check time`. "antes" é o `bun run test:type-perf` rodado nesta worktree antes da mudança.

| Caso | Modo | TS 5.9 antes | TS 5.9 depois | TS 7 antes | TS 7 depois |
| --- | --- | --- | --- | --- | --- |
| one stage | source | 27.306 | 8.224 (137 ms) | 27.946 | 8.803 (8 ms) |
| twelve stages plain | source | 42.108 | 18.706 (170 ms) | 47.675 | 20.293 (12 ms) |
| twelve stages mixed | source | 48.933 | 26.802 (238 ms) | 54.710 | 28.611 (14 ms) |
| checkout | source | 41.986 | 21.569 (202 ms) | 45.745 | 23.702 (16 ms) |
| twenty-four chained mixed | source | n/a | 55.277 (406 ms) | n/a | 57.322 (29 ms) |
| thirty-six chained plain | source | n/a | 68.007 (252 ms) | n/a | 69.660 (29 ms) |
| chained checkout types | source | n/a | 27.457 (295 ms) | n/a | 29.359 (18 ms) |
| one stage | package | 605 | 670 (44 ms) | 605 | 670 (2 ms) |
| twelve stages plain | package | 20.336 | 12.160 (79 ms) | 20.336 | 12.160 (7 ms) |
| twelve stages mixed | package | 27.450 | 20.562 (113 ms) | 27.533 | 20.645 (10 ms) |
| checkout | package | 18.532 | 15.700 (114 ms) | 18.635 | 15.803 (10 ms) |
| twenty-four chained mixed | package | n/a | 49.104 (170 ms) | n/a | 49.357 (22 ms) |
| thirty-six chained plain | package | n/a | 61.528 (143 ms) | n/a | 61.528 (20 ms) |
| chained checkout types | package | n/a | 21.768 (139 ms) | n/a | 21.460 (13 ms) |

Programa inteiro no TS 5.9 (`run.cjs check`, tsconfig do repo, todos os arquivos que o teste alcança):

| arquivo | antes | depois |
| --- | --- | --- |
| `src/types.test.ts` | 168.583 instanciações, 1,0 s | 145.297, 0,87 s |
| `src/chain.types.test.ts` | n/a | 204.987, 0,94 s |

Os tetos de `CEILING` foram rebaixados para o medido + 10%, com a data e os números antigos no comentário. Os casos novos têm teto. O limite de 70 mil e de 500 ms para "twenty-four chained mixed" virou teste.

## 4. Erros dentro do elo (sem as diretivas; mesma linha e mesmo código nos dois compiladores)

| Caso | Diagnóstico |
| --- | --- |
| `chained.run(input)` sem `parent` | TS2554 `Expected 2 arguments` |
| chave do prefixo (`user`) | TS2322 `Type '(s: ...) => number' is not assignable to type 'never'` |
| chave do prefixo num ramo de parallel | idem |
| chave repetida dentro do elo | idem |
| Many | TS2345, `Property '"esteira: a stage needs exactly one key; ..."' is missing` |
| Empty | TS2345, `'Empty & {}'` |
| case faltando | TS2322, `Property 'card' is missing ... { card: "esteira: missing case" }` |
| passo futuro | TS2339 `Property 'later' does not exist` |
| chave `"a/b"` | TS2322, `... to type 'never'`, mais TS7006 (como antes) |
| async em `pipe.sync(...).pipe` | TS2322, `... is not assignable to type 'NodeV<..., "sync">'` |
| timeout em `pipe.sync(...).pipe` | TS2322, `'number' is not assignable to type 'undefined'` |
| `pipe<E, O>` clássico com o último estágio errado | TS2322, `... & OutErr<string>` |
| `satisfies Pipe<number, string>` de uma cadeia que dá `number` | TS1360 |
| `PathsOf` `"s25"`, `StateAt<L, "s20">`.s20, `Snapshot` em `at === "s20"`/`null` com `snapshot: false` em s20, `runFrom("s25")` | TS2322, TS2339, TS2339, TS2339, TS2345 |

Em `src/types.test.ts` sem diretivas, o TS 5.9 dá os mesmos diagnósticos da base, menos três TS7006 (L136, L138 e L140, chave repetida e `input`). Agora `s` tem tipo contextual também na chave repetida, e o erro principal continua lá. No TS 7 somem os mesmos três TS7006.

## 5. Emissão de `.d.ts`

`node docs/plans/prova-encadeamento/run.cjs dts` emite `fixture-dts.ts` (um pipe exportado de 24 estágios encadeados, mistos, e um clássico de 12) com `@esteira/core` mapeado para `src/index.ts`:
- TS 5.9 e TS 7: **sem erros**, 51.456 bytes;
- um arquivo que importa o `.d.ts` emitido e chama `long.run(1)` e `long.runFrom("s20", ...)` checa sem erros.

Contra o pacote (`node_modules/@esteira/core` apontando para a worktree, resolução pelos `exports`), os dois compiladores dão:
- TS 7: `TS2883 ... cannot be named without a reference to 'S0' / 'WithParent' from '.../dist/types'`;
- TS 5.9: TS2742.

Isso vale **para o pipe clássico de 12 estágios na base sem esta mudança** também (conferido com uma cópia de `HEAD`). É pré-existente: `S0` e `WithParent` aparecem no tipo dos estágios e não são exportados por `@esteira/core`. Não é TS7056. O encadeamento não piora nada aqui. Para a Fase 7/8: exportar esses dois nomes (o orçamento da API conta), ou documentar a anotação.

## 6. Asserções existentes que mudaram

- `src/domain/version.test.ts` L155–156 ("structureOf puts the codec mark on the outer node only"): `encode: (x: unknown) => x, decode: (x: unknown) => x` virou `(x: number) => x` nos dois. O pipe montado `inner = pipe<number>("inner")({ x: (s) => s.input })` tinha Output `unknown` e agora tem `number`, e o `decode` precisa devolver a saída do nó (`CodecCheck`).
- Nenhum `Equal<..., unknown>` de `src/types.test.ts` mudou. O único que existe (`s.legal`, uma wait sem `validate`) continua `unknown`.

## 7. Limitações e riscos

- **Não há runtime.** O tipo promete `.pipe` em todo pipe declarado e em `fromJSON`, mas `pipe.ts` ainda não o implementa: chamar quebra em execução. Os casos de `src/chain.types.test.ts` vivem numa função que nunca roda. A Fase 7 precisa entrar antes de qualquer release.
- `Chained<...>` aparece no hover e no `.d.ts` no lugar de `Pipe<...>`. Um valor anotado como `Pipe<E, O>` (parâmetro de função, por exemplo) não tem `.pipe`. `satisfies` preserva o tipo inferido, então mantém o `.pipe`.
- A mensagem de chave repetida agora mostra o tipo inteiro do estado da lambda (`'(s: {...}) => number' ... 'never'`), e não mais `undefined`. Ficou mais longa, mas sem o TS7006 em cascata.
- `declare.ts` foi de 907 para 967 linhas. O comentário de cabeçalho explica o motivo.
- O sistema continua sensível (A1/A2). As regressões vistas nesta prova vieram de detalhes: `Clash` sobre `keyof B` provisório, e `Fresh` sem o teste de `any`. Qualquer mudança precisa repetir `bun check`, `run.cjs check`/`strip` (TS 5.9) e `test:type-perf`.

## 8. Comandos

```sh
bun check && bun test && bun run lint && bun run test:api
bun run test:type-perf                                        # tabela da seção 3
node docs/plans/prova-encadeamento/run.cjs check              # TS 5.9: src/chain.types.test.ts e src/types.test.ts
node docs/plans/prova-encadeamento/run.cjs strip              # sem as diretivas: os erros esperados, por linha
node docs/plans/prova-encadeamento/run.cjs dts                # emissão do .d.ts (TS 5.9 e TS 7), num diretório temporário
```

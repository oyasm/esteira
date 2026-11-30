# Relatório — forma variádica com nós em objeto literal (Esteira)

Data: 2026-11-29. Diretório: `/private/tmp/claude-501/-Users-hoy-dev/7b4dc3e1-0b9e-4c7e-946f-faf024fef8a0/scratchpad/esteira-proof-2/`.
Compiladores, só leitura, de `/Users/hoy/dev/afora/node_modules`: TypeScript 5.9.3 (`typescript-language-service`, pela API, em `check.cjs`) e TypeScript 7.0.2 (`typescript/bin/tsc`, com `--extendedDiagnostics`). Opções nos dois: `strict`, `noUncheckedIndexedAccess`, `skipLibCheck`, `target/module esnext`, `moduleResolution bundler`, `types: []`.
Toda verificação passou por `run.cjs`, que roda os dois compiladores com limite de 120 s e mata o processo acima de 4 GB de RSS.

## 0. Veredito

| Variante | Resultado |
| --- | --- |
| **A**: forma variádica `pipe<E, O>(nome)(r1, ..., rN)`, valores em **objeto literal** | **Fecha.** Todos os casos de inferência e todos os erros pedidos passam nos dois compiladores, com uma exceção: `encode`/`decode` inline precisam do tipo anotado (`(v: Date) =>`, `(x: string) =>`), ou o auxiliar `codec((v: Date) => ..., (x) => ...)`. Ver 1.3 |
| **A mista**: algum auxiliar continua sendo função (`sub.from`, `when`, `strategy`, `step`, `parallel`) | **Não fecha** do 2º estágio em diante, nem dentro de objeto literal: `'s' is of type 'unknown'` (TS18046). `parallel(...)` como função falha já no 1º estágio |
| **A com assinatura única de tupla** (`<const R extends readonly unknown[]>(...stages: ...)`) | **Não fecha**: o estado dos estágios seguintes não vê as chaves anteriores (TS2339) |
| **B**: custo | **12 overloads são viáveis e baratos**: 12 estágios mistos custam 45.254 instanciações (TS 5.9) / 50.909 (TS 7) contando a checagem da própria biblioteca em `.ts`, e 26.429 / 26.518 com a biblioteca como `.d.ts` (o caso de quem a consome). A checagem leva 0,18 s (TS 5.9) e 0,02 s (TS 7). 16 overloads ainda funcionam; com 24, um pipe misto quebra a partir do 18º estágio com TS2590 |
| **C**: chamadas em sequência `pipe(...)({...})({...})` | **Fecha** em todos os casos, com os auxiliares como função (inclusive `encode`/`decode` com `v: Date` inferido). O paralelo entra como objeto literal `({ parallel: {...}, concurrency: 2 })`; `parallel({...})` como função não fecha |

**Recomendação: A**, com o protótipo `prototype-variadic.ts` (12 overloads). Ver seção 3.

## 1. Variante A — nós como objeto literal na forma variádica

Arquivos: `prototype-variadic.ts` (protótipo, 12 overloads) e `prototype-variadic.test-cases.ts` (casos). Resultado da verificação (rodado):

- TS 5.9.3: 1 diagnóstico, o erro intencional da saída final (linha 103); 66.884–67.062 instanciações; checagem de 241 ms.
- TS 7.0.2: o mesmo diagnóstico, na mesma linha; 71.005 instanciações; `Check time` de 0,024 s.
- Todos os 22 `@ts-expect-error` foram usados (nenhum TS2578). Com as diretivas removidas (`rascunhos/prototype-variadic.test-cases.noexpect.ts`), os dois compiladores dão erro exatamente nas mesmas 22 linhas.

### 1.1 Forma dos nós

| Nó | Forma |
| --- | --- |
| função | `{ user: (s, ctx) => ... }` |
| pipe direto | `{ a: sub }`; a entrada de `sub` precisa aceitar o estado inteiro |
| pipe montado | `{ profile: { pipe: enrich, from: (s) => s.user } }` |
| política | `{ x: { run: alvo, retry: { times, delay }, timeout, encode, decode, codec, snapshot, capture } }` |
| condicional | `{ review: { when: (s, ctx) => ..., then: alvo } }`; `then` aceita função, pipe, `{ pipe, from }` ou `{ run, ... }` |
| strategy | `{ payment: { strategy: (s) => chave, cases: { ... }, otherwise?: nó } }` |
| paralelo | `{ parallel: { ramoA: nó, ramoB: nó }, concurrency: 2 }`; `parallel` vira nome reservado |

### 1.2 Casos de inferência (todos passaram nos dois compiladores; tipos lidos com `/*?*/` no TS 5.9)

| Caso | Onde | Tipo obtido |
| --- | --- | --- |
| `s.input` no 1º estágio | L21 | `S0<{ userId: string }, { tenant: string }>` |
| chave anterior com `Awaited` (`findUser` devolve `Promise<User>`) | L22 | `... & { user: User }` |
| ramos do paralelo veem o estado anterior; as chaves aparecem depois | L22, L23 | `from: (s) => s.user` com `user: User`; depois `{ profile: Profile; orders: Orders }` |
| pipe montado com seletor dentro do paralelo, e função solta (`fetchOrders`) como ramo | L22 | sem erro |
| condicional com saída `T \| undefined` | L24 | `review: Review \| undefined` |
| condicional cujo alvo é um pipe montado | L35–L38 | `w: Payment \| undefined` (conferido com `Equal`) |
| strategy com união literal, saída igual à união dos casos | L24–L27 | seletor `"pix" \| "card"`; `payment: Payment` |
| strategy sobre `string` com `otherwise` | L43–L44 | `z3: string \| number` (conferido com `Equal`) |
| retry/timeout sobre pipe montado dentro de um caso de strategy | L26 | `from: (s) => s.orders` tipado; sem erro |
| encode/decode | L28, L47–L48 | **só com anotação** `(v: Date)`/`(x: string)`, ou `codec((v: Date) => ..., (x) => ...)`, que infere `x: string` |
| `ctx.parent` pelo 3º genérico, no passo direto e dentro do condicional | L11, L23, L52, L53 | `Ctx<... WithParent<{ tenant: string }> ...>` |
| pipe síncrono montado num assíncrono (`{ pipe, from }` e direto) | L56, L58 | `a: number` |

### 1.3 O que falha em A: `encode`/`decode` sem anotação

Com `{ run: (s) => new Date(), encode: (v) => v.toISOString(), decode: (x) => new Date(x) }` (arquivo `a-codec-unannotated.ts`), os dois compiladores dão:

```
L2: TS2322 Type '(v: never) => any' is not assignable to type '((v: never) => any) & ((value: Date) => unknown)'. ... Type 'Date' is not assignable to type 'never'.
L2: TS2339 Property 'toISOString' does not exist on type 'never'.
```

Motivo técnico: o objeto literal é tipado contra a restrição do parâmetro de tipo do estágio, e essa restrição não pode depender do tipo de retorno de `run` no mesmo objeto. Tentei dar a cada estágio parâmetros `V`/`W` inferidos de `run` (inferência dentro da expressão, TS 4.7+): `v` sai `unknown` até no 1º estágio (`rascunhos/probeE.ts` e `rascunhos/probeE2.ts`). No protótipo, `encode`/`decode` sem anotação recebem `never`, o que obriga a anotar. A consistência com a saída de `run` é conferida (casos e17 e e18).

### 1.4 Erros de tipo (todos com `@ts-expect-error` usado; mensagem do TS 5.9, resumida)

| Caso | Linha | Mensagem |
| --- | --- | --- |
| chave repetida | 64 | `Type '(s: any) => number' is not assignable to type 'undefined'` (+ TS7006 em `s`) |
| chave repetida em ramo de paralelo | 66 | idem |
| nome `input` | 68 | idem |
| nome com `/` | 70 | `... is not assignable to type 'never'` |
| record com duas chaves | 72 | `Property '"esteira: a stage needs exactly one key; use { parallel: {...} } for several"' is missing ...` |
| record vazio | 74 | `Property '"esteira: a stage needs exactly one key"' is missing in type '{}'` |
| strategy sem um caso | 76 | `Property 'card' is missing in type '{ pix: () => number; }' but required in type '{ card: "esteira: missing case"; }'` |
| strategy sobre string sem otherwise | 78 | `Property '"esteira: a strategy over string needs otherwise"' is missing ...` |
| leitura de passo que ainda não rodou | 80 | `Property 'b' does not exist on type 'S0<number, unknown>'` |
| função async em `pipe.sync` | 82 | `Type 'Promise<number>' is not assignable to type 'SyncValue'` |
| pipe assíncrono montado em `pipe.sync` | 84 | `The types of '[brand].mode' are incompatible ... '"async"' is not assignable to type '"sync"'` |
| timeout em `pipe.sync` | 86 | `Type 'number' is not assignable to type 'undefined'` |
| concurrency em `pipe.sync` | 88 | `Type 'number' is not assignable to type 'NodeV<..., "sync"> \| undefined'` |
| `retry.delay` em `pipe.sync` (extra) | 90 | `Type 'number' is not assignable to type 'undefined'` |
| pipe montado cujo pai exigido não bate | 92 | `The types of '[brand].needs' are incompatible ... Property 'user' is missing in type 'S0<number, unknown>'` |
| `from` devolve a entrada errada (extra) | 95 | `... is not assignable to type '(state: ...) => Orders'` |
| `encode` que não aceita a saída (extra) | 97 | `Type 'Date' is not assignable to type 'string'` |
| `codec` que não bate com a saída (extra) | 99 | `Property '"esteira: the codec does not match the step output"' is missing ...` |
| pipe direto cuja entrada não aceita o estado (extra) | 60 | `Type 'S0<Orders, unknown>' is missing the following properties from type 'Orders'` |
| **saída final diferente de Output** | **103** | o erro cai **na linha do último estágio**, na propriedade `b`: `Type '(s: ...) => number' is not assignable to type '... & OutErr<string>'` (TS 5.9 e TS 7, `(103,4)`) |

Defeito de ergonomia: nos erros de nome (chave repetida, `input`, `/`) a lambda perde o contexto e aparece um TS7006 junto. O erro principal aponta a chave certa.

### 1.5 Derivados (passaram)

- `StepsOf<typeof checkout>` é `"user" | "profile" | "orders" | "review" | "payment" | "stamp" | "receipt"` (conferido com `Equal`, L108).
- `StateAt<P, "payment">`: `review: Review | undefined` e `orders: Orders` conferidos; `["payment"]` é erro (L113).
- `Snapshot<P>` estreita por `at`: com `at === "receipt"`, o estado tem `stamp: string` (a forma codificada); com `at === "user"`, ler `snap.state.user` é erro (L118).
- `checkout.run(input, { parent })` devolve `Promise<Receipt>`.

### 1.6 Variantes mistas (auxiliares como função) — `m-lib.ts`, `m-cases.ts` (rodado nos dois compiladores)

| # | Forma | Resultado |
| --- | --- | --- |
| M1 | `{ p: enrich.from((s) => ...) }` no 1º estágio / no 2º | 1º: `s` tipado. 2º: `TS18046 's' is of type 'unknown'` |
| M2 | `{ r: when((s) => ..., fn) }` no 2º | TS18046 |
| M3 | `{ pay: strategy((s) => ..., {...}) }` no 2º | TS18046 |
| M4 | `{ pay: step((s) => ..., { retry }) }` no 2º | TS18046 |
| M5 | `parallel({...})` como estágio, no 1º e no 2º | TS18046 nos dois; no 2º também `fetchOrders` é rejeitado |
| M6 | `{ parallel: { p: enrich.from((s) => ...), ... } }` | TS18046 no ramo `.from` |
| M7 | `{ w: { when, then: pay.from(...) } }` e caso de strategy com `pay.from(...)` | TS18046 |

Conclusão: nenhuma chamada de função genérica fecha do 2º estágio em diante, nem aninhada num objeto literal. O auxiliar infere o seu `S` pelo tipo contextual de retorno, e esse tipo depende do parâmetro de tipo do estágio, que ainda não tem candidato. A única função mantida na variante recomendada é `codec(...)`, que não depende do estado.

### 1.7 Assinatura única de tupla — `rascunhos/a-tuple-lib.ts`, `rascunhos/a-tuple-t.ts`

`<const R extends readonly unknown[]>(...stages: { [I in keyof R]: Stage<Before<R, I, S0>, M> })`: o 1º estágio infere, mas o 2º não vê o 1º (`TS2339 Property 'raw' does not exist on type 'S0<{ userId: string; }, unknown>'`, nos dois compiladores). Descartada.

## 2. B — custo dos overloads

Pipe pequeno: 2 estágios de lambdas. Pipe misto: N estágios que alternam função, paralelo com `{ pipe, from }` e `concurrency`, condicional com pipe montado, strategy com `{ run: { pipe, from }, retry, timeout }`, `run` com `encode`/`decode` anotados, e função que lê o passo anterior. Todos sem erro, salvo onde indicado. Para repetir: `node bench.cjs`.

**Biblioteca como `.ts`** (a checagem inclui as declarações da biblioteca, como num monorepo):

| N overloads | Pipe | TS 5.9 instanciações | TS 5.9 checagem | TS 7 instanciações | TS 7 Check time |
| --- | --- | --- | --- | --- | --- |
| 3 | pequeno (2) | 4.002 | 52 ms | 4.451 | 0,002 s |
| 3 | misto (3) | 5.692 | 61 ms | 6.712 | 0,003 s |
| 6 | pequeno | 7.740 | 65 ms | 8.189 | 0,003 s |
| 6 | misto (6) | 14.114 | 91 ms | 16.543 | 0,007 s |
| 8 | pequeno | 12.347 | 79 ms | 12.796 | 0,004 s |
| 8 | misto (8) | 21.947 | 107 ms | 25.359 | 0,007 s |
| 10 | pequeno | 18.758 | 84 ms | 19.207 | 0,008 s |
| 10 | misto (10) | 32.605 | 131 ms | 37.125 | 0,010 s |
| **12** | pequeno | 27.069 | 101 ms | 27.518 | 0,011 s |
| **12** | **misto (12)** | **45.254** | **181 ms** | **50.909** | **0,022 s** |
| 16 | pequeno | 49.775 | 134 ms | 50.224 | 0,019 s |
| 16 | misto (16) | 78.273 | 565 ms | 86.499 | 0,164 s |
| 24 | pequeno | 122.211 | 228 ms | 122.660 | 0,046 s |
| 24 | misto (24) | 177.972 | 1.161 ms | 192.203 | 0,408 s — **14 erros TS2590** |

**Biblioteca como `.d.ts`** com `skipLibCheck` (o caso de quem consome o pacote):

| N | Pipe | TS 5.9 inst. | TS 5.9 checagem | TS 7 inst. | TS 7 Check time |
| --- | --- | --- | --- | --- | --- |
| 3 / 6 / 8 / 10 / 12 / 16 / 24 | pequeno (2) | 3.112 | 41–44 ms | 3.127 | 0,002–0,003 s |
| 3 | misto (3) | 5.373 | 59 ms | 5.388 | 0,003 s |
| 6 | misto (6) | 11.441 | 79 ms | 11.481 | 0,007 s |
| 8 | misto (8) | 15.650 | 88 ms | 15.690 | 0,007 s |
| 10 | misto (10) | 20.956 | 104 ms | 21.045 | 0,012 s |
| **12** | **misto (12)** | **26.429** | **143 ms** | **26.518** | **0,017 s** |
| 16 | misto (16) | 39.240 | 525 ms | 39.402 | 0,173 s |
| 24 | misto (24) | 72.411 | 1.057 ms | 72.670 | 0,421 s — **14 erros TS2590** |

Outras medidas:

- Arquivo de casos completo (`prototype-variadic.test-cases.ts`, 12 overloads, biblioteca `.ts`): 67.062 instanciações / 241 ms (TS 5.9); 71.005 / 0,024 s (TS 7).
- Com 24 overloads, o pipe misto de 24 estágios quebra a partir do 18º estágio: `TS2590 Expression produces a union type that is too complex to represent`.
- Tentativas de reduzir o custo:
  - estado como dobra recursiva `Fold<S0, [R1..Rn-1]>` em vez de intersecções: **pior**, com 59.285 / 92.989 instanciações no misto de 12 (`rascunhos/a-lib-12fold.ts`);
  - sem a validação `Check`: 32.431 / 37.164, ou seja, a validação custa cerca de 13 mil instanciações em 12 estágios;
  - assinatura única de tupla: não infere (1.7);
  - continuação acima de N, `pipe(nome)(r1..r12)(r13..)` (`a2-lib.ts`): funciona; 14 estágios custam 75.750 / 199 ms (TS 5.9) e 71.670 / 0,019 s (TS 7), e o arquivo de casos passa. Ela tem dois problemas, descritos em 4.

**Maior N viável: 12** (medido). O misto de 12 fica em torno de 26 mil instanciações para quem consome um `.d.ts` e de 45 a 51 mil com a fonte, com menos de 0,2 s de checagem no TS 5.9 e 0,02 s no TS 7. Com a biblioteca em `.ts`, o TS 7 passa de leve (50.909) o limite de 50.000 do plano mestre; com `.d.ts` fica bem abaixo. 16 ainda funciona, mas a checagem passa de 0,5 s no TS 5.9. Acima de 12, a saída continua sendo aninhar pipes (`{ pipe: sub, from }`).

**Por que V3 explodia e esta variante não** (rodado, só TS 5.9, limite de 30 s): a biblioteca antiga (`v1-lib12.ts`) com 12 overloads estoura a memória (cerca de 3,8 GB em 8 s) já num pipe de 2 estágios, com ou sem `& One<R>` no parâmetro (`v1-t1-12.ts`, `v1-t1-12plain.ts`). No mesmo arquivo:
- trocar o `Added` condicional (`R extends Parallel<infer T> ? ... : ...`) por um tipo mapeado simples faz cair para 3.807 instanciações;
- tirar o `Guard<S>` faz cair para 1.766;
- deixar no `Guard` só a parte `{ [K in keyof S]?: never }` mantém a explosão.

A explosão vem do `keyof` do estado provisório `S0 & Added<R1> & ... & Added<R11>` quando cada `Ri` ainda é a sua restrição (uma união). Na variante recomendada esse estado provisório é `any` (regra A1). A ablação confirma: sem a regra A1, o mesmo protótipo com 12 overloads quebra o TS 5.9 (`RangeError: Invalid array length` em `createUnionOrIntersectionProperty`, `ablacoes/abl-noLoose.ts`), e o TS 7 passa de 4 GB e é morto.

## 3. Recomendação: variante A

Arquivo do protótipo: `/private/tmp/claude-501/-Users-hoy-dev/7b4dc3e1-0b9e-4c7e-946f-faf024fef8a0/scratchpad/esteira-proof-2/prototype-variadic.ts`. Casos: `/private/tmp/claude-501/-Users-hoy-dev/7b4dc3e1-0b9e-4c7e-946f-faf024fef8a0/scratchpad/esteira-proof-2/prototype-variadic.test-cases.ts`.

```ts
import { codec, pipe } from "esteira";

const enrich = pipe<User, Profile, { user: User }>("enrich")(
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
	{ review: { when: (s) => s.profile.score < 50, then: awaitReview } },              // Review | undefined
	{ payment: { strategy: (s) => s.orders.method, cases: {                            // exaustivo sobre a união
		pix: payPix,
		card: { run: { pipe: pay, from: (s) => s.orders }, retry: { times: 3, delay: 200 }, timeout: 2_000 },
	} } },
	{ stamp: { run: (s) => new Date(), encode: (v: Date) => v.toISOString(), decode: (x: string) => new Date(x) } },
	{ receipt: (s) => build(s.user, s.payment) },
);
```

(No arquivo de casos, o mesmo exemplo é declarado com `pipe<{ userId: string }, Receipt, { tenant: string }>` e o condicional também lê `ctx.parent.tenant`.)

Regras que fizeram fechar. Cada uma veio de uma variante que falhou; as marcadas "ablação" foram retiradas do protótipo final e a falha foi reproduzida.

- **A1. Estado provisório `any`** (ablação). `Added<R>` devolve `any` quando `R` ainda é a restrição (`string extends keyof R`). Na primeira passada da escolha de overload, o TypeScript confere os argumentos que não são sensíveis a contexto (`fetchOrders`, `{ pipe: enrich }`, `concurrency: 2`) contra a assinatura instanciada com os genéricos provisórios, que são as restrições. Sem A1, um valor que não é lambda num estágio posterior é recusado, o overload é descartado e `R1` cai para a restrição (`s.user` some). Com 6 overloads, sem A1, foram 13 erros; com 12, os dois compiladores explodem. É também a causa provável de V3.
- **A2. Validação no parâmetro, em duas condicionais distributivas** (ablação). `rN: RN & Check<RN, Estado, M, O | unknown>`, com `Check = ParPart<R> & KeyedPart<R>`: cada parte é `R extends { parallel: any } ? X : unknown` (ou o inverso). Uma condicional única com dois ramos não triviais faz `R` cair para a restrição: 22 diagnósticos na ablação. `[keyof R] extends [never]` e `IsUnion<keyof R>` dentro dessas partes funcionam.
- **A3. Nós em objeto literal, não chamadas genéricas** (variantes mistas, 1.6). O objeto recebe o tipo contextual direto da restrição do estágio, como a lambda solta de V1.
- **A4. Paralelo como `{ parallel: {...}, concurrency }`**, com `parallel` reservado no `Guard`; `parallel(...)` como função falha (M5).
- **A5. Pai como chave fantasma de símbolo no estado** (`WithParent<P>`, herdado de V5/R3), com `ctx: Context<ParentOf<S>>` e um `needs` contravariante no tipo do pipe para conferir a montagem.
- **A6. `Guard` ignora assinaturas de índice** (`[K in keyof S as string extends K ? never : K]`), porque o estado provisório é `any`. Sem ablação isolada.
- **A7. Saída final conferida no último parâmetro** de cada overload (`OutOk<OutOf<R[K]>, O>`). O erro aparece na linha do último estágio, não em `run`.
- **A8. Codec com tipo anotado**, ou `codec(encode, decode)`, que só depende de `V`/`W` e infere o `x` do `decode`. Limitação de A (1.3).
- **A9. Até 12 overloads**, com o estado como intersecção `S0 & Added<R1> & ...` (a dobra recursiva custa mais).

O que muda em relação ao plano mestre: `step`, `when`, `strategy`, `parallel` e `.from` deixam de ser funções e viram formas de objeto (`run`, `when`/`then`, `strategy`/`cases`/`otherwise`, `parallel`/`concurrency`, `pipe`/`from`). `codec` é a única função auxiliar. `encode`/`decode` precisam do tipo anotado.

## 4. C — chamadas em sequência (reserva)

Arquivos: `c-lib.ts` e `c-cases.ts`. É o V5 (`prototype-chain.ts` da prova anterior) com o método `.step` trocado por uma assinatura de chamada no próprio pipe, e o `.parallel` trocado pelo objeto `{ parallel, concurrency }` aceito na mesma chamada.

- **Fecha nos dois compiladores**: 0 diagnósticos, todos os `@ts-expect-error` usados, e `v: Date`/`x: string` inferidos no `step(fn, { encode, decode })`. Os auxiliares continuam funções: `step`, `when`, `strategy`, `sub.from`.
- Dois ajustes sobre V5 foram necessários:
  - `when(pred, awaitReview)`, com função declarada fora (não lambda), inferia `S` pelo parâmetro de `awaitReview` (`{ user: User }`), e o predicado perdia `s.profile`. Correção: `node: (state: NoInfer<S>, ...) => R` no overload de função.
  - O `otherwise` de `strategy` não dava tipo a `s` (TS7006). Correção: `options?: O & { otherwise?: Slot<S, Mode> }`.
- `parallel({...})` como argumento (`c1-lib.ts`, `c1-cases.ts`): **não fecha**. `'s' is of type 'unknown'` já no 1º estágio, e `fetchOrders` é recusado.
- A saída final diferente de `Output` dá erro na chamada de `run`, como em V5.
- Custo, misto (biblioteca `.ts` / `.d.ts`): 12 estágios, 9.121 / 8.547 instanciações (TS 5.9) e 9.333 / 8.545 (TS 7); 24 estágios, 22.806 / 22.232 e 23.020 / 22.232; checagem de no máximo 0,015 s no TS 7. Não há limite de estágios.
- É a reserva mais próxima da forma original: `pipe<E, O>("x")({...})({...})` mantém um record por estágio, só troca as vírgulas por `)(`.

Sobre a continuação `(r1..r12)(r13..)` de A (`a2-lib.ts`): ela torna o pipe chamável, e um pipe chamável passa a casar com a forma "função". Com isso, um pipe direto cuja entrada não aceita o estado deixou de dar erro (`a2-callable-risk.ts`; no arquivo de casos, TS2578 na linha 59). Tentar excluir isso com `Fn & { [brand]?: never }` faz os dois compiladores passarem de 4 GB (`a2-lib-fnbrand-explodes.ts`). Além disso, `a2-lib.ts` só fecha com uma marca extra na união dos estágios (`NoStage`); sem ela, o arquivo de casos estoura a memória. Em C o problema do pipe chamável não aparece: o caso equivalente dá erro, como deve (`c-callable-risk.ts`).

## 5. O que foi verificado e o que é suposição

**Verificado (rodado, com os números acima):**
- todos os casos das seções 1.2, 1.4 e 1.5 no protótipo final, nos dois compiladores, com os mesmos diagnósticos nas mesmas linhas;
- variantes mistas (1.6), assinatura de tupla (1.7) e codec sem anotação (1.3);
- tabelas de custo de B (`node bench.cjs` reproduz as linhas de 3 a 12; as de 16 e 24 estão em `bench/` com os mesmos arquivos, mas fora da lista do `bench.cjs`);
- ablações de A1 e A2 sobre o protótipo final de 12 overloads (`ablacoes/`);
- a explosão de V3 reproduzida e isolada (só TS 5.9 na bisseção);
- C completa (`c-cases.ts`), C com `parallel()` função, e A2 com o seu problema.

**Suposição (não verificado):**
- O mecanismo descrito em A1 e A2 (primeira passada de `chooseOverload` com `SkipContextSensitive`; mapeador que fixa genéricos) é a minha leitura do comportamento observado. Não li o código do compilador nesta sessão; as regras valem pelo efeito medido, não pela explicação.
- A regra A6 (`Guard` com `as`) não teve ablação isolada.
- Robustez: o sistema é sensível. Mudanças pequenas (marca na união, forma da checagem, `Fn & {...}`) alternam entre funcionar, perder a inferência e explodir a memória. Qualquer mudança no protótipo precisa repetir `run.cjs` e `bench.cjs`.
- Não foram testados: `PathsOf`, `replace`, `runFrom` tipado, emissão de `.d.ts` do protótipo (eu só renomeei a fonte para `.d.ts`), legibilidade das mensagens no editor, `bun check`, caso assíncrono dentro de strategy em `pipe.sync`, `snapshot: false` refletido em `Snapshot`, e um pipe chamado `concurrency` sozinho num estágio.
- O `Snapshot` do protótipo é simplificado: estado por estágio do nível raiz, com os valores na forma codificada, sem os níveis aninhados.

## 6. Comandos para repetir

```sh
cd /private/tmp/claude-501/-Users-hoy-dev/7b4dc3e1-0b9e-4c7e-946f-faf024fef8a0/scratchpad/esteira-proof-2
node run.cjs prototype-variadic.test-cases.ts      # A: TS 5.9 + TS 7; esperado: só o erro intencional da linha 103
node bench.cjs                                     # B: tabela de custo (A com 3..12 overloads, .ts e .d.ts; C)
node run.cjs c-cases.ts                            # C: esperado 0 diagnósticos
node run.cjs m-cases.ts                            # A mista: esperado TS18046 a partir do 2º estágio
NOQ=1 node run.cjs ablacoes/abl-noLoose.ts         # ablação de A1: TS 5.9 RangeError, TS 7 morto acima de 4 GB
```

`run.cjs` aceita um 2º argumento (`5` ou `7`) para rodar um compilador só; `LIMIT_S` e `LIMIT_MB` mudam os limites; `NOQ=1` não imprime os tipos `/*?*/`; `MSG=n` corta as mensagens em n caracteres.

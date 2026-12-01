# Demo do CLI da esteira

Uma loja de mentira (`loja.ts`) com cinco pipes, e entradas prontas em `dados/`. Rode tudo **dentro desta
pasta** e num **terminal de verdade** (iTerm, Terminal.app, VS Code): é lá que aparecem as cores, a execução
ao vivo e as perguntas. Num pipe (`| cat`) ou no CI a saída é texto puro, de propósito.

```sh
cd examples/demo
alias es="bun ../../packages/cli/src/main.ts"     # ou, da raiz do repo: bun run demo -- <comando>
```

| Pipe        | Mostra                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------- |
| `pedido`    | etapas em paralelo, escolha do pagamento, retry no cartão, undo da reserva, e-mail condicional |
| `lote`      | `map` com 12 entregas, 3 de cada vez: a barra de progresso ao vivo                             |
| `reembolso` | espera a aprovação de uma pessoa e retoma com a resposta                                       |
| `relatorio` | pipe síncrona                                                                                  |
| `frete`     | funções registradas: vira uma spec JSON completa                                               |

## 1. A porta de entrada (1 min)

```sh
es                      # a tela inicial: escolha loja.ts → pedido → rodar → dados/pedido/pix.json (ela só oferece os arquivos da pipe escolhida)
```

Tudo por setas e digitando para filtrar. No fim ela mostra o comando equivalente ("o mesmo que: esteira run …").

## 2. Ver antes de rodar

```sh
es list loja.ts
es tree loja.ts --pipe pedido
es mermaid loja.ts --pipe pedido --open          # o diagrama no navegador
```

## 3. Um pedido que dá certo, e outro que precisa de retry

```sh
es run loja.ts --pipe pedido --input @dados/pedido/pix.json
es run loja.ts --pipe pedido --input @dados/pedido/cartao-instavel.json   # o cartão falha uma vez: attempts=2
```

Repare: o paralelo (perfil, estoque, frete) rodando junto, o caso escolhido (`→ pix`), os casos pulados e
o e-mail que só roda quando o pedido tem um.

## 4. Quando dá errado

```sh
es run loja.ts --pipe pedido --input @dados/pedido/cartao-recusado.json --save falha.snapshot.json
```

O cartão é recusado nas 3 tentativas, a reserva de estoque é **desfeita** (`↶ desfeito`), e a caixa
vermelha diz onde foi: `pedido › pagamento:cartao  tentativa 3`. O snapshot guarda onde parou:

```sh
es snapshot falha.snapshot.json                 # o que ele guarda
es snapshot falha.snapshot.json loja.ts --open  # a mesma execução desenhada no navegador
```

Falta de estoque, num ramo do paralelo: `es run loja.ts --pipe pedido --input @dados/pedido/sem-estoque.json`.

## 5. A barra de progresso

```sh
es run loja.ts --pipe lote --input @dados/lote/12-entregas.json
es run loja.ts --pipe lote --input @dados/lote/com-erro.json     # a e07 falha e cancela as outras
```

Aperte **Ctrl+C** no meio do lote: a execução é abortada e o resumo mostra o que ficou.

## 6. Uma pessoa no meio do caminho

```sh
es run loja.ts --pipe reembolso --input @dados/reembolso/pedido-p1001.json
```

A execução para em `aprovacao` e o CLI pergunta a resposta. Digite
`{"aprovado": true, "por": "Marina"}` (ou `@dados/respostas/aprovar.json`) e ela continua de onde parou. Tente antes `{"aprovado": "sim"}` (ou só `true`): a
validação recusa, o erro aparece embaixo do campo e a pergunta volta; nada rodou e a execução continua esperando.

Fora do terminal (um job, outra máquina), o mesmo fluxo em dois passos:

```sh
es run loja.ts --pipe reembolso --input @dados/reembolso/pedido-p1001.json --plain --save espera.snapshot.json
es resume loja.ts --snapshot espera.snapshot.json --signal aprovacao=@dados/respostas/recusar.json
```

## 7. Pipe como dado

```sh
es json loja.ts --pipe frete --strict --out frete.spec.json      # a pipe vira JSON
es validate frete.spec.json --registry loja.ts
es run frete.spec.json --registry loja.ts --input @dados/frete/carrinho.json
es json loja.ts --pipe pedido                                    # funções inline ficam opacas, e ele explica
```

## 8. Para scripts, para o shell, em outro idioma

```sh
es run loja.ts --pipe relatorio --input @dados/relatorio/semana.json --json | jq .output
es tree loja.ts --pipe pedidp                    # você quis dizer "pedido"?
es run loja.ts --pipe pedido --input @dados/pedido/pix.json --lang en
eval "$(es completion zsh)"                      # autocompletar, inclusive os nomes das pipes
```

## Os dados

| Arquivo                         | Para                                                   |
| ------------------------------- | ------------------------------------------------------ |
| `dados/pedido/pix.json`         | `pedido`: tudo certo, cliente ouro, com e-mail         |
| `dados/pedido/cartao-instavel.json`      | `pedido`: o cartão falha na 1ª tentativa e passa na 2ª |
| `dados/pedido/cartao-recusado.json`    | `pedido`: cartão recusado sempre; a reserva é desfeita |
| `dados/pedido/sem-estoque.json` | `pedido`: falta moletom; o paralelo falha              |
| `dados/lote/12-entregas.json`               | `lote`: 12 entregas                                    |
| `dados/lote/com-erro.json`      | `lote`: a entrega e07 falha                            |
| `dados/reembolso/pedido-p1001.json`          | `reembolso`                                            |
| `dados/respostas/aprovar.json`      | resposta para `--signal aprovacao=@...`                |
| `dados/respostas/recusar.json`      | resposta para `--signal aprovacao=@...`                |
| `dados/relatorio/semana.json`          | `relatorio`                                            |
| `dados/frete/carrinho.json`              | `frete` (e a spec `frete.spec.json`)                   |

# Publicação: o que falta (0.8, sem publicar)

Estado: o pacote raiz `esteira` continua `"private": true`. Nada aqui publica, cria RC ou muda a versão. O objetivo é que, no dia em que o usuário decidir abrir, falte só remover `private`, preencher `repository`/`homepage`/`bugs` e rodar o publish.

## Pacote raiz (`esteira`)

Pronto para publicar, verificado por scripts:

- `bun run pack:check`: roda o build, `npm pack --dry-run --json` e confere que o tarball tem só `dist/**`, `README.md`, `LICENSE`, `CHANGELOG.md` e `package.json`; que cada alvo de `exports` (`.`, `./observe`, `./spec`, `./durable`, `./testing`, `./package.json`) está no tarball; que nenhum `.test`, `.fixtures` ou `.tmp` entrou; e que os exports dos `.d.ts` gerados em `dist` batem com `tests/api/api.snapshot.txt`. Imprime o tamanho.
- `bun run smoke:tarball`: empacota, instala o `.tgz` num projeto vazio (`npm install --ignore-scripts`, com `bun add` como reserva) e roda um `.mjs` no Node >= 22 e no Bun, importando as cinco entradas e executando um pipe, um monitor e um `createEngine` com `memoryStore`.
- Snapshot de API: `tests/api` compara os exports a partir do fonte; `pack:check` repete a comparação sobre o `.d.ts` publicado, então um vazamento ou um `stripInternal` quebrado aparece nos dois lados.

Pendente (decisão do usuário, não inventar):

- Remover `"private": true`.
- `repository`, `homepage`, `bugs`: não há URL definida; ficam ausentes.
- Versão (`0.1.0` no `package.json` hoje) e escolha do nome no registro (checar disponibilidade de `esteira`).
- Decidir se `engines.bun` deve continuar (o pacote roda em Node >= 22 e Bun).
- `npm publish --provenance` exige CI; definir onde.

## Pacotes `packages/*`

Hoje todos têm `"private": true` e `exports` apontando para fonte TS (`"." : "./src/index.ts"`). Isso só funciona dentro do workspace com Bun. Para publicar cada um falta, em comum:

1. Build próprio (`dist` com JS + `.d.ts`), no estilo de `scripts/build.ts` do raiz (transpilar sem empacotar, reescrever imports com `.js`, `tsc` para declarações); `exports` com `types`/`import`/`default` para `./dist`.
2. `files`, `sideEffects`, `engines`, `license`, `keywords`, README e LICENSE próprios.
3. Trocar `peerDependencies: { esteira: "*" }` por faixa real (`^0.x`) depois que o raiz publicar; `workspace:*` em `dependencies` precisa virar versão.
4. Um `pack:check` e um smoke de tarball por pacote (reaproveitar os scripts do raiz parametrizando o diretório).
5. Snapshot de API por pacote (hoje só o raiz tem).

Por pacote:

| Pacote | Particularidades |
|---|---|
| `esteira-otel` | Peer `@opentelemetry/api ^1.9.0`. Só TS puro: build simples. Testes de contrato já rodam com `test:otel`. |
| `esteira-http` | Só Web APIs (`Request`, `Response`, `fetch`); sem peers além de `esteira`. Build simples. Documentar que não há autenticação. |
| `esteira-ui-model` | Puro, sem framework. Build simples. Base do editor, publicar antes dele. |
| `esteira-codegen` | Puro; o teste de equivalência usa `tsc` (devDependency), não vai no tarball. Build simples. |
| `esteira-dashboard` | React 19 (peers `react`, `react-dom`) e JSX/TSX: o build precisa transpilar JSX (`jsx: react-jsx`), incluir o CSS próprio (`DashboardStyles` é em JS, ok) e excluir `app/` (servidor de dev com `Bun.serve`). Depende de `esteira-http` só no app, não na lib. |
| `esteira-editor` | React 19, JSX, depende de `esteira-ui-model` (publicar antes e trocar `workspace:*`). Excluir `app/` (HTML de dev do Bun). Maior risco: CSS e drag and drop testados só em happy-dom/jsdom, falta teste em navegador real. |

Ordem sugerida: `esteira` -> `esteira-ui-model`, `esteira-http`, `esteira-otel`, `esteira-codegen` -> `esteira-dashboard`, `esteira-editor`.

Nada disso foi implementado: o build dos pacotes fica para quando a API do núcleo sair do período de teste.

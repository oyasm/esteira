# Publicação: estado (0.8.0)

Tudo está pronto para publicar; nada foi publicado por script. Os oito pacotes saem na versão 0.8.0 sob a org npm `@esteira`:

| Pacote | Diretório | Depende de |
|---|---|---|
| `@esteira/core` | raiz | nada |
| `@esteira/ui-model` | `packages/ui-model` | peer `@esteira/core` |
| `@esteira/http` | `packages/http` | peer `@esteira/core` |
| `@esteira/otel` | `packages/otel` | peers `@esteira/core`, `@opentelemetry/api` |
| `@esteira/codegen` | `packages/codegen` | peer `@esteira/core` |
| `@esteira/cli` | `packages/cli` | peer `@esteira/core` |
| `@esteira/dashboard` | `packages/dashboard` | peers `@esteira/core`, `react`, `react-dom` |
| `@esteira/editor` | `packages/editor` | `@esteira/ui-model`; peers `@esteira/core`, `react`, `react-dom` |

## O que verifica

`bun run release:check` roda o gate inteiro e depois o que é publicado:

- `pack:check` e `smoke:tarball`: o tarball de `@esteira/core` (só `dist/**`, README, LICENSE, CHANGELOG e `package.json`; alvos de `exports`; exports dos `.d.ts` contra `tests/api/api.snapshot.txt`) e a instalação dele num projeto vazio, em Node >= 22 e Bun.
- `pack:check:packages`: constrói cada pacote (`scripts/build-package.ts`: `tsc` emite JS e `.d.ts` do que as entradas alcançam) e confere arquivos, alvos de `exports` e `bin`, versão, faixas de `@esteira/*` e os exports contra `packages/<nome>/api.snapshot.txt` (`--update` regrava).
- `smoke:packages`: instala os oito tarballs num projeto vazio (com `react`, `react-dom` e `@opentelemetry/api` do registro), usa cada pacote uma vez em Node e em Bun e roda o bin `esteira`.

## Como publicar

Na ordem (um pacote vem depois dos que ele importa):

```sh
npm login                      # conta com acesso à org @esteira
bun run release:check
npm publish                    # @esteira/core, na raiz
for p in ui-model http otel codegen cli dashboard editor; do (cd packages/$p && npm publish); done
```

`publishConfig.access` já é `public` em todos. Pelo CI: criar a tag `v0.8.0` dispara `.github/workflows/release.yml`, que roda `release:check` e publica com `--provenance` (precisa do secret `NPM_TOKEN`).

## Limites conhecidos (não impedem publicar)

- 0.x: a API ainda pode mudar entre versões menores.
- Não há adaptador real de `RunStore`: só os de memória de `@esteira/core/testing`.
- `@esteira/dashboard` e `@esteira/editor` são testados em happy-dom; falta teste em navegador real (CSS e arrastar e soltar).
- O bin `esteira` roda em Node; módulos TypeScript de um projeto pedem Bun (`bunx --bun esteira`).
- Em `toJSON({ registry })`, seletores, predicados, listas de `map` e `from` escritos como função continuam opacos.

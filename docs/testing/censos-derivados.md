# Censos derivados

O bloco `B-CENSOS-DERIVADOS` elimina contadores manuais sem transformar a implementação corrente na própria expectativa.

- RBAC e o ratchet T13 usam baselines independentes e eventos append-only em `tests/fixtures/census-contracts/`.
- RLS compara models/colunas, classificações explícitas e o catálogo PostgreSQL migrado; uma exceção nova exige registro nominal.
- O lote PostgreSQL é descoberto por nome, com rotas históricas explícitas por arquivo e prova por processo em `scripts/run-postgres-tests.mjs`.
- O conjunto financeiro aprovado vive em `config/census/metering/`; `censored-tables.ts` é um artefato ignorado, gerado antes de `db:generate`, check, teste e build.

Automação descobre e aponta divergência; não aprova papel, grant, exceção RLS, motivo T13, tabela financeira nem exceção de roteamento. Essas mudanças continuam dependendo de decisão/revisão humana registrada.

Comandos principais:

```text
node scripts/discover-postgres-suites.mjs --check --json
node scripts/build-metering-census.mjs --check
node scripts/gen-tenant-tables.mjs --check
npx tsc -p tests/tsconfig.census.json --noEmit
```

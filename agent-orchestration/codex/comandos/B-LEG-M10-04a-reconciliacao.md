# B-LEG-M10-04a — Reconciliação transacional M02

- **Tipo:** feature
- **Fase:** Execution/Validation
- **Trilha:** backend
- **Data:** 2026-12-12
- **Branch:** `feat/leg-m10-04a`

## Objetivo

Reconciliar, campo a campo, cada fatia de vistoria e cada peça de mídia M02 contra o que foi gravado, usando a mesma transação RLS de cada importador. Um erro impede o commit da fatia; o checkpoint de vistoria recebe somente totais já conferidos. A mídia conserva recibo separado.

## Fontes e reuso

- Plano B-LEG-M10-04, fatia 04a, R1 e checklist C1–C9; decisões do dono sobre acervo e mídia histórica.
- Modelos: `src/modules/legacy-import/importers/m02.import.ts`, `m02-media.import.ts`, `src/modules/legacy-import/import-batch.runner.ts`.
- Reusar `YARD_CHECKLIST_SOURCE_TABLES`, `HistoricalRecord`, `LegacyRecordMap` e `withTenantRls`.
- Não criar outro carregador, outro mapa nem lista paralela de campos.

## Escopo PERMITIDO

- `src/modules/legacy-import/importers/m02.reconciliation.ts`
- `src/modules/legacy-import/importers/m02.import.ts`
- `src/modules/legacy-import/importers/m02-media.import.ts`
- `src/modules/legacy-import/import-batch.runner.ts`
- `src/modules/legacy-import/legacy-import.types.ts`
- `tests/b-leg-m10-04a-reconciliation.test.ts`
- `tests/b-leg-m10-04a-reconciliation-db.test.ts`
- `tests/fixtures/legacy-import/m10/**` (somente fixtures sintéticas)
- `tests/fixtures/ci-routing/b-leg-m10-04a-reconciliation-db.json`
- `tests/fixtures/census-contracts/t13/changes/b-leg-m10-04a-reconciliation-t13.json`
- `tests/san3-05-acessos-de-plataforma-guard.test.ts` (somente chaves T13 medidas)
- `API_CONTRACTS.md` (somente se o contrato público do checkpoint mudar)
- `agent-orchestration/codex/comandos/B-LEG-M10-04a-reconciliacao.md`
- `agent-orchestration/codex/log-execucao.md`
- `agent-orchestration/docs/status-geral.md`
- `agent-orchestration/controle/**` (somente registro do bloco)

## Escopo PROIBIDO

- `prisma/schema.prisma`, `prisma/migrations/**`, `infra/**`, `.env*`, lockfiles e `Kpis/**`.
- Outro importador, tabela, mapa, lote ou engine financeira; normalização diferente da M02-15a/15b; escrita financeira.
- Valor pessoal, binário, caminho, bucket ou storage key em erro e auditoria; ajuste silencioso de linha divergente.
- Todo arquivo fora do PERMITIDO acima.

## Passos de implementação

1. Testes T04A-01 a T04A-10 antes do produto, com vermelho de divergência na segunda fatia.
2. Criar `M02InspectionFieldParity`, `M02MediaParity`, `reconcileM02InspectionSlice`, `reconcileM02MediaSlice` e `assertM02SliceReconciled`.
3. Reler banco dentro da callback `withTenantRls` de cada importador e conferir antes do retorno. Respeitar 50 linhas por transação.
4. Registrar somente chaves T13 novas/sumidas medidas, sem alterar o contrato de base.
5. Sobre base verde, executar M04A-01/02/03 uma a uma, restaurar pelo hash e conferir diff vazio.

## Bateria de validação

- Instalação pela fila; `npx prisma generate`.
- Testes pontuais com `node --test --import tsx tests/b-leg-m10-04a-reconciliation.test.ts` e `tests/b-leg-m10-04a-reconciliation-db.test.ts` (Postgres próprio, papel NOSUPERUSER NOBYPASSRLS).
- `node --test --import tsx tests/san3-05-acessos-de-plataforma-guard.test.ts`; `node scripts/census-contracts.mjs`.
- `npm run check`; `npm run lint`; `npm test` uma vez conforme mandato; `npm run build`; `git diff --check`.
- CI completo do GitHub no último head, TAP lido de cada job antes de declarar conclusão.

## DoD e rastreabilidade

- T04A-01…10 e M04A-01…03 identificados nominalmente no diário externo; zero falha na base e CI final verde.
- `B-LEG-M10-04a`, branch e PR no log; merge e aprovação ficam para a junta e o orquestrador.
- KPI congelado por `D-GOV-PROPORCIONAL`.

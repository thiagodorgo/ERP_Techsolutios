# M09 — virada: handoff da prontidão ao B-LEG-M14-10

Este documento é o handoff da fatia 07c do B-LEG-M09-07. **B07 prova prontidão; quem executa o corte real é o B-LEG-M14-10 (M14).** É PROIBIDO a este bloco executar corte ou rollback (PROIBIDO 07c do plano `EXEC/planos/plano-B-LEG-M09-07.md`). Nada aqui autoriza ninguém a cortar; autoriza o executor a começar, e só com o recibo final `ready`.

## 1. O que se faz na virada

1. **Remedir a ref antes de começar** (gate do plano §3): gravar o SHA de `origin/main`, refazer `git show`/`git grep` dos arquivos citados e rodar o pré-voo do plano. Mudança de assinatura ou caminho vira emenda escrita antes do código.
2. **Produzir o recibo final de prontidão** com `evaluateM09CutoverReadiness` (`src/modules/legacy-import/m09-cutover-readiness.ts`) e materiais REAIS do dia:
   - censo 151/151 fechado (`docs/migracao-legado/m09/rastreabilidade.csv`, 61 linhas-fonte expandidas: 18 fluxos + 10 telas + 25 E/S + 98 colunas = 92 próprias + 6 compartilhadas com o B-LEG-M08);
   - **dois ensaios descartáveis** do caminho real `LegacyImportBatchRunner` + `PrismaLegacyImportRepository`, em ambientes independentes, com o mesmo `outcomeSha256` e as mesmas partições;
   - reconciliação fechada por tabela/estado/organização (`reconcileLegacySnapshot`), com exatamente as oito famílias dos ensaios e sem diferença financeira não explicada;
   - amostras opacas original→mapa→ERP→histórico ligadas ao lote do ensaio;
   - recibo ponta a ponta (`endToEnd`): chamado importado → custódia → liberação consumada, `withoutReentry=true` e `reversalAppendOnly=true` (prova: `tests/leg-m09-07-e2e-db.test.ts`);
   - pendências: zero em espera, ou cada espera aceita por escrito (`acceptanceRef`), uma entrada por registro, categoria `other`.
3. **Executar o import na organização real** pelo mesmo caminho dos ensaios (runner + repositório Prisma), com a identidade aprovada (versões de extrator, transformador, dicionário e mapeamento), binding de filial e lease. Retomada é pelo checkpoint, com a mesma identidade: `assertBatchIdentity` compara `dictionary_version` antes do `commitTable`; divergência falha sem escrever (delta zero).
4. **Resolver esperas só pelo fluxo de issues** (`resolveIssue`, auditável). Nunca editar ou apagar linha do acervo, do mapa ou do histórico.
5. **Conferir depois do corte**: reconciliação fechada por tabela/estado/organização; dinheiro sem diferença não explicada; cadeias append-only íntegras (`custody_events`, `release_authority_decisions`, `release_authority_reversals`); nenhuma linha encerrada (`atendimento` completed) e nenhuma linha de seguradora (`atendimento_seguradora`) com alvo vivo — elas permanecem só no acervo.

## 2. Quem faz

- **Executor do corte:** B-LEG-M14-10, com as autorizações e o rito do M14 (corte único). O bloco B07 e seus testes não executam nada em produção.
- **Recibo final:** avaliado por código (`evaluateM09CutoverReadiness`), produzido pelo executor a partir das evidências acima; a allowlist do recibo é provada por `tests/leg-m09-07-readiness.test.ts` (T-07A-06) — o recibo não carrega PII, segredo, chave de storage nem tenant externo.
- **Conferência:** junta de 3 cadeiras das casas previstas nas decisões do dono, sobre o recibo e os TAPs do CI.

## 3. Comandos e evidências esperadas

No Git Bash do worktree da ref aprovada (banco próprio descartável; nunca 5432/6379 vivos):

```bash
timeout 900 node --test --import tsx tests/leg-m09-07-readiness.test.ts        # censo 151, allowlist do recibo
timeout 900 node --test --import tsx tests/leg-m09-07-rehearsal-db.test.ts     # dois ensaios descartáveis consistentes
timeout 900 node --test --import tsx tests/leg-m09-07-e2e-db.test.ts           # ponta a ponta + recibo final ready
timeout 900 node --test --import tsx tests/leg-m09-07-persisted-readiness.test.ts # consumidor da abertura e elos reais
timeout 900 node --test --import tsx tests/leg-m09-07-persisted-readiness-db.test.ts # retrato atômico no PostgreSQL
timeout 900 node --test --import tsx tests/legacy-import-no-external-effect.test.ts  # sem efeito externo
```

Como primeira opção, tudo roda no CI do GitHub (jobs `backend` e `backend-postgres`); leia o TAP de cada job antes de declarar verde. Evidência esperada no TAP do E2E: recibo final com `status:"ready"`, `traceability:{total:151,closed:151}`, `rehearsals:{total:2,consistent:true}`, `endToEndClosed:true`, `blockerCodes:[]`, `integritySha256` determinístico — só hashes e contagens, nunca payload original.

### Prova persistida na abertura

O pedido privado de `cutover-transition open` exige também `m09_evidence`, caminho para o JSON de entrada do avaliador, além de `financial_evidence`, `package`, `approval` e `authorization`. Um parecer pronto com `status: ready` não substitui essa entrada. Preparar e congelar continuam sem esses arquivos.

Na abertura, `readPersistedM09Readiness` recalcula o recibo na mesma transação do ato. `M09ReadinessRepository.readSnapshot` lê lote, mapas, originais históricos e processos em **uma instrução SQL**: todos os elos vêm do mesmo retrato MVCC, mesmo em `ReadCommitted`. Cada leitura filtra a organização e o lote; o processo entra somente por mapa desse lote. Não se aproveita elo de lote anterior, ainda que compartilhe o snapshot.

O lote precisa estar concluído e não ser ensaio. Snapshot, organização, escopo, versões e head precisam corresponder à prova e ao pedido de abertura. A referência da organização é produzida por `m09OrganizationRef`; as amostras opacas são produzidas por `persistedM09SampleChains` sobre o retrato privado. O mapa histórico aceita a tabela ou sua coluna primária canônica, como gravado pelo importador; fonte, chave, histórico e destino precisam fechar sem ambiguidade. Cada amostra apresentada precisa existir por inteiro no retrato. Um elo ausente, substituído ou de outro lote bloqueia o conjunto inteiro.

O snapshot privado não integra o recibo público. Ausência de prova, erro de leitura ou formato inválido impede a abertura antes da mudança de modo e da auditoria de abertura. Os demais critérios do avaliador continuam obrigatórios; esta ligação não fecha linhas ainda pendentes na rastreabilidade.

## 4. Critérios de bloqueio (qualquer um impede o corte)

- Qualquer `blockerCode` do recibo final: `identity_invalid`, `traceability_set_invalid`, `traceability_evidence_invalid`, `rehearsals_inconsistent`, `partition_invalid`, `completed_attendance_without_history`, `reconciliation_invalid`, `sample_chains_invalid`, `end_to_end_invalid`, `pending_issues_blocking`.
- Diferença financeira não explicada, fiscal divergente ou mídia indispensável ausente (regras M14).
- Dicionário divergente em lote retomado (A-04): falha antes da escrita, delta zero exigido.
- Linha encerrada ou de seguradora com alvo vivo (M09_COMPLETED_LIVE_TARGET / partição com `live>0`).
- Ensaio que alcance gateway, fiscal, notificação, job externo ou base viva.
- Ref diferente da medida no gate (SHA de `origin/main` não registrado ou pré-voo não rodado).

## 5. Como se volta

- **Antes do corte:** nada foi escrito na organização real; descarta-se o ambiente do ensaio.
- **Durante o import:** falha no meio preserva lote e checkpoint anterior (A-07); a retomada com a mesma identidade converge ao mesmo resultado do ensaio limpo. Replay não duplica lote lógico, `HistoricalRecord`, `LegacyRecordMap` nem alvos vivos (A-06).
- **Depois de ato operacional:** o sistema é append-only — revogação de liberação não apaga ato, pagamento, item nem histórico: nasce um ato novo (`release_authority_reversals`) e, após a saída, um processo de retorno (`origin_process_id`, estado `IN_REMOVAL`, zero cobrança nova). "Voltar" é sempre acrescentar o ato de desfazimento, nunca reescrever.
- **Rollback do corte em si:** procedimento do M14, fora do escopo deste bloco; exige decisão do dono e evidência de que o estado gravado não contradiz resposta de erro (perda de dado é GRAVE).

## 6. Rastreabilidade

Censo versionado: `docs/migracao-legado/m09/rastreabilidade.csv` (61 linhas-fonte, colunas `evidence_ref`, `evidence_kind`, `status`). Ensaio registrado: `docs/migracao-legado/m09/ensaio.md` (só hashes, versões, contagens, duração e códigos controlados). Provas nomeadas: T-07C-01..06 em `tests/leg-m09-07-e2e-db.test.ts`; critério A-12 do plano.

A medição de fechamento e os itens ainda sem evidência estão em
[fechamento.md](fechamento.md). O teste `T-M09-PERSIST-08` confronta o estado do
censo versionado com a porta de prontidão persistida. Um controle positivo
sintético com 151 itens fechados não substitui essa conferência.

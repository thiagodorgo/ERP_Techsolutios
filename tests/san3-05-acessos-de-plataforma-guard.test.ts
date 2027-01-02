import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { buildT13Contract, contractPaths, readJson } from "../scripts/census-contracts.mjs";

// -----------------------------------------------------------------------------------------------
// B-SAN3-05 — T13 (A15 + A24): o RATCHET SEMÂNTICO dos acessos a tabelas FORCE ROW LEVEL SECURITY que
// não estão provadamente sob contexto de organização.
//
// O gerador (`scripts/san3-05-acessos-de-plataforma.mjs`, Apêndice A do plano v3, byte a byte) reconhece
// o delegate pelo TIPO, a classe pelo SÍMBOLO e o setter pela AST — não por nome nem por texto. Este teste
// o executa em processo filho em DOIS programas:
//   1. head + as 27 fixtures de `tests/fixtures/san3-05-mutacoes/` servidas como arquivos VIRTUAIS em
//      `src/modules/zz-mut/` (`--mutant`): cada fixture tem de ganhar ≥ 1 chave (é uma forma que já
//      derrubou um gerador anterior), e as chaves fora de `zz-mut/` têm de ser as do head;
//   2. head + `--override` da fábrica do sítio 7 (`prisma as never`): o inventário tem de mudar em
//      exatamente uma chave nova e uma sumida — o ratchet vê "sumida", não só "nova".
//
// O CONGELADO é o inventário do `origin/main` (53 chaves, Apêndice A) menos as SUMIDAS mais as NOVAS deste
// bloco — cada uma com UMA linha de motivo. Chave nova ou sumida sem motivo é vermelho: atualizar esta lista
// é o ato consciente que o ratchet existe para exigir. ALCANCE DECLARADO (o que fica fora por construção):
// a semântica do contexto (envoltório confiado que não sete o GUC, `tenantId` errado) e acesso fora de
// `src/**` ou fora do Prisma — esses a superfície fechada do T11 (dinâmica) e o `B-ARNES-2` cobrem.
// -----------------------------------------------------------------------------------------------

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GENERATOR = "scripts/san3-05-acessos-de-plataforma.mjs";
const FIXTURES_DIR = "tests/fixtures/san3-05-mutacoes";
const SITE_7 = "src/modules/cloud-cost-allocation/cloud-cost-allocation-prisma.repository.ts";
const GENERATOR_TIMEOUT_MS = 240_000;
const REQUIRED_FIXTURES = (readJson(contractPaths.t13RequiredFixtures) as { fixtures: string[] }).fixtures;
const T13_APROVADO = buildT13Contract(contractPaths.t13Base, contractPaths.t13History, contractPaths.t13Changes);
// Eventos posteriores ao congelado escrito neste arquivo: a comparação inicial os deixa de fora e cada um entra uma vez
// só, adiante. A soma dos dois passos é conferida contra o contrato inteiro (T13_APROVADO).
const T13_EVENTOS_APOS_CONVERSAO = ["trem-h-2712-t13.json", "trem-j-2712-t13.json", "trem-k-2712-t13.json", "trem-l-2712-t13.json", "trem-m-2712-t13.json", "trem-o-2712-t13.json", "trem-p-2712-t13.json", "trem-q-2712-t13.json", "trem-s-2712-t13.json", "trem-t-2712-t13.json", "trem-v-2812-t13.json", "diaria-2812-t13.json", "trem-w-2812-t13.json", "trem-x-2812-t13.json", "trem-y-2812-t13.json", "travaescritoresvirada-t13.json", "trem-y2-2812-t13.json", "trem-y3-2812-t13.json", "trem-y4-2812-t13.json", "trem-y5-2812-t13.json", "trem-y6-2812-t13.json", "trem-z-2812-t13.json", "trem-z3-2812-t13.json", "trem-z4-2812-t13.json", "trem-aa-2912-t13.json", "d16cnpj2-2812-t13.json", "virada-d15vir10c-2912-t13.json", "virada-d15vir10c-f1-t13.json", "trem-ab-2912-t13.json", "trem-ab-virada-2912-t13.json", "trem-ac-3012-t13.json", "zz-trem-ad-3012-t13.json", "ecargafin2bb-2812-t13.json", "ereqcadb-2812-t13.json", "zz-ereqcadb-2812-t13-baixas.json", "zz-trem-ae-3012-t13.json", "zz-trem-af-3012-t13.json", "zz-clcorte-3012-t13.json", "gfimnfseb-2812-t13.json", "zz-trem-ag-3012-t13.json", "b-prov-confirmador-b-t13.json", "zz-gdfe-2812-t13.json", "zz-gfimconfb-3012-m09-readiness-t13.json", "af-auction-after-cutover-t13.json", "gfimleilb-t13.json", "zz-trem-ag-origens-3012-t13.json", "zz-trem-ag-origens-fichas-m04-3012-t13.json", "zz-trem-ag-vinculo-fornecedor-3012-t13.json", "zz-uop-unidade-3112-t13.json", "zzz-cons-fiscal-3112-t13.json", "zzzz-trem-ai-0101-t13.json", "zzzzz-trem-app-0101-t13.json", "zzzzzz-trem-app-0101-mapa-t13.json", "zzzzzzz-trem-aj-0101-pacote-t13.json"] as const;
const T13_P01_EVENTOS = [...T13_EVENTOS_APOS_CONVERSAO, "zzzzzzzz-p01-aceiteos-t13.json", "zzzzzzzzzz-p01-aceite7-t13.json"] as const;
const T13_CONVERSAO = buildT13Contract(contractPaths.t13Base, contractPaths.t13History, contractPaths.t13Changes, {
  exceto: [...T13_P01_EVENTOS],
});

const k = (...fields: string[]): string => fields.join("\t");

// O inventário suspeito do `origin/main` (árvore `src`/`prisma` de 4ab9d232 = 5bcdcc58), chave a chave.
const ORIGIN_MAIN: readonly string[] = [
  k("L1", "src/database/financial-period-lock.ts", "-.acquirePeriodLockExclusive", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×1"),
  k("L1", "src/database/financial-period-lock.ts", "-.acquirePeriodLockShared", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×1"),
  k("L1", "src/database/rls.ts", "-.setIdentityRlsContext", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×1"),
  k("L1", "src/database/rls.ts", "-.setIdentityRlsContext", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×1"),
  k("L1", "src/database/rls.ts", "-.setTenantRlsContext", "client", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(client)", "×1"),
  k("L1", "src/modules/auth/repositories/identity-link.repository.ts", "-.insertAuthIdentity", "client.authIdentity", "authIdentity.createMany", "auth_identities", "PARAMETRO(client)", "×1"),
  k("L1", "src/modules/auth/repositories/login-candidates.repository.ts", "-.listLoginCandidatesViaFunction", "client", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(client)", "×1"),
  k("L1", "src/modules/auth/services/auth-session.service.ts", "AuthSessionService.refreshSession", "tx.user", "user.findFirst", "users", "PARAMETRO(tx de callback de runWithTenantContext)", "×1"),
  k("L1", "src/modules/auth/services/auth-session.service.ts", "AuthSessionService.refreshSession", "tx.userRoleAssignment", "userRoleAssignment.findMany", "user_role_assignments", "PARAMETRO(tx de callback de runWithTenantContext)", "×1"),
  k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.handlePasswordChange", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
  k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.selectLinkOfPairForUpdate", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×1"),
  k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.unlink", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "$TRANSACTION-SEM-SETTER-PROVADO", "×2"),
  k("L1", "src/modules/auth/services/identity-resolver.ts", "-.normalizePairIdentity", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×3"),
  k("L1", "src/modules/auth/services/identity-resolver.ts", "-.resolveIdentityIdForPair", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×1"),
  k("L1", "src/modules/auth/services/login-readiness.ts", "-.classifyLoginReadiness", "client", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(client)", "×1"),
  k("L1", "src/modules/auth/services/session-admin.service.ts", "SessionAdminService.resolveUserLabels", "tx.user", "user.findMany", "users", "PARAMETRO(tx)", "×1"),
  k("L1", "src/modules/cloud-usage/cloud-usage.capture.ts", "-.appendChecklistRunUsageInTx", "client", "RAW-SQL($executeRaw)", "cloud_usage_events", "PARAMETRO(client)", "×1"),
  k("L1", "src/modules/commissions/work-order-cancellation.gate.ts", "-.readWorkOrderCancellationPrisma", "executor.workOrder", "workOrder.findFirst", "work_orders", "PARAMETRO(executor)", "×1"),
  k("L1", "src/modules/core-saas/services/prisma-core-saas.service.ts", "PrismaCoreSaasService.listTenantsForIdentity", "tx.user", "user.findFirst", "users", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
  k("L1", "src/modules/financial-period-closes/financial-period-close-prisma.repository.ts", "PrismaFinancialPeriodCloseStore.readCompetencia", "tx.financialEntry", "financialEntry.findMany", "financial_entries", "PARAMETRO(tx)", "×1"),
  k("L1", "src/modules/financial-period-closes/financial-period-close-prisma.repository.ts", "PrismaFinancialPeriodCloseStore.readCompetencia", "tx.financialTitle", "financialTitle.findMany", "financial_titles", "PARAMETRO(tx)", "×1"),
  k("L1", "src/modules/impound/impound.outbox.repository.ts", "-.appendOutboxEventTx", "client.impoundOutboxEvent", "impoundOutboxEvent.create", "impound_outbox_events", "PARAMETRO(client)", "×1"),
  k("L1", "src/modules/impound/impound.outbox.repository.ts", "-.listOutboxEventsTx", "client.impoundOutboxEvent", "impoundOutboxEvent.findMany", "impound_outbox_events", "PARAMETRO(client)", "×1"),
  k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.assign", "tx.workOrder", "workOrder.updateManyAndReturn", "work_orders", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
  k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.assign", "tx.workOrderAssignment", "workOrderAssignment.create", "work_order_assignments", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
  k("L1", "src/routes/health.routes.ts", "-.checkPostgres", "prisma", "RAW-SQL($queryRawUnsafe) OPACO", "?", "CRU", "×1"),
  k("L2", "src/modules/auth/auth-runtime.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×2"),
  k("L2", "src/modules/auth/auth-runtime.ts", "new LocalAuthCredentialRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/auth-runtime.ts", "new UserRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/auth-runtime.ts", "new UserRoleRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/services/auth-session.service.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx de callback de runWithTenantContext)", "×3"),
  k("L2", "src/modules/auth/services/identity-link.service.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/services/identity-link.service.ts", "new AuthSessionRepository(tx)", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
  k("L2", "src/modules/auth/services/identity-link.service.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/services/identity-link.service.ts", "new IdentityLinkEventRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/services/identity-link.service.ts", "new IdentityLinkRepository(tx)", "$TRANSACTION-SEM-SETTER-PROVADO", "×4"),
  k("L2", "src/modules/auth/services/identity-link.service.ts", "new IdentityLinkRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/services/identity-resolver.ts", "new IdentityLinkEventRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/services/identity-resolver.ts", "new IdentityLinkRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/services/local-auth-credential.service.ts", "new LocalAuthCredentialRepository(tx)", "PARAMETRO(tx de callback de handlePasswordChange)", "×1"),
  k("L2", "src/modules/auth/services/session-admin.service.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×1"),
  k("L2", "src/modules/auth/services/session-admin.service.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx de callback de runWithTenantContext)", "×3"),
  k("L2", "src/modules/cloud-charges/cloud-charge-prisma.repository.ts", "new PrismaCloudChargeRepository(prisma)", "CRU", "×1"),
  k("L2", "src/modules/cloud-cost-allocation/cloud-cost-allocation-prisma.repository.ts", "new PrismaCloudCostAllocationRepository(prisma)", "CRU", "×1"),
  k("L2", "src/modules/cloud-usage/cloud-usage-prisma.repository.ts", "new PrismaCloudUsageRepository(this.prismaClient)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/cloud-usage/cloud-usage-prisma.repository.ts:new RlsPrismaCloudUsageRepository(prisma) CRU)", "×2"),
  k("L2", "src/modules/cloud-usage/cloud-usage-prisma.repository.ts", "new RlsPrismaCloudUsageRepository(prisma)", "CRU", "×1"),
  k("L2", "src/modules/core-saas/services/prisma-core-saas.service.ts", "new IdentityLinkRepository(tx)", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
  k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new AuditLogRepository()", "CRU", "×1"),
  k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new AuditLogRepository(tx)", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
  k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new RoleRepository()", "CRU", "×1"),
  k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new UserRepository()", "CRU", "×1"),
  k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new UserRoleRepository()", "CRU", "×1"),
  k("L2", "src/modules/financial-titles/financial-title-prisma.repository.ts", "new PrismaFinancialPeriodCloseRepository(tx)", "PARAMETRO(tx)", "×1"),
];

// O que este bloco TIROU do inventário, com o motivo.
const SUMIDAS: ReadonlyMap<string, string> = new Map([
  [
    k("L2", "src/modules/cloud-charges/cloud-charge-prisma.repository.ts", "new PrismaCloudChargeRepository(prisma)", "CRU", "×1"),
    "sítios 3–6 do remédio: a fábrica deixou de instanciar o repositório cru com o client raiz e devolve o RlsPrismaCloudChargeRepository (replaceTenantCharges/listTenantCharges/listAllocationTenantAllocations por organização, sob o contexto dela).",
  ],
  [
    k("L2", "src/modules/cloud-usage/cloud-usage-prisma.repository.ts", "new PrismaCloudUsageRepository(this.prismaClient)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/cloud-usage/cloud-usage-prisma.repository.ts:new RlsPrismaCloudUsageRepository(prisma) CRU)", "×2"),
    "sítios 1–2 do remédio: os ramos sem tenantId de listEvents/listDailyAggregates passaram a forEachTenantRls → new PrismaCloudUsageRepository(tx) sob o contexto de cada organização.",
  ],
  [
    k("L2", "src/modules/cloud-usage/cloud-usage-prisma.repository.ts", "new RlsPrismaCloudUsageRepository(prisma)", "CRU", "×1"),
    "consequência dos sítios 1–2: o envoltório de uso não repassa mais o client raiz a construtor de classe injetada (só a withTenantRls/forEachTenantRls e a `tenant`, sem FORCE), logo deixou de ser classe injetada.",
  ],
  [
    k("L2", "src/modules/auth/services/identity-link.service.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: sumida legítima da revisão 5 (identity-link refatorado).",
  ],
  [
    k("L2", "src/modules/auth/auth-runtime.ts", "new LocalAuthCredentialRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-APP-ORG-2S, Emenda 1.8.3.17 §2.2 (C2-04): a contagem desta chave do origin/main passa de ×1 a ×2 (a de ×2 está em NOVAS, com o motivo); a ocorrência do `buildService` não mudou.",
  ],
  [
    k("L2", "src/modules/auth/services/auth-session.service.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx de callback de runWithTenantContext)", "×3"),
    "B-LEG-M11-05F (E4-4): a contagem desta chave passa de ×3 a ×4 com o markSecondFactor do 2º fator (a de ×4 está em NOVAS, com o motivo); as três ocorrências anteriores não mudaram.",
  ],
]);

// O que este bloco ACRESCENTOU ao inventário, com o motivo (nenhuma é acesso a tabela FORCE sem contexto).
const NOVAS: ReadonlyMap<string, string> = new Map([
  [k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.registerLegacyCheckInTx", "tx.legacyRecordMap", "legacyRecordMap.findMany", "legacy_record_maps", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: registerLegacyCheckInTx recebe o tx de withTenantRlsBudget com a organização definida; legacyRecordMap.findMany filtra tenant_id da mesma organização e lê o vínculo ou a evidência histórica."],
  [k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.registerLegacyCheckInTx", "tx.historicalRecord", "historicalRecord.findFirst", "historical_records", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: registerLegacyCheckInTx recebe o tx de withTenantRlsBudget com a organização definida; historicalRecord.findFirst filtra tenant_id da mesma organização e lê o vínculo ou a evidência histórica."],
  [k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.readReviewTx", "tx.legacyRecordMap", "legacyRecordMap.findMany", "legacy_record_maps", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: readReviewTx recebe o tx de withTenantRls com a organização definida; legacyRecordMap.findMany filtra tenant_id da mesma organização e lê o vínculo ou a evidência histórica."],
  [k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.readReviewTx", "tx.historicalRecord", "historicalRecord.findFirst", "historical_records", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: readReviewTx recebe o tx de withTenantRls com a organização definida; historicalRecord.findFirst filtra tenant_id da mesma organização e lê o vínculo ou a evidência histórica."],
  [k("L1", "src/modules/field-dispatch/mobile-stage-receipt.ts", "-.findMobileStageReceipt", "tx.mobileActionReceipt", "mobileActionReceipt.findUnique", "mobile_action_receipts", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: findMobileStageReceipt recebe tx do repositório com contexto da organização definido; mobileActionReceipt.findUnique usa tenant_id na chave ou nos dados da ação móvel."],
  [k("L1", "src/modules/field-dispatch/mobile-stage-receipt.ts", "-.withMobileStageReceipt", "tx.mobileActionReceipt", "mobileActionReceipt.createMany", "mobile_action_receipts", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: withMobileStageReceipt recebe tx do repositório com contexto da organização definido; mobileActionReceipt.createMany usa tenant_id na chave ou nos dados da ação móvel."],
  [k("L1", "src/modules/field-dispatch/mobile-stage-receipt.ts", "-.withMobileStageReceipt", "tx.mobileActionReceipt", "mobileActionReceipt.update", "mobile_action_receipts", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: withMobileStageReceipt recebe tx do repositório com contexto da organização definido; mobileActionReceipt.update usa tenant_id na chave ou nos dados da ação móvel."],
  [k("L1", "src/modules/financial-uow/financial-uow-prisma.ts", "-.createFinancialUowContextForTx", "tx.fuelLog", "fuelLog.findFirst", "fuel_logs", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: createFinancialUowContextForTx recebe transação com contexto da organização já definido; fuelLog.findFirst filtra tenant_id e id e lê somente estado e modo de pagamento."],
  [k("L1", "src/modules/legacy-import/importers/m01-projection.import.ts", "-.applySlice", "tx.processLegalRestriction", "processLegalRestriction.create", "process_legal_restrictions", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: applySlice recebe a transação da carga com a organização já definida; processLegalRestriction.create grava tenant_id da própria organização para o processo que a mesma fatia projetou."],
  [k("L1", "src/modules/account/personal-data.service.ts", "-.prepareSession", "tx.localAuthCredential", "localAuthCredential.findFirst", "local_auth_credentials", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: prepareSession recebe a transação com a organização definida; lê só a exigência de troca de senha da própria pessoa, por tenant_id e user_id."],
  [k("L1", "src/modules/account/personal-data.service.ts", "-.prepareSession", "tx.userRoleAssignment", "userRoleAssignment.findMany", "user_role_assignments", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: prepareSession recebe a transação com a organização definida; lê só os papéis da própria pessoa, por tenant_id e user_id."],
  [k("L1", "src/modules/account/personal-data.service.ts", "-.prepareSession", "tx.userRoleAssignment", "userRoleAssignment.findMany.select.role", "roles", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: prepareSession lê só a chave do papel atribuído à própria pessoa, na mesma consulta filtrada por tenant_id e user_id."],
  [k("L1", "src/modules/account/personal-data.store.ts", "-.personalDataStatusInTransaction", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×2"), "D-T13-2612-LOTE-15: personalDataStatusInTransaction recebe a transação com a organização definida; lê a situação cadastral e grava o bloqueio só da própria pessoa, por tenant_id e id."],
  [k("L1", "src/modules/account/personal-data.store.ts", "-.personalDataStatusInTransaction", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×2"), "D-T13-2612-LOTE-15: personalDataStatusInTransaction grava a trilha do início do prazo e do bloqueio com tenant_id da própria organização."],
  [k("L1", "src/modules/account/personal-data.store.ts", "-.personalDataStatusInTransaction", "tx.user", "user.updateMany", "users", "PARAMETRO(tx)", "×1"), "D-T13-2612-LOTE-15: personalDataStatusInTransaction inicia o prazo só da própria pessoa, por id e tenant_id."],
  [k("L1", "src/modules/legacy-import/legacy-import-issues-prisma.repository.ts", "-.summarize", "tx.impoundProcess", "impoundProcess.count", "impound_processes", "PARAMETRO(tx)", "×1"), "D-T13-2612-1259-RESUMO: summarize recebe a transação com a organização definida; conta por tenant_id os processos importados sem veículo identificado."],
  [k("L1", "src/modules/legacy-import/legacy-import-issues-prisma.repository.ts", "-.summarize", "tx.legacyImportIssue", "legacyImportIssue.groupBy", "legacy_import_issues", "PARAMETRO(tx)", "×1"), "D-T13-2612-1259-RESUMO: summarize recebe a transação com a organização definida; conta as pendências por tipo, com tenant_id no filtro."],
  [k("L1", "src/modules/legacy-import/legacy-import-issues-prisma.repository.ts", "-.summarize", "tx.legacyRecordMap", "legacyRecordMap.groupBy", "legacy_record_maps", "PARAMETRO(tx)", "×1"), "D-T13-2612-1259-RESUMO: summarize recebe a transação com a organização definida; lista em páginas os processos importados, com tenant_id no filtro."],
  [k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.assertNoMixedChargeDuplicates", "tx.serviceCatalog", "serviceCatalog.findMany", "service_catalog", "PARAMETRO(tx)", "×1"), "D-T13-2612-CONFPLIB-7: lê o catálogo da própria organização na transação da conferência, para recusar o mesmo serviço cobrado duas vezes."],
  [k("L1", "src/modules/release/release-legacy-billed-period.ts", "-.readLegacyChargeBasisTx", "tx.historicalLink", "historicalLink.count", "historical_links", "PARAMETRO(tx)", "×1"), "D-T13-2612-CONFPLIB-7: conta os vínculos históricos do processo na própria organização."],
  [k("L2", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "new PrismaPriceTableRepository(tx)", "PARAMETRO(tx)", "×1"), "D-T13-2612-CONFPLIB-7: repositório da tabela de preços sobre a transação já com a organização definida."],
  [k("L2", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "new PrismaServiceCatalogRepository(tx)", "PARAMETRO(tx)", "×1"), "D-T13-2612-CONFPLIB-7: repositório do catálogo de serviços sobre a transação já com a organização definida."],
  [k("L2", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "new PrismaTariffRepository(tx)", "PARAMETRO(tx)", "×1"), "D-T13-2612-CONFPLIB-7: repositório de tarifas sobre a transação já com a organização definida."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.assertCashDrawerBalanceTx", "client", "RAW-SQL($queryRaw)", "financial_cash_sessions", "PARAMETRO(client)", "×1"), "D-T13-2612-CAIXA-CARGA-3: lê a sessão de caixa da própria organização antes de saída ou estorno."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.assertCashDrawerBalanceTx", "client", "RAW-SQL($queryRaw)", "financial_entries", "PARAMETRO(client)", "×1"), "D-T13-2612-CAIXA-CARGA-3: soma os lançamentos da sessão na própria organização para a gaveta não ficar negativa."],
  // B-PATIO-FILIAL-OBRIGATORIA: as 2 consultas autorizadas pelo dono; o mesmo conjunto do change-file b-patio-filial-obrigatoria-branch-binding-t13.json.
  [k("L1", "src/modules/legacy-import/legacy-import-branch-binding.ts", "-.claimLegacyImportBranchForWrite", "tx", "RAW-SQL($executeRaw)", "legacy_import_tenant_branch_bindings", "PARAMETRO(tx)", "×1"), "D-DONO-2512-RESPOSTAS-1842 (autorização do dono, 2026-12-25, só para estas 2 chaves deste bloco): grava o vínculo (tenant_id, branch_id) com `ON CONFLICT DO NOTHING` na transação da primeira escrita da carga, recebida de um chamador que já abriu o contexto da organização; não devolve dado. Provado em tests/b-patio-filial-f2-legacy-db.test.ts."],
  [k("L1", "src/modules/legacy-import/legacy-import-branch-binding.ts", "-.readLegacyImportBranchBindingInTx", "tx", "RAW-SQL($queryRaw)", "legacy_import_tenant_branch_bindings", "PARAMETRO(tx)", "×1"), "D-DONO-2512-RESPOSTAS-1842 (autorização do dono, 2026-12-25, só para estas 2 chaves deste bloco): lê só a filial vinculada da própria organização (`WHERE tenant_id = tenantId`), no `tx` com o contexto da organização. Provado em tests/b-patio-filial-f2-legacy-db.test.ts."],
  // B-USUARIOS-POR-PATIO: as 5 consultas autorizadas pelo dono; o mesmo conjunto do change-file b-usuarios-por-patio-t13.json.
  [k("L1", "src/modules/core-saas/services/prisma-core-saas.service.ts", "PrismaCoreSaasService.assertManagesGrantTargetInTx", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"), "D-DONO-2512-T13-NOVE-CONSULTAS (autorização do dono, 2026-12-25, só para estas 5 chaves deste bloco): trava a linha da pessoa alvo (`FOR NO KEY UPDATE`) com `WHERE tenant_id = actor.tenantId AND id = alvo`, antes de ler o alcance. Roda no `tx` de withTenantRls aberto por upsertUserPermissionGrant e revokeUserPermissionGrant, que já recusaram ator de outra organização; não devolve dado. Provado em tests/b-usuarios-por-patio-db.test.ts (T-13)."],
  [k("L1", "src/modules/core-saas/services/tenant-admin-guard.ts", "-.countOtherActiveOrgWideAdmins", "tx", "RAW-SQL($queryRaw)", "roles", "PARAMETRO(tx)", "×1"), "D-DONO-2512-T13-NOVE-CONSULTAS (autorização do dono, 2026-12-25, só para estas 5 chaves deste bloco): filtro do perfil de administrador na contagem: `roles` entra só pela junção com `user_role_assignments` presa a `u.tenant_id` (a organização da escrita); nenhuma linha de perfil é devolvida. Roda no `tx` de withTenantRls da organização da escrita, recebido de PrismaCoreSaasStore.updateUser ou de PrismaUserAccessScopeStore.replace, depois da trava da linha da organização; devolve só um número. Provado em tests/b-usuarios-por-patio-db.test.ts (T-15)."],
  [k("L1", "src/modules/core-saas/services/tenant-admin-guard.ts", "-.countOtherActiveOrgWideAdmins", "tx", "RAW-SQL($queryRaw)", "user_access_scopes", "PARAMETRO(tx)", "×1"), "D-DONO-2512-T13-NOVE-CONSULTAS (autorização do dono, 2026-12-25, só para estas 5 chaves deste bloco): lê se cada administrador contado tem alcance gravado ou da empresa inteira, nas duas subconsultas presas a `s.tenant_id = u.tenant_id` e `s.user_id = u.id`. Roda no `tx` de withTenantRls da organização da escrita, recebido de PrismaCoreSaasStore.updateUser ou de PrismaUserAccessScopeStore.replace, depois da trava da linha da organização; devolve só um número. Provado em tests/b-usuarios-por-patio-db.test.ts (T-15) e tests/users-acesso-seg-usuarios-db.test.ts."],
  [k("L1", "src/modules/core-saas/services/tenant-admin-guard.ts", "-.countOtherActiveOrgWideAdmins", "tx", "RAW-SQL($queryRaw)", "user_role_assignments", "PARAMETRO(tx)", "×1"), "D-DONO-2512-T13-NOVE-CONSULTAS (autorização do dono, 2026-12-25, só para estas 5 chaves deste bloco): relaciona as pessoas ao perfil, com `ura.tenant_id = u.tenant_id` e `u.tenant_id` igual à organização da escrita. Roda no `tx` de withTenantRls da organização da escrita, recebido de PrismaCoreSaasStore.updateUser ou de PrismaUserAccessScopeStore.replace, depois da trava da linha da organização; devolve só um número. Provado em tests/b-usuarios-por-patio-db.test.ts (T-15)."],
  [k("L1", "src/modules/core-saas/services/tenant-admin-guard.ts", "-.countOtherActiveOrgWideAdmins", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"), "D-DONO-2512-T13-NOVE-CONSULTAS (autorização do dono, 2026-12-25, só para estas 5 chaves deste bloco): conta as pessoas ativas com `WHERE u.tenant_id = organização da escrita`, sem o alvo. Roda no `tx` de withTenantRls da organização da escrita, recebido de PrismaCoreSaasStore.updateUser ou de PrismaUserAccessScopeStore.replace, depois da trava da linha da organização; devolve só um número. Provado em tests/b-usuarios-por-patio-db.test.ts (T-15) e tests/users-acesso-seg-usuarios-db.test.ts."],
  [k("L1", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "-.isOrganizationAdministratorInTx", "tx.userRoleAssignment", "userRoleAssignment.count", "user_role_assignments", "PARAMETRO(tx)", "×1"), "D-DONO-2212-T13-CARGO-ADMINISTRADOR (B-DEPLOY-ACESSOS-INICIAIS F6): isOrganizationAdministratorInTx recebe o tx de withTenantRls e conta, por tenant_id e user_id, se a pessoa tem o perfil de administrador NESTA organização; devolve só sim ou não. Provado em tests/b-deploy-trava-area-db.test.ts (T-25, inclusive o administrador de outra organização). Chave também em tests/fixtures/census-contracts/t13/changes/b-deploy-trava-area-t13.json."],
  [k("L1", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "-.isOrganizationAdministratorInTx", "tx.userRoleAssignment", "userRoleAssignment.count.where.role", "roles", "PARAMETRO(tx)", "×1"), "D-DONO-2212-T13-CARGO-ADMINISTRADOR (B-DEPLOY-ACESSOS-INICIAIS F6): isOrganizationAdministratorInTx recebe o tx de withTenantRls e conta, por tenant_id e user_id, se a pessoa tem o perfil de administrador NESTA organização; devolve só sim ou não. É o filtro por perfil da MESMA consulta, sem devolver linha de roles. Provado em tests/b-deploy-trava-area-db.test.ts (T-25, inclusive o administrador de outra organização). Chave também em tests/fixtures/census-contracts/t13/changes/b-deploy-trava-area-t13.json."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger.prisma.ts", "-.readSnapshot", "tx.impoundPaymentLedger", "impoundPaymentLedger.findUnique", "impound_payment_ledgers", "PARAMETRO(tx)", "×1"), "B-LEG-M05-11 F2: readSnapshot recebe exclusivamente o tx aberto por withTenantRls e usa a chave composta tenant_id+yard_id+intent_id+operation."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger.prisma.ts", "-.readSnapshot", "tx.impoundPaymentLedger", "impoundPaymentLedger.findUnique.include.parts", "impound_payment_ledger_parts", "PARAMETRO(tx)", "×1"), "B-LEG-M05-11 F2: as partes são incluídas pela relação tenant-first do ledger dentro do mesmo tx de withTenantRls; o teste -db prova a FORCE RLS com papel sem bypass."],
  [k("L1", "src/modules/subscription-billing/providers/provider-reconciliation.prisma.ts", "PrismaProviderReconciliationRepository.close", "tx", "RAW-SQL($queryRaw) OPACO", "?", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "B-LEG-M05-11 F2: trava por id a reconciliação global do Console da Plataforma; a tabela não tem RLS e o DTO público omite tenant_id, yard_id e intent_id."],
  [k("L1", "src/modules/subscription-billing/providers/provider-reconciliation.prisma.ts", "PrismaProviderReconciliationRepository.openOrUpdate", "tx", "RAW-SQL($queryRaw) OPACO", "?", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "B-LEG-M05-11 F2: trava por ledger_id a reconciliação global, cuja unique integral torna o replay idempotente; nenhuma tabela FORCE é acessada por esta consulta."],
  // B-LEG-M10-03: unidade da pré-entrada executa no tx de withTenantRls; todas as leituras e escritas filtram tenant_id.
  [k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.runTowIntakeCompletionUnit", "tx", "RAW-SQL($queryRaw)", "work_orders", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "Trava a OS por tenant_id e id antes da conclusão, no contexto de withTenantRls."],
  [k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.runTowIntakeCompletionUnit", "tx.towIntakeActionReceipt", "towIntakeActionReceipt.create", "tow_intake_action_receipts", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "Grava recibo de ação com tenant_id na unidade da conclusão sob withTenantRls."],
  [k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.runTowIntakeCompletionUnit", "tx.towIntakeActionReceipt", "towIntakeActionReceipt.findUnique", "tow_intake_action_receipts", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "Relê recibo pela PK tenant_id, actor_user_id e client_action_id sob withTenantRls."],
  [k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.runTowIntakeCompletionUnit", "tx.workOrder", "workOrder.findFirst", "work_orders", "$TRANSACTION-SEM-SETTER-PROVADO", "×2"), "Relê a OS sob trava pelo tenant_id e id; replay relê a mesma OS."],
  [k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.runTowIntakeCompletionUnit", "tx.workOrder", "workOrder.updateManyAndReturn", "work_orders", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "Conclui somente a OS do tenant_id e id na mesma unidade do recibo."],
  [k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.runTowIntakeCompletionUnit", "tx.workOrderEvent", "workOrderEvent.create", "work_order_events", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "Cria evento com tenant_id e work_order_id na mesma unidade da conclusão."],
  [k("L2", "src/modules/work-orders/work-order-prisma.repository.ts", "new PrismaApprovalRepository(tx)", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "Aprovação usa o tx da unidade da OS no invólucro withTenantRls."],
  // B-LEG-M03-04a — as 7 pontas do construtor do contexto da unidade financeira extraído do
  // `run` (código movido 1:1) para o ato de quitação manual rodar na MESMA transação. Coladas
  // da saída do gerador no head do bloco; gerador e WRAPPERS intocados.
  [
    k("L2", "src/modules/financial-uow/financial-uow-prisma.ts", "new PrismaChequeRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04a: `createFinancialUowContextForTx` extrai 1:1 o construtor do contexto de `PrismaFinancialUnitOfWork.run` (mesmos repositórios, mesmo guard in-tx) para o ato atômico de quitação manual reutilizar as MESMAS peças financeiras dentro da SUA transação (charge-prisma.repository.ts, uma `withTenantRls` por quitação). Os dois únicos chamadores passam o `tx` do callback de `withTenantRls`, cujo setter do GUC da organização é a primeira instrução; a extração não cria acesso novo sem contexto. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04a-uow-context-tx-t13.json.",
  ],
  [
    k("L2", "src/modules/financial-uow/financial-uow-prisma.ts", "new PrismaCustomerRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04a: `createFinancialUowContextForTx` extrai 1:1 o construtor do contexto de `PrismaFinancialUnitOfWork.run` (mesmos repositórios, mesmo guard in-tx) para o ato atômico de quitação manual reutilizar as MESMAS peças financeiras dentro da SUA transação (charge-prisma.repository.ts, uma `withTenantRls` por quitação). Os dois únicos chamadores passam o `tx` do callback de `withTenantRls`, cujo setter do GUC da organização é a primeira instrução; a extração não cria acesso novo sem contexto. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04a-uow-context-tx-t13.json.",
  ],
  [
    k("L2", "src/modules/financial-uow/financial-uow-prisma.ts", "new PrismaFinancialEntryRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04a: `createFinancialUowContextForTx` extrai 1:1 o construtor do contexto de `PrismaFinancialUnitOfWork.run` (mesmos repositórios, mesmo guard in-tx) para o ato atômico de quitação manual reutilizar as MESMAS peças financeiras dentro da SUA transação (charge-prisma.repository.ts, uma `withTenantRls` por quitação). Os dois únicos chamadores passam o `tx` do callback de `withTenantRls`, cujo setter do GUC da organização é a primeira instrução; a extração não cria acesso novo sem contexto. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04a-uow-context-tx-t13.json.",
  ],
  [
    k("L2", "src/modules/financial-uow/financial-uow-prisma.ts", "new PrismaFinancialTitleLaunchRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04a: `createFinancialUowContextForTx` extrai 1:1 o construtor do contexto de `PrismaFinancialUnitOfWork.run` (mesmos repositórios, mesmo guard in-tx) para o ato atômico de quitação manual reutilizar as MESMAS peças financeiras dentro da SUA transação (charge-prisma.repository.ts, uma `withTenantRls` por quitação). Os dois únicos chamadores passam o `tx` do callback de `withTenantRls`, cujo setter do GUC da organização é a primeira instrução; a extração não cria acesso novo sem contexto. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04a-uow-context-tx-t13.json.",
  ],
  [
    k("L2", "src/modules/financial-uow/financial-uow-prisma.ts", "new PrismaFinancialTitleRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04a: `createFinancialUowContextForTx` extrai 1:1 o construtor do contexto de `PrismaFinancialUnitOfWork.run` (mesmos repositórios, mesmo guard in-tx) para o ato atômico de quitação manual reutilizar as MESMAS peças financeiras dentro da SUA transação (charge-prisma.repository.ts, uma `withTenantRls` por quitação). Os dois únicos chamadores passam o `tx` do callback de `withTenantRls`, cujo setter do GUC da organização é a primeira instrução; a extração não cria acesso novo sem contexto. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04a-uow-context-tx-t13.json.",
  ],
  [
    k("L2", "src/modules/financial-uow/financial-uow-prisma.ts", "new PrismaSupplierRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04a: `createFinancialUowContextForTx` extrai 1:1 o construtor do contexto de `PrismaFinancialUnitOfWork.run` (mesmos repositórios, mesmo guard in-tx) para o ato atômico de quitação manual reutilizar as MESMAS peças financeiras dentro da SUA transação (charge-prisma.repository.ts, uma `withTenantRls` por quitação). Os dois únicos chamadores passam o `tx` do callback de `withTenantRls`, cujo setter do GUC da organização é a primeira instrução; a extração não cria acesso novo sem contexto. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04a-uow-context-tx-t13.json.",
  ],
  [
    k("L2", "src/modules/financial-uow/financial-uow-prisma.ts", "new PrismaWorkOrderFinancialItemRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04a: `createFinancialUowContextForTx` extrai 1:1 o construtor do contexto de `PrismaFinancialUnitOfWork.run` (mesmos repositórios, mesmo guard in-tx) para o ato atômico de quitação manual reutilizar as MESMAS peças financeiras dentro da SUA transação (charge-prisma.repository.ts, uma `withTenantRls` por quitação). Os dois únicos chamadores passam o `tx` do callback de `withTenantRls`, cujo setter do GUC da organização é a primeira instrução; a extração não cria acesso novo sem contexto. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04a-uow-context-tx-t13.json.",
  ],
  // Merge da main 0636a21f3 (#784 B-LEG-M04-02c) × fábrica extraída pelo bloco: o campo `titleChanges`
  // passa a ser construído dentro de `createFinancialUowContextForTx`. Chave colada da saída do guarda
  // no resultado do merge (novasSemMotivo); gerador e WRAPPERS intocados.
  [
    k("L2", "src/modules/financial-uow/financial-uow-prisma.ts", "new PrismaFinancialTitleChangeRepository(tx)", "PARAMETRO(tx)", "×1"),
    "Merge da main 0636a21f3 (#784 B-LEG-M04-02c) com o B-LEG-M03-04a (PR #787): o #784 acrescentou `titleChanges: new PrismaFinancialTitleChangeRepository(tx)` ao contexto da unidade financeira, inline no callback de `withTenantRls` (tx provado, sem chave no inventário da main); a fábrica `createFinancialUowContextForTx` do #787 extraiu 1:1 o construtor do contexto de `PrismaFinancialUnitOfWork.run` (mesma fábrica de repositórios da UoW, mesmos chamadores sob `withTenantRls`), e o merge fiel compõe os dois: o campo do #784 passa a ser construído dentro da fábrica, onde o `tx` é parâmetro (PARAMETRO(tx)). Os únicos chamadores passam o `tx` do callback de `withTenantRls`, cujo setter do GUC da organização é a primeira instrução; a composição não cria acesso novo sem contexto. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04a-uow-title-changes-t13.json.",
  ],
  [
    k("L2", "src/modules/financial-uow/financial-uow-prisma.ts", "new PrismaFinancialAbatementRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M04-03d: o repositório de abatimentos entra na mesma fábrica de contexto da unidade financeira e recebe o `tx` do callback de `withTenantRls`; o setter do GUC da organização é a primeira instrução da transação, e todas as consultas do repositório repetem `tenant_id`. A nova ponta não cria acesso por client raiz.",
  ],
  [
    k("L1", "src/modules/auth/auth-runtime.ts", "-.createAuthSessionService", "tx.mfaEnrollment", "mfaEnrollment.findUnique", "mfa_enrollments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M11-05F (E4-4): a porta do 2º fator da RENOVAÇÃO lê o status do cadastro no `tx` do callback de withTenantRls aberto em createAuthSessionService; o GUC da organização é setado antes e a consulta repete tenant_id + user_id na chave única.",
  ],
  [
    k("L1", "src/modules/auth/auth-runtime.ts", "-.createAuthSessionService", "tx.userPermissionGrant", "userPermissionGrant.findMany", "user_permission_grants", "PARAMETRO(tx)", "×1"),
    "B-LEG-M11-05F (E4-4): as concessões individuais que obrigam ao 2º fator são lidas no MESMO `tx` tenant-scoped da porta, filtrando tenant_id, user_id, efeito, revogação e vigência — sem client raiz.",
  ],
  [
    k("L2", "src/modules/auth/services/auth-session.service.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx de callback de runWithTenantContext)", "×4"),
    "B-LEG-M11-05F (E4-4): markSecondFactor grava a marca do 2º fator no `tx` do MESMO runWithTenantContext dos outros três sítios (createSession/refreshSession/revoke), e o repositório filtra session_id + tenant_id; a chave de ×3 está em SUMIDAS.",
  ],
  [
    k("L1", "src/modules/auth/services/auth-session.service.ts", "AuthSessionService.refreshSession", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx de callback de runWithTenantContext)", "×3"),
    "B-LEG-M11-05F (E7-escopo): os 3 $executeRaw de refreshSession (l.290/295/297) são SAVEPOINT refresh_second_factor / RELEASE SAVEPOINT / ROLLBACK TO SAVEPOINT — controle de sub-transação sem tabela, literais fixos sem parâmetro (OPACO por desenho do gerador, a classe de withSampleSavepoint e normalizePairIdentity já congeladas); o tx é o do callback de runWithTenantContext(payload.tenant_id, …) (l.143), composto em auth-runtime como withTenantRls(prisma, tenantId, work), cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts); não lê nem grava dado.",
  ],
  [
    k("L2", "src/modules/support/faq/faq-prisma.repository.ts", "new PrismaFaqRepository(this.prismaClient)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/support/faq/faq-prisma.repository.ts:new RlsPrismaFaqRepository(prisma) CRU)", "×1"),
    "B-LEG-M12-10: somente a criação de FAQ GLOBAL (tenant_id NULL) usa o client raiz; a política FORCE de faq_items admite explicitamente tenant_id IS NULL no WITH CHECK, e o serviço recusa is_global sem papel de plataforma antes de chegar ao repositório. Criações da organização continuam sob withTenantRls.",
  ],
  [
    k("L2", "src/modules/support/faq/faq-prisma.repository.ts", "new RlsPrismaFaqRepository(prisma)", "CRU", "×1"),
    "B-LEG-M12-10: a fábrica entrega apenas o envoltório RLS; list/get/update abrem withTenantRls e create só usa o client raiz para tenant_id NULL após a autorização de plataforma no serviço, conforme a política FORCE global-ou-organização.",
  ],
  [
    k("L2", "src/modules/core-saas/middleware/persistent-rbac-context.middleware.ts", "new UserPermissionGrantRepository(tx)", "PARAMETRO(tx de callback de withTenantRls)", "×1"),
    "B-LEG-M11-03: o middleware resolve concessões individuais dentro do callback de withTenantRls; o tx recebido pelo UserPermissionGrantRepository já tem app.current_tenant_id definido antes da leitura e as consultas repetem tenant_id.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.ts", "-.putMap", "tx.legacyRecordMap", "legacyRecordMap.upsert", "legacy_record_maps", "PARAMETRO(tx)", "×1"),
    "B-LEG-M11-02: putMap recebe exclusivamente o tx do callback de withTenantRls aberto em persist; o setter do GUC da organização é a primeira instrução da transação antes do upsert tenant-scoped.",
  ],
  [
    k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.assignFromDispatch", "tx.workOrder", "workOrder.findFirst", "work_orders", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-O6R-07c-b1: `assignFromDispatch` (o despacho grava a atribuição, `D1-07c`) repete, linha a linha, o desenho de `PrismaWorkOrderRepository.assign` já congelado acima (`$transaction` interno, chamado só pelo `RlsPrismaWorkOrderRepository` dentro de `withTenantRls`, que seta o GUC antes); herda a mesma classificação suspeita, sem acesso novo sem contexto.",
  ],
  [
    k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.assignFromDispatch", "tx.workOrder", "workOrder.updateManyAndReturn", "work_orders", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-O6R-07c-b1: `assignFromDispatch` (o despacho grava a atribuição, `D1-07c`) repete, linha a linha, o desenho de `PrismaWorkOrderRepository.assign` já congelado acima (`$transaction` interno, chamado só pelo `RlsPrismaWorkOrderRepository` dentro de `withTenantRls`, que seta o GUC antes); herda a mesma classificação suspeita, sem acesso novo sem contexto.",
  ],
  [
    k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.assignFromDispatch", "tx.workOrderAssignment", "workOrderAssignment.create", "work_order_assignments", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-O6R-07c-b1: `assignFromDispatch` (o despacho grava a atribuição, `D1-07c`) repete, linha a linha, o desenho de `PrismaWorkOrderRepository.assign` já congelado acima (`$transaction` interno, chamado só pelo `RlsPrismaWorkOrderRepository` dentro de `withTenantRls`, que seta o GUC antes); herda a mesma classificação suspeita, sem acesso novo sem contexto.",
  ],
  [
    k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.assign", "tx.workOrderEvent", "workOrderEvent.create", "work_order_events", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-O6R-07c-b1 ciclo 2 (P-ATOMICA): o evento `work_order_assigned` passou a ser gravado DENTRO do `$transaction` que já grava a OS e a linha de `work_order_assignments` (`tx.workOrderEvent.create`), em vez de uma segunda transação; mesmo `$transaction` interno, chamado só pelo `RlsPrismaWorkOrderRepository` dentro de `withTenantRls`, que seta o GUC antes — herda a classificação suspeita das 3 chaves irmãs, sem acesso novo sem contexto.",
  ],
  [
    k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "PrismaWorkOrderRepository.assignFromDispatch", "tx.workOrderEvent", "workOrderEvent.create", "work_order_events", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-O6R-07c-b1 ciclo 2 (P-ATOMICA): o evento `work_order_assigned` passou a ser gravado DENTRO do `$transaction` que já grava a OS e a linha de `work_order_assignments` (`tx.workOrderEvent.create`), em vez de uma segunda transação; mesmo `$transaction` interno, chamado só pelo `RlsPrismaWorkOrderRepository` dentro de `withTenantRls`, que seta o GUC antes — herda a classificação suspeita das 3 chaves irmãs, sem acesso novo sem contexto.",
  ],
  [
    k("L1", "src/modules/auth/services/auth-session.service.ts", "AuthSessionService.refreshSession", "tx.userRoleAssignment", "userRoleAssignment.findMany.select.role", "roles", "PARAMETRO(tx de callback de runWithTenantContext)", "×1"),
    "B3/C3E: a relação aninhada `select.role` toca a tabela FORCE `roles` pela mesma consulta já congelada como suspeita; relação FORCE não pode desaparecer só porque a operação raiz é `userRoleAssignment.findMany`.",
  ],
  [
    k("L1", "src/modules/core-saas/services/prisma-core-saas.service.ts", "PrismaCoreSaasService.listTenantsForIdentity", "tx.user", "user.findFirst.include.role_assignments", "user_role_assignments", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B3/C3E: `include.role_assignments` alcança a tabela FORCE `user_role_assignments` dentro de uma transação cujo setter inicial não foi provado; herda a classificação suspeita da consulta raiz.",
  ],
  [
    k("L1", "src/modules/core-saas/services/prisma-core-saas.service.ts", "PrismaCoreSaasService.listTenantsForIdentity", "tx.user", "user.findFirst.include.role_assignments.include.role", "roles", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B3/C3E: a segunda relação aninhada `role_assignments.include.role` alcança a tabela FORCE `roles` na mesma transação sem setter provado; o analisador deve mantê-la suspeita separadamente.",
  ],
  [
    k("L1", "src/database/runtime-role.ts", "-.probeRuntimeRolePosture", "client", "RAW-SQL($queryRawUnsafe) OPACO", "?", "PARAMETRO(client)", "×2"),
    "a sonda da trava de boot (item 9): duas consultas ao CATÁLOGO (session_user/current_user e RUNTIME_ROLE_GUARD_SQL sobre pg_roles/pg_class/pg_rewrite/pg_depend); SQL cru sem tabela literal é OPACO por desenho do gerador — não toca tabela FORCE.",
  ],
  [
    k("L2", "src/modules/cloud-charges/cloud-charge-prisma.repository.ts", "new PrismaCloudChargeRepository(this.prismaClient)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/cloud-charges/cloud-charge-prisma.repository.ts:new RlsPrismaCloudChargeRepository(prisma) CRU)", "×1"),
    "RlsPrismaCloudChargeRepository.semForceRls(): delegação ao cru SÓ dos 10 métodos de tabelas SEM FORCE (cloud_charge_rules, cloud_charge_calculation_runs, cloud_cost_allocation_runs, tenants), como o §2.2(b) do plano manda; os três métodos de tabela FORCE são reescritos por organização.",
  ],
  [
    k("L2", "src/modules/cloud-charges/cloud-charge-prisma.repository.ts", "new RlsPrismaCloudChargeRepository(prisma)", "CRU", "×1"),
    "a fábrica do envoltório de cobrança recebe o client raiz por desenho (a mesma forma da chave `new RlsPrismaCloudUsageRepository(prisma) CRU` que existia): o envoltório é quem abre o contexto por organização.",
  ],
  // B-TRC-01 (decisão do orquestrador em docs/revisoes/TRACCAR/B-TRC-01-DECISAO-T13.md, opção (i)): as 6 chaves que a
  // ingestão do Traccar acrescenta, medidas pelo gerador no head do bloco. Gerador e WRAPPERS intocados.
  [
    k("L1", "src/modules/field-dispatch/field-dispatch-prisma.repository.ts", "-.findOperatorsForVehicleAt", "tx", "RAW-SQL($queryRaw)", "field_dispatches", "PARAMETRO(tx)", "×1"),
    "B-TRC-01: a leitura do operador no instante do fix (l.34) recebe o `tx` da fase 2 e não abre transação; o único chamador é o callback de `withTenantRlsBudget` em traccar-ingestion.service.ts l.158, cujo helper põe o setter do GUC como 1ª instrução da transação (src/database/rls.ts l.128).",
  ],
  [
    k("L1", "src/modules/field-dispatch/field-dispatch-prisma.repository.ts", "-.findOperatorsForVehicleAt", "tx", "RAW-SQL($queryRaw)", "work_orders", "PARAMETRO(tx)", "×1"),
    "B-TRC-01: a mesma consulta (l.34) junta `work_orders` à `field_dispatches` pela viatura do vínculo; mesmo `tx` da fase 2 (traccar-ingestion.service.ts l.158), sob o setter de `withTenantRlsBudget` (src/database/rls.ts l.128).",
  ],
  [
    k("L2", "src/integrations/traccar/traccar-ingestion.service.ts", "new PrismaFieldLocationRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-TRC-01: a localização `source='traccar'` é gravada pelo repositório existente no MESMO tx do recibo (l.157, atomicidade de §4.2 passo 7); o `tx` vem de `withTenantRlsBudget`, cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts l.128).",
  ],
  [
    k("L2", "src/integrations/traccar/traccar-ingestion.service.ts", "new TraccarIngestionRepository(this.options.client)", "OUTRO(this.options.client)", "×1"),
    "B-TRC-01: a quarentena SEM organização resolvida (l.277; dispositivo não mapeado ou teto de organizações) é uma instrução em autocommit, sem GUC, só na tabela GLOBAL `traccar_quarantine_items` (sem RLS, sem tenant_id, sem coordenada, sem payload — nota N-02 do plano); não toca tabela FORCE.",
  ],
  [
    k("L2", "src/integrations/traccar/traccar-ingestion.service.ts", "new TraccarIngestionRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "B-TRC-01: o SQL da fase 2 (vínculo FOR SHARE, recibo, quarentena por organização) é instanciado no callback de `withTenantRlsBudget` (l.156); o helper põe o setter do GUC da candidata como 1ª instrução da transação (src/database/rls.ts l.128) e o canário confere o tenant do vínculo e do recibo. B-TRC-02 (emenda v2.4): ×2 — a 2ª instanciação é a de eventPhaseTwo (o event.forward, l.264 do head 46dd99d1), no callback de withTenantRlsBudget: mesma forma, mesmo helper (src/database/rls.ts l.128), mesmo canário assertRowsBelongToTenant no vínculo e no recibo.",
  ],
  [
    k("L2", "src/integrations/traccar/traccar-resolution.ts", "new TraccarIngestionRepository(tx)", "PARAMETRO(tx de callback de findFirstTenantRls)", "×1"),
    "B-TRC-01: a sondagem da descoberta (l.238) roda no callback de `findFirstTenantRls`, que troca o GUC antes de cada volta (src/database/rls.ts l.156 e l.160), em transação somente leitura, e passa as linhas pelo canário `assertRowsBelongToTenant` antes de usá-las.",
  ],
  [
    k("L2", "src/modules/field-location/field-location-prisma.repository.ts", "new PrismaFieldLocationRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-SAN3-17 (Emenda 1.8, E17-07): a escrita guardada da posição do app (l.144) roda no callback de `withTenantRlsBudget` com o `input.tenantId` do ator, o mesmo da escrita sem orçamento da l.139; o helper põe o setter do GUC como 1ª instrução da transação (src/database/rls.ts l.128) e os prazos locais de trava e de instrução depois dele.",
  ],
  [
    k("L2", "src/modules/operator-profiles/operator-profile-prisma.repository.ts", "new PrismaOperatorProfileRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "B-SAN3-17 (Emenda 1.11, J-568 C2-01): o aceite e a revogação do titular pelo app (update e applyHolderConsentGrant do RlsPrismaOperatorProfileRepository) rodam no callback de `withTenantRlsBudget` com o `input.tenantId` do ator, o mesmo das variantes sem prazo; o helper põe o setter do GUC como 1ª instrução da transação (src/database/rls.ts l.128) e o `lock_timeout` local depois dele.",
  ],
  // B-TRC-02 (emenda v2.4 de escopo, docs/revisoes/TRACCAR/B-TRC-02-emenda-v2.4-acessos.md §1.2): as 6 chaves L1 da telemetria
  // veicular, coladas da saída do gerador no head do bloco, com o motivo por chave. Gerador e WRAPPERS intocados.
  [
    k("L1", "src/modules/telemetry/vehicle-telemetry-prisma.repository.ts", "-.withSampleSavepoint", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×3"),
    "B-TRC-02: os 3 $executeRaw de withSampleSavepoint (l.39/43/48) são SAVEPOINT vehicle_sample / ROLLBACK TO SAVEPOINT / RELEASE SAVEPOINT — controle de sub-transação sem tabela (OPACO por desenho do gerador, a classe de acquirePeriodLock* e normalizePairIdentity já congeladas); o tx é o do passo 7 da posição (phaseTwoSteps, l.468), que só existe dentro do callback de withTenantRlsBudget (phaseTwo), cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts l.128); não lê nem grava dado.",
  ],
  [
    k("L1", "src/modules/telemetry/vehicle-telemetry-prisma.repository.ts", "PrismaVehicleTelemetryRepository.insertEvent", "tx", "RAW-SQL($queryRaw)", "vehicle_telemetry_events", "PARAMETRO(tx)", "×1"),
    "B-TRC-02: o INSERT da linha de evento em vehicle_telemetry_events (l.93; tabela ENABLE+FORCE com política WITH CHECK no GUC, migração 20260879000000 l.81-86) recebe o tx do passo 7 de eventPhaseTwoSteps (l.344), que só existe dentro do callback de withTenantRlsBudget (eventPhaseTwo); o helper põe setTenantRlsContext(tx, tenantId) como 1ª instrução (src/database/rls.ts l.128) e a FK de 4 colunas amarra a linha ao recibo da mesma organização.",
  ],
  [
    k("L1", "src/modules/telemetry/vehicle-telemetry-prisma.repository.ts", "PrismaVehicleTelemetryRepository.insertSample", "tx", "RAW-SQL($queryRaw)", "vehicle_telemetry_events", "PARAMETRO(tx)", "×1"),
    "B-TRC-02: o INSERT da amostra (l.105) roda no passo 7 da posição ACEITA, dentro do savepoint vehicle_sample, sobre o MESMO tx do recibo (phaseTwoSteps l.468 → insertVehicleSample(ports.tx) l.500), nascido em withTenantRlsBudget (phaseTwo) com o setter do GUC como 1ª instrução (src/database/rls.ts l.128); Q1 = NÃO: nunca fora da transação da posição, nunca em quarentena.",
  ],
  [
    k("L1", "src/modules/telemetry/vehicle-telemetry-prisma.repository.ts", "PrismaVehicleTelemetryRepository.latestDeviceStatus", "tx", "RAW-SQL($queryRaw)", "vehicle_telemetry_events", "PARAMETRO(tx)", "×1"),
    "B-TRC-02: porta de LEITURA interna (plano v2 §6.6, v2.1 R1-3) para o B-TRC-04, sem chamador em src/** no head; SELECT filtrado por tenant_id sobre tabela FORCE RLS, executor = parâmetro tx por contrato (VehicleTelemetryRepository), exercida em tests/traccar-event-ingestion-db.test.ts só via withTenantRls sob papel NOBYPASSRLS (asTenant, l.200-201); quando o B-TRC-04 a chamar, o chamador entra no inventário e exige motivo próprio.",
  ],
  [
    k("L1", "src/modules/telemetry/vehicle-telemetry-prisma.repository.ts", "PrismaVehicleTelemetryRepository.latestIgnition", "tx", "RAW-SQL($queryRaw)", "vehicle_telemetry_events", "PARAMETRO(tx)", "×1"),
    "B-TRC-02: porta de LEITURA interna (plano v2 §6.6, v2.1 R1-3) para o B-TRC-04, sem chamador em src/** no head; SELECT filtrado por tenant_id sobre tabela FORCE RLS, executor = parâmetro tx por contrato, exercida em tests/traccar-event-ingestion-db.test.ts só via withTenantRls sob papel NOBYPASSRLS (asTenant, l.200-201); mesma regra da chave irmã latestDeviceStatus.",
  ],
  [
    k("L1", "src/modules/telemetry/vehicle-telemetry-prisma.repository.ts", "PrismaVehicleTelemetryRepository.listByVehicle", "tx", "RAW-SQL($queryRaw)", "vehicle_telemetry_events", "PARAMETRO(tx)", "×1"),
    "B-TRC-02: porta de LEITURA interna (plano v2 §6.6, v2.1 R1-3) para o B-TRC-04, sem chamador em src/** no head; SELECT filtrado por tenant_id e LIMIT 1..500 sobre tabela FORCE RLS, executor = parâmetro tx por contrato; presa pelo caso \"listByVehicle sob o GUC de A devolve só A; sob o GUC de B devolve 0 de A\" de tests/traccar-event-ingestion-db.test.ts (emenda v2.4 R-A4), via withTenantRls sob papel NOBYPASSRLS.",
  ],
  // B-ASS-03 (lição das Emendas 2–4 ao §4.2, valendo para o §4.3): as 2 chaves L2 do medidor diário, coladas da saída do
  // gerador no head do bloco, com o motivo por chave. Gerador e WRAPPERS intocados.
  [
    k("L2", "src/modules/subscription-billing/metering/metering-prisma.repository.ts", "new PrismaMeteringSqlExecutor(tx)", "PARAMETRO(tx)", "×1"),
    "B-ASS-03: measureTenantUsageInTx (l.155) recebe o tx por contrato; o único chamador em src/** é runSubscriptionMeasureDaily (subscription-billing.jobs.ts, withTenantRlsBudget(prisma, tenant.id, …)), que fixa o GUC da organização da volta; o medidor assere current_setting(app.current_tenant_id) = tenantId e o canário assertRowsBelongToTenant antes de gravar e lança tenant_context_missing (R-MED-4, T-MED-db-6).",
  ],
  [
    k("L2", "src/modules/subscription-billing/metering/metering-prisma.repository.ts", "new PrismaTenantUsageDailyRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-ASS-03: o upsert em tenant_usage_daily (tabela ENABLE+FORCE, T-MED-db-7) usa o MESMO tx de withTenantRlsBudget da volta da organização (subscription-billing.jobs.ts); sob FORCE, a escrita sem o GUC certo violaria a política, e o medidor lança antes de tentar (R-MED-4).",
  ],
  // B-ASS-08b · conserto da J-530 (B): a leitura da nota VIVA dentro da transação do demonstrativo, colada da saída do gerador.
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.findLiveInvoice", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statement_invoices", "PARAMETRO(tx)", "×1"),
    "B-ASS-08b (conserto da J-530, B): `SELECT provider, seq, status FROM subscription_statement_invoices WHERE statement_id = $1 AND status IN ('pending','authorized','cancel_pending') ORDER BY seq DESC LIMIT 1` sobre o tx recebido; o único chamador é `StatementSettlementService.applyReversal`, DEPOIS do `lockById` do demonstrativo, dentro de `PrismaStatementRepository.transaction` → `withTenantRls(this.client, tenantId, …)` (GUC da organização dona do demonstrativo como 1ª instrução); tabela FORCE, e o filtro por demonstrativo vem do id já resolvido pelo nosso índice, nunca do payload.",
  ],
  // B-ASS-04: as chaves L1 da porta do demonstrativo, coladas da saída do gerador no head do bloco.
  [
    k("L2", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: `writeAuditInTx` grava a linha de audit_logs (tabela FORCE) no MESMO tx do movimento de dinheiro; os dois chamadores são `StatementTx.recordAudit` (tx aberto por `PrismaStatementRepository.transaction` → `withTenantRls`, e o evento de outra organização é recusado antes) e `PrismaStatementAuditSink.record` (`withTenantRls(client, event.tenantId, …)`); provado por T-ST-db-8 e T-ST-db-10 (trilha que falha desfaz o pagamento) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.insertCredit", "tx.subscriptionCredit", "subscriptionCredit.create", "subscription_credits", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.insertIfAbsentAndLock", "tx", "RAW-SQL($queryRaw)", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.insertIfAbsentAndLock", "tx.subscriptionStatement", "subscriptionStatement.createMany", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.insertIfAbsentAndLock", "tx.subscriptionStatement", "subscriptionStatement.findUniqueOrThrow", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.insertPayment", "tx.subscriptionStatementPayment", "subscriptionStatementPayment.create", "subscription_statement_payments", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.lockById", "tx", "RAW-SQL($queryRaw)", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.lockById", "tx.subscriptionStatement", "subscriptionStatement.findUniqueOrThrow", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.lockCredit", "tx", "RAW-SQL($queryRaw)", "subscription_credits", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.lockCredit", "tx.subscriptionCredit", "subscriptionCredit.findUniqueOrThrow", "subscription_credits", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.lockPayment", "tx", "RAW-SQL($queryRaw)", "subscription_statement_payments", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.lockPayment", "tx.subscriptionStatementPayment", "subscriptionStatementPayment.findUniqueOrThrow", "subscription_statement_payments", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.saveCredit", "tx.subscriptionCredit", "subscriptionCredit.findUniqueOrThrow", "subscription_credits", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.saveCredit", "tx.subscriptionCredit", "subscriptionCredit.updateMany", "subscription_credits", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.savePayment", "tx.subscriptionStatementPayment", "subscriptionStatementPayment.findUniqueOrThrow", "subscription_statement_payments", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.savePayment", "tx.subscriptionStatementPayment", "subscriptionStatementPayment.updateMany", "subscription_statement_payments", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.saveStatement", "tx.subscriptionStatement", "subscriptionStatement.update", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "B-ASS-04: porta `StatementTx` do repositório Prisma do demonstrativo; o único criador é `PrismaStatementRepository.transaction`, que abre `withTenantRls(client, tenantId, …)` e fixa o GUC da organização antes de entregar o tx; toda instrução filtra também por `tenant_id = tenantId` (os `SELECT … FOR UPDATE` e os `updateMany`), e o isolamento é provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-04-statement-db.test.ts (T-ST-db-5: A não lê, não paga nem aplica crédito no demonstrativo de B; sem GUC, zero linhas nas 4 tabelas).",
  ],
  // B-ASS-05: a trava do slot do cofre, colada da saída do gerador no head do bloco, com o motivo.
  [
    k("L1", "src/modules/subscription-billing/vault/vault.prisma-runtime.ts", "PrismaCredentialRepository.replaceActive", "tx", "RAW-SQL($queryRaw) OPACO", "?", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-ASS-05: `SELECT id FROM billing_provider_credentials … FOR UPDATE` dentro do `$transaction` da gravação da credencial; a tabela é GLOBAL da plataforma, sem tenant_id e sem RLS (M4, exceção declarada no plano §3.2), então não há GUC a fixar e nenhuma tabela FORCE é tocada; o filtro é o slot (provider, environment, kind) e a trava serializa duas gravações do mesmo kind (o UNIQUE parcial segura a corrida da primeira gravação). Provado em tests/ass-05-vault-migration-drill-db.test.ts sob papel NOBYPASSRLS.",
  ],
  // B-USERS-ACESSO-SEG (S4 e S7): as 4 chaves que o bloco acrescenta, coladas da saída do gerador no head do bloco, com o
  // motivo por chave. Gerador e WRAPPERS intocados. A contagem de administradores (S3/S5) roda no callback de
  // `withTenantRls` do `updateUser` e não gera chave.
  [
    k("L1", "src/modules/core-saas/middleware/persistent-rbac-context.middleware.ts", "-.createPersistentAuthorizationResolver", "tx.user", "user.findFirst", "users", "PARAMETRO(tx de callback de withTenantRls)", "×1"),
    "B-USERS-ACESSO-SEG (S4): a leitura do STATUS do usuário (l.128) roda no callback de `withTenantRls(client, input.tenantId, …)` (l.123), cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts l.35), e filtra também por `tenant_id`; o `client` é parâmetro só para o teste medir a fiação sob o papel efêmero — em produção é o global (`createDefaultPersistentAuthorizationResolver`, l.94). Provado em tests/users-acesso-seg-desativacao-db.test.ts (S4·b/S4·c) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L2", "src/modules/core-saas/middleware/persistent-rbac-context.middleware.ts", "new RoleRepository(tx)", "PARAMETRO(tx de callback de withTenantRls)", "×1"),
    "B-USERS-ACESSO-SEG (S4): a mesma construção que já existia no resolvedor padrão, movida para `createPersistentAuthorizationResolver(client)` (l.123): o `tx` é o do callback de `withTenantRls`, setter do GUC como 1ª instrução (src/database/rls.ts l.35); `roles` (global ou da organização) lido sob o GUC da organização do ator.",
  ],
  [
    k("L2", "src/modules/core-saas/middleware/persistent-rbac-context.middleware.ts", "new UserRoleRepository(tx)", "PARAMETRO(tx de callback de withTenantRls)", "×1"),
    "B-USERS-ACESSO-SEG (S4): idem — os vínculos de papel do ator lidos no callback de `withTenantRls` do resolvedor (l.123), sob o GUC da organização do ator (src/database/rls.ts l.35), com `tenant_id` também no filtro do repositório.",
  ],
  // B-USERS-ACESSO-SEG (P-SEG-2 e S1, Emenda 1): as chaves que a P-SEG-2 e o reset por administrador acrescentam,
  // coladas da saída do gerador no head do bloco, com o motivo por chave. Gerador e WRAPPERS intocados. A CI do head
  // 4ddbc9a9 (P-SEG-2) pegou as duas primeiras sem motivo — registrado no diário do bloco.
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.mustChangePassword", "tx", "RAW-SQL($queryRaw)", "local_auth_credentials", "PARAMETRO(tx)", "×1"),
    "B-USERS-ACESSO-SEG (P-SEG-2): a marca da senha provisória do PAR, `SELECT must_change_password FROM local_auth_credentials WHERE tenant_id = … AND user_id = …`; o método só é chamado de dentro de transações do próprio serviço, DEPOIS de `setTenantRlsContext(tx, <organização do par>)` (religação: passos 3b e 4b de `relink`), com `tenant_id` também no filtro; só leitura. Provado em tests/users-acesso-seg-provisoria-db.test.ts (P2·r2/P2·r3) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/core-saas/middleware/persistent-rbac-context.middleware.ts", "-.createPersistentAuthorizationResolver", "tx.user", "user.findFirst.select.local_auth_credentials", "local_auth_credentials", "PARAMETRO(tx de callback de withTenantRls)", "×1"),
    "B-USERS-ACESSO-SEG (P-SEG-2): a MESMA leitura do status do S4, no callback de `withTenantRls(client, input.tenantId, …)` (setter do GUC como 1ª instrução, src/database/rls.ts l.35), passa a trazer pela relação a marca `must_change_password` da credencial do MESMO usuário; o `where` filtra por `id` e `tenant_id` da organização do ator e a relação lê sob o mesmo GUC; só leitura. Provado em tests/users-acesso-seg-provisoria-db.test.ts (P2·r4) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.selectLinkOfPairForShare", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×1"),
    "B-USERS-ACESSO-SEG (T2, UEM-02): a trava FOR SHARE do vínculo do par do ATOR na religação (`relink`, passo 3b), que serializa com o FOR UPDATE do reset por administrador (T1) no mesmo vínculo; chamada só dentro da transação da religação, DEPOIS de `setTenantRlsContext(tx, actor.tenantId)` (passo 3), com `tenant_id` e `user_id` do ator no filtro; não devolve dado. Provado em tests/users-acesso-seg-reset-serializacao-db.test.ts (SR·1b; a mutação sem a trava fica vermelha) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.resetPasswordByAdmin", "tx.user", "user.findFirst", "users", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-USERS-ACESSO-SEG (S1): o ALVO do reset por administrador lido no callback de `withTenantRlsBudget(this.prisma, actor.tenantId, …)`, cujo setter do GUC da organização ATIVA do ator é a 1ª instrução (src/database/rls.ts, `withTenantRlsBudget`); o `where` filtra também por `tenant_id = actor.tenantId` (usuário de outra organização = 404). Provado em tests/users-acesso-seg-reset-db.test.ts (S1·b/S1·c) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L2", "src/modules/auth/services/identity-link.service.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-USERS-ACESSO-SEG (S1): a revogação das sessões do ALVO do reset, no mesmo callback de `withTenantRlsBudget` (GUC da organização ativa do ator, reposto por `setTenantRlsContext` logo antes da escrita), `where` pelo par (tenant_id, user_id) do alvo. Provado em tests/users-acesso-seg-reset-db.test.ts (S1·b: a sessão viva do alvo cai) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  // B-USERS-ACESSO-SEG (conserto do #527, R1-A02): as chaves que o conserto acrescenta, coladas da saída do gerador no head
  // do conserto, com o motivo por chave. Gerador e WRAPPERS intocados.
  [
    k("L1", "src/modules/auth/services/auth-session.service.ts", "AuthSessionService.refreshSession", "tx.localAuthCredential", "localAuthCredential.findFirst", "local_auth_credentials", "PARAMETRO(tx de callback de runWithTenantContext)", "×1"),
    "B-USERS-ACESSO-SEG (conserto #527, F2, P-SESSAO-RESTRITA): o refresh é assinador e relê a marca `must_change_password` do PAR do refresh token na MESMA transação em que já relê usuário e papéis, no callback de `runWithTenantContext(payload.tenant_id, …)` (o runner de produção põe o GUC da organização do par como 1ª instrução, src/database/rls.ts); o `where` é o par (tenant_id, user_id) e só seleciona a marca; par sem linha conta como não marcado (RQ-3). Provado em tests/users-acesso-seg-provisoria-db.test.ts (A4 e A4·RQ-3) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.resetPasswordByAdmin", "tx.userRoleAssignment", "userRoleAssignment.findMany", "user_role_assignments", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-USERS-ACESSO-SEG (conserto #527, F3, P-RESET-AUTORIDADE): os vínculos de papel do ALVO do reset lidos no callback de `withTenantRlsBudget(this.prisma, actor.tenantId, …)`, cujo setter do GUC da organização ATIVA do ator é a 1ª instrução (src/database/rls.ts); o `where` filtra por `tenant_id = actor.tenantId` e pelo alvo já achado nessa organização (depois do 404 e do 409 `user_inactive`); só leitura, e nada dela sai na resposta (recusa fixa `target_not_manageable`). Provado em tests/users-acesso-seg-reset-db.test.ts (A8/A8b) e tests/users-acesso-seg-portao-db.test.ts (A8b) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.resetPasswordByAdmin", "tx.userRoleAssignment", "userRoleAssignment.findMany.select.role", "roles", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-USERS-ACESSO-SEG (conserto #527, F3, P-RESET-AUTORIDADE): idem — a chave do papel (global ou da organização) de cada vínculo do alvo, pela relação, sob o mesmo GUC da organização ativa; só a `key`, comparada com `isPlatformRole`. Provado em tests/users-acesso-seg-reset-db.test.ts (A8/A8b) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  // B-ASS-08 (parte 1): as 12 chaves dos repositórios Prisma do canal, coladas da saída do gerador no head do bloco, com o
  // motivo por chave. Os acessos sob `withTenantRls`/`forEachTenantRls` (charges, enqueue/findById/listByStatement e a
  // varredura de plataforma da outbox) NÃO geram chave: o gerador os prova sob contexto. Gerador e WRAPPERS intocados.
  [
    k("L1", "src/modules/subscription-billing/invoice-sequence.service.ts", "-.nextDpsNumberInTx", "tx", "RAW-SQL($queryRawUnsafe) OPACO", "?", "PARAMETRO(tx)", "×1"),
    "B-ASS-08: o UPSERT atômico da numeração da DPS (l.15) toca SÓ `billing_invoice_sequences`, tabela GLOBAL da plataforma (numeração do emissor; sem tenant_id e sem RLS — M5, exceção declarada no plano §3.2); nenhuma tabela FORCE é tocada e não há GUC a fixar. O `tx` é o da transação que grava a nota (rollback não consome número). Provado em tests/ass-08-channel-db.test.ts (T-NF-db-1) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.#mutate", "tx.billingOutbox", "billingOutbox.updateMany", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08: o REGISTRO do claim–chamada–registro (G8) — `updateMany` por id em billing_outbox (FORCE) — roda no callback de `withTenantRlsBudget(this.client, tenantId, …)` (l.137), cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts l.128); o tenantId é o da linha reclamada (o dispatcher passa row.tenantId). Transação curta própria, separada do claim e do fetch.",
  ],
  // Conserto J-522 (R-OBX-5, D2): o claim passou de 1 comando (`WITH picked … UPDATE`) a 3 passos na MESMA transação —
  // (1) `SELECT … FOR UPDATE SKIP LOCKED LIMIT 1`, (2) releitura do demonstrativo + cobrança viva, (3) `UPDATE` para
  // PROCESSING | SKIPPED | NEEDS_REVIEW. 2º conserto do #522 (E5″/E4): a escolha virou três picks (órfã; o demonstrativo e
  // a linha da `charge_create` numa instrução só, com SKIP LOCKED; outros tipos) e a trava de plano `enable_nestloop` local;
  // logo billing_outbox ×5 → ×7, subscription_statements ×1 → ×2 e a chave OPACO ×2 (os `set_config` do planejador), todas
  // no callback de `withTenantRlsBudget`. Literal L0 (123) intocado: nenhuma tabela FORCE nova.
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.claimNext", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×7"),
    "B-ASS-08 / R-OBX-5 + 2º conserto (E5″/E4): os 7 acessos a billing_outbox (FORCE) do claim — o pick da órfã e o dos outros tipos (`FOR UPDATE SKIP LOCKED LIMIT 1`), a pick conjunta demonstrativo + linha (`FOR NO KEY UPDATE OF s SKIP LOCKED FOR UPDATE OF o SKIP LOCKED`), o `EXISTS` da própria fila (outra charge_create no conjunto vivo do D1) na releitura e os 3 `UPDATE … WHERE id = $1` (PROCESSING | SKIPPED + skip_reason | NEEDS_REVIEW + last_error) — rodam, organização a organização, no MESMO callback de `withTenantRlsBudget(this.client, tenantId, CLAIM_BUDGET, …)`, cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts l.128); dois workers nunca pegam a mesma linha nem duas linhas do mesmo demonstrativo. Provado em tests/ass-08-channel-db.test.ts (T-OBX-db-1, T-OBX-db-3 e o vermelho-controle: sem GUC a tabela devolve zero) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.claimNext", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "B-ASS-08 / R-OBX-5 + 2º conserto (E5″): a trava do demonstrativo na pick conjunta (`FOR NO KEY UPDATE OF s SKIP LOCKED`, o demonstrativo antes da linha da fila — regra §2.1) e a releitura do demonstrativo (`SELECT s.status, s.reopened_at … WHERE s.id = $1`), na MESMA transação do claim (`withTenantRlsBudget`, GUC setado na 1ª instrução, rls.ts l.128); tabela FORCE da MESMA organização da linha reclamada — demonstrativo ocupado é pulado sem espera; pago/cancelado/reaberto/refechado → SKIPPED, nunca sai. Provado em T-OBX-db-1 e T-OBX-db-3 sob papel NOSUPERUSER NOBYPASSRLS (sem GUC o demonstrativo seria invisível e a linha nunca seria reclamada).",
  ],
  // B-ASS-08b: a ligação INSTANCIA os repositórios do canal com o client raiz (`prisma`). O gerador passa a julgar a classe
  // pela instanciação (L2) e não mais por método sem instância conhecida (L1 `INJETADO`): as chaves L1 INJETADO da parte 1
  // (#tenantsWithRefs, resolve, setExternalChargeId, find, listByProvider, listStale, markStatus ×2; o `put` virou
  // `putRefInTx` no 2º conserto) saem e as 4 instanciações abaixo entram. Os acessos a tabela FORCE dessas classes seguem sob `withTenantRls`/`withTenantRlsBudget`
  // (as chaves PARAMETRO(tx de callback de withTenantRlsBudget) acima continuam). Gerador e WRAPPERS intocados.
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.claimNext", "tx", "RAW-SQL($queryRawUnsafe) OPACO", "?", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "2º conserto do #522 (E5″, §14.2; Emenda 15): `SELECT current_setting('enable_nestloop') AS previous` — lê o valor de antes do parâmetro LOCAL do planejador; não lê nem escreve tabela nenhuma (nem FORCE).",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.claimNext", "tx", "RAW-SQL($executeRawUnsafe) OPACO", "?", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×3"),
    "2º conserto do #522 (Emenda 15): `SET LOCAL enable_nestloop = off` antes da pick conjunta e, logo depois, UMA de duas chamadas com literal fixo (`SET LOCAL enable_nestloop = on` ou `= off`, igual ao valor lido) — parâmetro LOCAL do planejador nesta transação, sem dado nem parâmetro no SQL; não lê nem escreve tabela nenhuma (nem FORCE).",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.claimNext", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statement_charges", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08 / R-OBX-5 (conserto J-522): releitura da cobrança viva (`EXISTS (SELECT 1 FROM subscription_statement_charges c WHERE c.statement_id = s.id AND c.status IN ('pending','confirmed'))`) na MESMA transação do claim (`withTenantRlsBudget`, GUC setado na 1ª instrução, rls.ts l.128); tabela FORCE da MESMA organização — cobrança viva já existente → NEEDS_REVIEW charge_already_exists, nunca 2ª cobrança. Provado em T-OBX-db-3 sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.retry", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×3"),
    "B-ASS-08 (E9, 2º conserto do #522): o `retry` guardado lê a linha junto do demonstrativo (`… JOIN billing_outbox o … FOR UPDATE OF s`), confere outra `charge_create` viva do demonstrativo e faz o `UPDATE … WHERE id = $1 AND status = 'FAILED'` — billing_outbox (FORCE) no callback de `withTenantRlsBudget(this.client, tenantId, …)`, cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts l.128). Provado em T-CHG-db-3 sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.retry", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08 (E9, 2º conserto do #522): o `retry` trava o demonstrativo PRIMEIRO (`SELECT s.id, o.kind FROM subscription_statements s JOIN billing_outbox o … FOR UPDATE OF s`, regra §2.1) no mesmo callback de `withTenantRlsBudget` (GUC na 1ª instrução, rls.ts l.128); tabela FORCE da MESMA organização. Provado em T-CHG-db-3 (i)/(ii) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  // 2º conserto do #522 (E8): o pedido de cobrança é UMA transação numa UMA conexão. O SQL de `enqueue`, `listByStatement`,
  // `findLive` e `put` foi EXTRAÍDO, sem mudar, para funções `*InTx` sobre um `tx` já aberto (os métodos delegam), e a trava
  // do D1 é o `lockStatement` da porta Prisma do pedido. As 5 chaves abaixo são as que o gerador acusou no head (a de
  // `PrismaStatementRefRepository.put` saiu: o método não tem mais SQL). Literal L0 (123) intocado: nenhuma tabela FORCE nova.
  [
    k("L1", "src/modules/subscription-billing/charges/charge-intent.prisma.ts", "-.lockStatement", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "2º conserto do #522 (E8): a trava do D1 no pedido — `SELECT id, status FROM subscription_statements WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, que filtra também por tenant_id — sobre o `tx` de `prismaChargeIntentTx(tx, tenantId)`, cujo criador é `PrismaChargeIntentRepository.transaction` (`withTenantRlsBudget`, setter do GUC na 1ª instrução, src/database/rls.ts l.128). Provado sob papel NOSUPERUSER NOBYPASSRLS em tests/ass-08-channel-db.test.ts (T-CHG-db-1/2 e T-LOCK-1a: a 4ª instrução é esta trava, depois dos 3 set_config).",
  ],
  [
    k("L1", "src/modules/subscription-billing/charges/charges.prisma.ts", "-.findLiveInTx", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statement_charges", "PARAMETRO(tx)", "×1"),
    "2º conserto do #522 (E8): o SELECT da cobrança viva de `findLive`, extraído sem mudar para rodar sobre um `tx` já aberto; os chamadores abrem a transação sob o GUC da organização — `PrismaStatementChargeRepository.findLive` (`withTenantRls`, que o gerador prova sob contexto) e `prismaChargeIntentTx` (o `tx` de `withTenantRlsBudget` do pedido, rls.ts l.128). Provado em T-CHG-db-1/2 sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "-.enqueueInTx", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx)", "×2"),
    "2º conserto do #522 (E8): o `INSERT … ON CONFLICT (idempotency_key) DO NOTHING` e o SELECT da existente de `enqueue`, extraídos sem mudar para rodar sobre um `tx` já aberto; os chamadores abrem a transação sob o GUC da organização — `PrismaOutboxRepository.enqueue` (`withTenantRls`) e `prismaChargeIntentTx` (o `tx` de `withTenantRlsBudget` do pedido, rls.ts l.128), na MESMA transação da trava do demonstrativo. Provado em T-CHG-db-1/2 e T-LOCK-1a sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "-.listByStatementInTx", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx)", "×1"),
    "2º conserto do #522 (E8): o SELECT das linhas do demonstrativo de `listByStatement`, extraído sem mudar para rodar sobre um `tx` já aberto; os chamadores abrem a transação sob o GUC da organização — `PrismaOutboxRepository.listByStatement` (`withTenantRls`) e `prismaChargeIntentTx` (o `tx` de `withTenantRlsBudget` do pedido, rls.ts l.128), lido DEPOIS da trava. Provado em T-CHG-db-1/2 sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/webhooks/statement-refs.prisma.ts", "-.putRefInTx", "tx", "RAW-SQL($queryRawUnsafe) OPACO", "?", "PARAMETRO(tx)", "×1"),
    "2º conserto do #522 (E8): o UPSERT do índice de `put`, extraído sem mudar; toca SÓ `billing_statement_refs`, tabela GLOBAL de ids (sem RLS; M5, exceção declarada S8 — leva do externalReference ao tenant_id sem varrer N organizações); nenhuma tabela FORCE é tocada. Recebe o cliente (`put`) ou o `tx` do pedido (`prismaChargeIntentTx`), onde o índice nasce na mesma transação da linha.",
  ],
  [
    k("L2", "src/modules/subscription-billing/outbox/channel.runtime.ts", "new PrismaStatementRefRepository(prisma)", "CRU", "×1"),
    "B-ASS-08b: o índice do canal com o client raiz (channel.runtime.ts l.127). TODOS os acessos da classe tocam SÓ `billing_statement_refs`, tabela GLOBAL de ids (sem dado de negócio, sem RLS — M5, exceção declarada S8): put (l.41, que delega ao UPSERT de `putRefInTx`, l.17 — chave própria acima), resolve (a organização pelo NOSSO statement_id, R-WH-5, l.45), setExternalChargeId (só UPDATE, nunca cria, l.52) e listWithCharge (l.61, acessor tipado de tabela não FORCE, que o gerador não inventaria). Nenhuma tabela FORCE é tocada e não há GUC a fixar.",
  ],
  [
    k("L2", "src/modules/subscription-billing/outbox/channel.runtime.ts", "new PrismaWebhookEventRepository(prisma)", "CRU", "×1"),
    "B-ASS-08b: os eventos do webhook para os jobs com o client raiz (channel.runtime.ts l.126). `billing_webhook_events` é GLOBAL da plataforma (a organização é desconhecida ao receber; sem RLS — M5, exceção declarada §3.2): find (webhook-events.prisma.ts l.66), markStatus (SELECT + UPDATE, l.75), listByProvider (l.99) e listStale (os órfãos do poll-pending, R-WH-8, l.107) não tocam tabela FORCE, e a linha guarda só o digest do corpo (R-WH-7).",
  ],
  [
    k("L2", "src/modules/subscription-billing/webhooks/webhook-runtime.ts", "new PrismaWebhookEventRepository(prisma)", "PARAMETRO(prisma de callback de then)", "×1"),
    "B-ASS-08b: a MESMA classe da chave anterior, instanciada pelo router do webhook (webhook-runtime.ts l.109) no 1º pedido com o canal ligado e a persistência `prisma`; o `prisma` do callback é o client raiz desestruturado do import dinâmico de src/database/prisma.ts (por isso o gerador o vê como parâmetro). Acessos só à tabela GLOBAL `billing_webhook_events` (sem RLS); nenhuma tabela FORCE é tocada. Com o canal desligado o repositório nem é resolvido (404 antes, R-WH-1).",
  ],
  [
    k("L1", "src/modules/subscription-billing/invoices/invoices.prisma.ts", "-.mirrorStatement", "tx", "RAW-SQL($executeRawUnsafe)", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "B-ASS-08b (c2): o espelho do estado da nota em subscription_statements.invoice_status (invoices.prisma.ts, mirrorStatement) é um UPDATE por id na tabela FORCE que recebe o tx por parâmetro; os ÚNICOS chamadores são os métodos de PrismaStatementInvoiceRepository, todos dentro de withTenantRls(this.client, tenantId, …) (beginIssue e #update), cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts l.35); a linha da nota e o espelho vão na MESMA transação. Provado em tests/ass-08b-invoice-leg-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS (vermelho-controle: sem GUC o UPDATE não alcança linha).",
  ],
  [
    k("L2", "src/modules/subscription-billing/outbox/channel.runtime.ts", "new PrismaOutboxRepository(prisma)", "CRU", "×1"),
    "B-ASS-08b: a outbox do canal com o client raiz (channel.runtime.ts l.125). O ÚNICO acesso da classe no client raiz sem envoltório é `#tenantsWithRefs` (outbox.prisma.ts l.160: `SELECT DISTINCT tenant_id FROM billing_statement_refs`), que lê SÓ a tabela GLOBAL de ids (sem RLS, sem dado de negócio — M5, exceção declarada S8) para listar as organizações candidatas; toda leitura e escrita em billing_outbox (FORCE) roda dentro de `withTenantRls`/`withTenantRlsBudget`/`forEachTenantRls(this.client, …)` (enqueue l.169, claimNext l.173, #mutate l.291, markDisabledProvidersVisible l.317, retry l.333, findById l.375, listByStatus l.382, listByStatement l.397, adoptionFacts l.403), cujo setter do GUC é a 1ª instrução da transação — as chaves PARAMETRO(tx de callback de withTenantRlsBudget) do claim e do retry acima. Provado em tests/ass-08-channel-db.test.ts e tests/ass-08-lock-order-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  // B-ASS-08b (§2.1 do conserto-c2 / §11 (k)): toda transação da nota trava o DEMONSTRATIVO PRIMEIRO — `lockStatement` na
  // emissão, `lockStatementOfInvoice` (a mesma trava, achada pela nota) nas mutações por id; sem ela, o INSERT da nota (KEY
  // SHARE no demonstrativo pela FK) seguido do UPDATE do espelho era o upgrade que o T-LOCK-2 acusa como ORD-0.
  [
    k("L1", "src/modules/subscription-billing/invoices/invoices.prisma.ts", "-.lockStatement", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "B-ASS-08b: `SELECT id FROM subscription_statements WHERE id = $1 FOR NO KEY UPDATE` sobre o tx recebido; o ÚNICO chamador é `PrismaStatementInvoiceRepository.beginIssue`, dentro de `withTenantRls(this.client, input.tenantId, …)`, cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts l.35) — sob FORCE, o id de outra organização não é visto e a emissão falha fechado. Provado em tests/ass-08b-invoice-leg-db.test.ts e no cenário da nota do T-LOCK-2, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/invoices/invoices.prisma.ts", "-.lockStatementOfInvoice", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statement_invoices", "PARAMETRO(tx)", "×1"),
    "B-ASS-08b: o JOIN que acha o demonstrativo da nota (`… subscription_statement_invoices i ON i.statement_id = s.id AND i.tenant_id = s.tenant_id WHERE i.id = $1 FOR NO KEY UPDATE OF s`) lê a nota SEM travá-la; os ÚNICOS chamadores são as seis mutações por id de `PrismaStatementInvoiceRepository` (markIssued, markAuthorized, markRejected, markCancelPending, markCancelFailed, markCancelled), todas dentro de `withTenantRls(this.client, tenantId, …)` — sob FORCE, a nota de outra organização não existe e a mutação não alcança nada.",
  ],
  [
    k("L1", "src/modules/subscription-billing/invoices/invoices.prisma.ts", "-.lockStatementOfInvoice", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx)", "×1"),
    "B-ASS-08b: a trava `FOR NO KEY UPDATE OF s` do mesmo JOIN — o demonstrativo da nota, antes do UPDATE condicional da linha da nota e do espelho (a mesma força do UPDATE do espelho, que não bloqueia o INSERT de filhas); mesmos chamadores, todos sob `withTenantRls`. A ordem é a do §2.1 e a prova é a do T-LOCK-2 (tests/ass-08-lock-order-db.test.ts, cenários da nota).",
  ],
  // B-O6R-09 · fatia 6 (Emenda 2 do plano v2, decisão do orquestrador; docs/revisoes/SAN3/B-O6R-09-DECISAO-T13.md): a chave
  // L2 do escopo de escrita da OS criada dentro da aprovação do orçamento, colada da saída do gerador. Gerador e WRAPPERS intocados.
  [
    k("L2", "src/modules/work-orders/work-order-scope.ts", "new PrismaWorkOrderRepository(scope.tx)", "OUTRO(scope.tx)", "×1"),
    "B-O6R-09 fatia 6: o escopo de escrita recebe o cliente da transação-mãe da aprovação do orçamento — o `tx` do callback de `withTenantRls(this.prismaClient, input.tenantId, …)` em `RlsPrismaServiceQuoteRepository.approveWithWorkOrder` (src/modules/service-quotes/service-quote-prisma.repository.ts l.153), cujo setter do GUC da organização do ator é a 1ª instrução da transação (src/database/rls.ts l.35); é o único lugar de src/** que cria `{ kind: \"prisma\", tx }` (l.157), e `workOrderRepositoryForScope` (l.29) só embrulha esse `tx`: a OS, as vistorias e o `work_order_created` são escritas de TENANT nas tabelas FORCE da organização, provadas sob papel NOSUPERUSER NOBYPASSRLS em tests/b-o6r-09-quote-approve-atomic-db.test.ts ([Q2 · evento · NOBYPASSRLS] e [Q4]).",
  ],
  // B-O6R-09 · Emenda 4 (D-B-O6R-09-ATRIBUICAO-NA-MAE; docs/revisoes/SAN3/B-O6R-09-DECISAO-T13.md, 2ª entrada): a chave L2 do
  // repositório de OS preso ao `tx` da mãe do despacho, colada da saída do gerador. Gerador e WRAPPERS intocados.
  [
    k("L2", "src/modules/work-orders/work-order-scope.ts", "new PrismaWorkOrderRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-O6R-09 Emenda 4: o repositório de OS preso ao `tx` da mãe do despacho; a atribuição da OS é gravada na transação do despacho, sob o GUC da organização posto na 1ª instrução da mãe. O ÚNICO chamador de `workOrderAssignRepositoryForTx` é `PrismaFieldDispatchRepository.txScope`, que só roda preso ao `tx` de `RlsPrismaFieldDispatchRepository.createWithEvent`/`transitionWithEvent` (o `$transaction` cuja 1ª instrução é `setTenantRlsContext(tx, tenantId)`), congelado pela guarda (vii) de `tests/b-o6r-09-dispatch-writers-guard.test.ts`. Acesso de organização, não de plataforma.",
  ],
  // B-O6R-09 · Emenda 4 × #536 (B-SAN3-23), a união do merge de c95ad4fd: a chave TRANSITIVA que o gerador deriva da chave
  // acima e da instanciação nova do #536 dentro de `PrismaWorkOrderRepository` (o cancelamento), colada da saída do gerador.
  [
    k("L2", "src/modules/work-orders/work-order-prisma.repository.ts", "new PrismaWorkOrderFinancialItemRepository(tx)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/work-orders/work-order-scope.ts:new PrismaWorkOrderRepository(tx) PARAMETRO(tx))", "×1"),
    "B-O6R-09 Emenda 4 × B-SAN3-23 (#536): a instanciação do #536 em `PrismaWorkOrderRepository` (o zerar dos itens no cancelamento, `const tx = this.client`) herda, pelo gerador, a suspeita da chave L2 de `workOrderAssignRepositoryForTx(tx)`. O repositório de OS preso ao `tx` da mãe do despacho só é usado, pelo serviço preso de `WorkOrderService.assignFromDispatch`, em `findById` e `assignFromDispatch` (o tipo `WorkOrderAssignRepository`); o cancelamento nunca roda nele. Se rodasse, seria dentro da mãe, sob o GUC da organização posto na 1ª instrução dela. Acesso de organização, não de plataforma.",
  ],
  // B-USERS-SEG-DESATIVADO (T18): a conferência da sessão viva (P-SESSAO-VIVA), colada da saída do gerador na cabeça da F3b
  // (944c7987), com o motivo por chave. Gerador e WRAPPERS intocados. Literal L0 intocado: nenhuma tabela FORCE nova.
  [
    k("L1", "src/modules/auth/services/session-liveness.service.ts", "-.check", "tx", "RAW-SQL($queryRaw)", "auth_sessions", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-USERS-SEG-DESATIVADO (P-SESSAO-VIVA): a conferência do portão, `SELECT 1 … FROM auth_sessions s JOIN users u … WHERE s.tenant_id = $tenant AND s.id = $sid AND s.user_id = $sub AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status = 'active' LIMIT 1`, no callback de `withTenantRlsBudget(prisma, tenantId, SESSION_LIVENESS_BUDGET, …)`, cujo setter do GUC da organização do TOKEN é a 1ª instrução da transação (src/database/rls.ts); só leitura, e só o veredito sai. Provado em tests/users-seg-desativado-portao-db.test.ts (T5b, T6b, T11: zero linhas da sessão alheia) sob papel NOSUPERUSER NOBYPASSRLS, com controle positivo em cada recusa (zero linhas por GUC errado daria 'inativa' para todos).",
  ],
  [
    k("L1", "src/modules/auth/services/session-liveness.service.ts", "-.check", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-USERS-SEG-DESATIVADO (P-SESSAO-VIVA): a MESMA consulta, pela junção com `users` do PAR (`u.id = s.user_id AND u.tenant_id = s.tenant_id`, `u.status = 'active'`), sob o mesmo GUC da organização do token; só leitura. Provado em tests/users-seg-desativado-portao-db.test.ts (T1b: status desligado sem revogar a sessão) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/auth/services/session-liveness.service.ts", "-.check", "tx.user", "user.findFirst", "users", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-USERS-SEG-DESATIVADO (P-SESSAO-VIVA): a via sem `sid` (token anterior ao deploy; P-SID-OBRIGATORIO), `user.findFirst({ where: { id, tenant_id, status: 'active' }, select: { id } })` no mesmo callback de `withTenantRlsBudget`, sob o GUC da organização do token; só leitura. Provado em tests/users-seg-desativado-portao-db.test.ts (T12) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  // B-ASS-09 (F7): as 2 chaves que o bloco acrescenta, coladas da saída do gerador no head do bloco (b9a5972f), com o motivo.
  // Gerador e WRAPPERS intocados. O literal L0 vai de 123 a 124: exatamente a 1 tabela FORCE nova da M6 (economic_group_members).
  [
    k("L1", "src/modules/subscription-billing/fx-rates/fx-rates.prisma.ts", "PrismaFxRatesRepository.appendVersion", "tx", "RAW-SQL($executeRaw) OPACO", "?", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-ASS-09 (P10, Emenda 2 §3.3): a trava de tabela da versão nova do câmbio, `LOCK TABLE platform_fx_rates IN SHARE ROW EXCLUSIVE MODE`, 1ª sentença da transação de `appendVersion`; não lê nem grava linha, e `platform_fx_rates` é GLOBAL (sem RLS). Provado em tests/ass-09-fx-rates-db.test.ts (T-FX-db-1, barreira de linha; M-FX-8, M-FX-16 e M-FX-17 vermelhas).",
  ],
  [
    k("L2", "src/modules/subscription-billing/economic-groups/economic-groups.prisma.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-ASS-09 (Emenda 2 §2.4): a trilha de entrar e sair de grupo, `new EnterpriseAuditLogService(new AuditLogRepository(tx)).record(…)`, gravada no `tx` da volta da organização do evento, dentro de `forEachTenantRls` (GUC na 1ª instrução da volta, rls.ts), no molde `writeAuditInTx` de statement.prisma-runtime.ts; evento de organização fora da troca recusa a troca (MembershipAuditTenantError). Provado em tests/ass-09-groups-db.test.ts (T-GRP-db-3 (b) e T-GRP-db-1: a trilha só da troca que valeu).",
  ],
  [
    k("L1", "src/database/session-timezone.ts", "-.probeSessionTimezone", "client", "RAW-SQL($queryRawUnsafe) OPACO", "?", "PARAMETRO(client)", "×1"),
    "B-DB-FUSO-UTC, Emenda 2 E2.1: `probeSessionTimezone` executa somente `SELECT current_setting('TimeZone') AS tz`; é leitura da configuração da sessão, sem acesso a tabela (inclusive FORCE RLS). Chave colada da saída do gerador do T13.",
  ],
  // B-ASS-08c1a: a confirmação da posse antes do POST e o registro transacional do desfecho da cobrança. As 4 chaves são as que
  // o gerador acusou no head; todas no callback de `withTenantRlsBudget(this.client, tenantId, …)`, cujo setter do GUC é a 1ª
  // instrução da transação (src/database/rls.ts l.128). Literal L0 intocado: nenhuma tabela FORCE nova.
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.confirmLease", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1a ([LEASE-02]): `SELECT id FROM billing_outbox WHERE id = $1 AND status = 'PROCESSING' AND claimed_by = $2 AND attempt_started_at = $3 FOR UPDATE` — a posse confirmada numa transação curta que termina antes do POST remoto; billing_outbox (FORCE) da MESMA organização. Provado em tests/ass-08c-lease-db.test.ts (L1b, L1c, L3) e no cenário `outbox.confirmLease` do T-LOCK-2, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.recordChargeOutcome", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1a ([REG-TX], passo 1): `SELECT … FROM subscription_statements WHERE id = $1 FOR NO KEY UPDATE`, sem SKIP LOCKED — o registro espera quem está com o demonstrativo; tabela FORCE da MESMA organização (o id de outra não é visto e o registro devolve `false`). Provado em tests/ass-08c-register-db.test.ts (RG1, RG2, RACE-6, R1-db) e no cenário `outbox.recordChargeOutcome` do T-LOCK-2.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.recordChargeOutcome", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1a ([REG-TX], passo 2): `UPDATE billing_outbox SET status = 'SENT' … WHERE id = $1 AND status = 'PROCESSING' AND claimed_by = $2 AND attempt_started_at = $3 RETURNING id` — condicionado à posse, depois da trava do demonstrativo (ORD-1 do T-LOCK-2); 0 linhas desfaz a transação inteira. Provado em tests/ass-08c-register-db.test.ts (RG2) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.recordChargeOutcome", "tx", "RAW-SQL($executeRawUnsafe)", "subscription_statement_charges", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1a ([REG-TX], passo 3): `INSERT INTO subscription_statement_charges … ON CONFLICT (provider, external_charge_id) DO NOTHING`, com `tenant_id` e `statement_id` da linha do demonstrativo travada no passo 1 (nunca do payload); tabela FORCE da MESMA organização. Provado em tests/ass-08c-register-db.test.ts (RG1: falha injetada depois do INSERT desfaz cobrança, ref e SENT).",
  ],
  // B-ASS-08c1b: a fila operável (o guard do reopen no `tx`, o pedido e o cancelamento de cobrança, a revisão da fila). Cada
  // chave é a que o gerador acusou no head, só acréscimo; todas sobre o `tx` de uma transação JÁ ABERTA sob o GUC da
  // organização. Literal L0 intocado: nenhuma tabela FORCE nova.
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.hasOutboxNeedsReview", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx)", "×1"),
    "B-ASS-08c1b (P8, [GUARD-01]): `SELECT 1 FROM billing_outbox WHERE statement_id = $1 AND status = 'NEEDS_REVIEW' LIMIT 1`, só leitura, no MESMO `tx` do `reopen` (o `withTenantRls(this.client, tenantId, …)` do `PrismaStatementRepository.transaction`), depois da trava do demonstrativo; billing_outbox (FORCE) da MESMA organização. Provado em tests/ass-08c-outbox-review-db.test.ts (RO1, pela rota, 1 conexão) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/charges/charges.prisma.ts", "-.listByStatementInTx", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statement_charges", "PARAMETRO(tx)", "×1"),
    "B-ASS-08c1b (P9a): `SELECT * FROM subscription_statement_charges WHERE statement_id = $1 ORDER BY created_at`, só leitura, sobre o `tx` de `prismaChargeIntentTx(tx, tenantId)` (o `withTenantRlsBudget` de `PrismaChargeIntentRepository.transaction`, setter do GUC na 1ª instrução, rls.ts l.128), DEPOIS da trava do demonstrativo; tabela FORCE da MESMA organização. Provado em tests/ass-08c-charge-cancel-db.test.ts (CC4) e no cenário `chargeIntent.cancel` do T-LOCK-2, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "-.skipPendingChargeCreateInTx", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx)", "×1"),
    "B-ASS-08c1b (P9a, regra 3): `UPDATE billing_outbox SET status = 'SKIPPED', skip_reason = NULL, last_error = $3 … WHERE id = $1 AND tenant_id = $2 AND kind = 'charge_create' AND status = 'PENDING' RETURNING *`, com a organização no predicado além do RLS, sobre o `tx` de `prismaChargeIntentTx` e DEPOIS da trava do demonstrativo (ORD-1 do T-LOCK-2); billing_outbox (FORCE) da MESMA organização. Provado em tests/ass-08c-charge-cancel-db.test.ts (CC5) e no cenário `chargeIntent.cancel (PENDING → SKIPPED)` do T-LOCK-2.",
  ],
  // B-ASS-08c1c (plano §4.10 e Emenda 1.2): as 3 chaves que o bloco acrescenta, medidas pelo gerador no head do bloco. Gerador e
  // WRAPPERS intocados. As três recebem o `tx` de um helper que põe o setter do GUC da organização como 1ª instrução.
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "-.providerPaymentRecordedInTx", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statement_payments", "PARAMETRO(tx)", "×1"),
    "B-ASS-08c1c ([REG-PAID], §9 D-4): `SELECT 1 FROM subscription_statement_payments WHERE statement_id = $1 AND source = $2 AND external_charge_id = $3 LIMIT 1`, só leitura, recebe o `tx` e não abre transação; o único chamador é `PrismaOutboxRepository.recordChargeOutcome` (outbox.prisma.ts l.536), dentro do callback de `withTenantRlsBudget(this.client, tenantId, CLAIM_BUDGET, …)` (l.507), cujo helper põe o setter do GUC como 1ª instrução da transação (src/database/rls.ts l.128), DEPOIS do `FOR NO KEY UPDATE` do demonstrativo; tabela FORCE da MESMA organização. Provado em tests/ass-08c-race-db.test.ts (RACE-7) e no cenário `outbox.recordChargeOutcome.reread` do T-LOCK-2, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "-.skipChargeCreateInTx", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx)", "×1"),
    "B-ASS-08c1c (plano §4.0 item 3): `UPDATE billing_outbox SET status = 'SKIPPED', skip_reason = $3 … WHERE id = $1 AND tenant_id = $2 AND kind = 'charge_create' AND status = ANY($4) RETURNING *`, com a organização no predicado além do RLS, recebe o `tx` de `prismaChargeIntentTx(tx, tenantId)` (charge-intent.prisma.ts l.54), e os dois caminhos que o montam abrem por helper com o setter do GUC na 1ª instrução: `PrismaChargeIntentRepository.transaction` → `withTenantRlsBudget` (charge-intent.prisma.ts l.64; src/database/rls.ts l.128) e `StatementTx.charging()` (statement.prisma-runtime.ts l.367) dentro de `PrismaStatementRepository.transaction` → `withTenantRls` (statement.prisma-runtime.ts l.406; src/database/rls.ts l.35), sempre DEPOIS da trava do demonstrativo. Provado em tests/ass-08c-close-enqueue-db.test.ts (RF4), tests/ass-08c-eager-db.test.ts (EG1, EG3) e nos cenários `service.close.refecha`/`service.*.eager` do T-LOCK-2.",
  ],
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.syncCharge", "tx", "RAW-SQL($executeRawUnsafe)", "subscription_statement_charges", "PARAMETRO(tx)", "×1"),
    "B-ASS-08c1c (R2-03, plano §4.7): `UPDATE subscription_statement_charges SET status = $3 … WHERE tenant_id = $1 AND statement_id = $2 AND (external_charge_id = $5 | status = $5)`, com a organização no predicado além do RLS, sobre o `tx` de `prismaTx(tx, tenantId)`, que só nasce dentro de `PrismaStatementRepository.transaction` → `withTenantRls(this.client, tenantId, …)` (statement.prisma-runtime.ts l.406), cujo helper põe o setter do GUC como 1ª instrução (src/database/rls.ts l.35); os chamadores (`StatementSettlementService`) travam o demonstrativo antes. Provado em tests/ass-08c-sync-db.test.ts (TS-1a, TS-2, TS-3, PP-1) e no cenário `settlement.sync` do T-LOCK-2.",
  ],
  [
    k("L2", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-ASS-08c1b: a trilha das ações do operador sobre a fila (`writeOutboxAuditInTx`), o MESMO molde de `writeAuditInTx` do statement.prisma-runtime.ts — `EnterpriseAuditLogService(new AuditLogRepository(tx))` sobre o `tx` da própria ação (o `withTenantRlsBudget` da organização): se a trilha falhar, a ação cai junto; `audit_logs` da MESMA organização. Provado em tests/ass-08c-charge-cancel-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.retryByOperator", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×3"),
    "B-ASS-08c1b (F5, Emenda 1 §3.3): o `/retry` do operador — as MESMAS 3 instruções do `retry` (as constantes REOPEN_OWNER_SQL, REOPEN_SIBLINGS_SQL e REOPEN_UPDATE_SQL: a junção com o demonstrativo, as irmãs vivas e o UPDATE … WHERE id AND tenant_id AND status = 'FAILED', que regrava a data nova no payload) no callback de `withTenantRlsBudget(this.client, tenantId, …)` (GUC na 1ª instrução, rls.ts l.128); billing_outbox (FORCE) da MESMA organização, com `tenant_id` no predicado. Provado em tests/ass-08c-outbox-review-db.test.ts (RS2, RS3, RS3c, RS6-RS9) e no cenário `outbox.retryByOperator` do T-LOCK-2, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.retryByOperator", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1b (F5): a trava do demonstrativo do `/retry` do operador (REOPEN_OWNER_SQL: `… JOIN billing_outbox o ON … AND o.tenant_id = s.tenant_id WHERE o.id = $1 AND o.tenant_id = $2 FOR UPDATE OF s`), a 1ª instrução depois do GUC; tabela FORCE da MESMA organização. Provado no T-LOCK-2 (`outbox.retryByOperator`: o demonstrativo primeiro) e em RS3c (o superusuário não acha a linha de outra organização).",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.resolve", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "B-ASS-08c1b (F5, P10): o `/resolve` — a junção com o demonstrativo ([RESOLVE-LOCK]) e o UPDATE NEEDS_REVIEW → FAILED com `tenant_id` no predicado, sem tocar no `last_error`, no callback de `withTenantRlsBudget(this.client, tenantId, …)`; billing_outbox (FORCE) da MESMA organização. Provado em tests/ass-08c-outbox-review-db.test.ts (RS1, RS3, RS3c, RS4) e no cenário `outbox.resolve` do T-LOCK-2.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.resolve", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1b (F5, [RESOLVE-LOCK]): `… FROM subscription_statements s JOIN billing_outbox o … WHERE o.id = $1 AND o.tenant_id = $2 FOR UPDATE OF s` — o demonstrativo travado PRIMEIRO (regra §2.1, ORD-1 do T-LOCK-2), no callback de `withTenantRlsBudget`; tabela FORCE da MESMA organização.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.recordChargeCancelOutcome", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1b (F6, [CANCEL-TX], passo 1): `SELECT id FROM subscription_statements WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE` — o registro do cancelamento trava o demonstrativo PRIMEIRO, no callback de `withTenantRlsBudget(this.client, tenantId, …)` (GUC na 1ª instrução, rls.ts l.128); tabela FORCE da MESMA organização. Provado em tests/ass-08c-charge-cancel-db.test.ts (CC1, CC6-*) e no cenário `outbox.recordChargeCancelOutcome` do T-LOCK-2, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.recordChargeCancelOutcome", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1b (F6, [CANCEL-TX], passo 2): `UPDATE billing_outbox SET status = 'SENT', external_id = $5 … WHERE id = $1 AND tenant_id = $2 AND status = 'PROCESSING' AND claimed_by = $3 AND attempt_started_at = $4 RETURNING id` — a linha do cancelamento, com a posse no predicado, depois da trava do demonstrativo (ORD-1); 0 linhas = nada escrito. billing_outbox (FORCE) da MESMA organização.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.recordChargeCancelOutcome", "tx", "RAW-SQL($executeRawUnsafe)", "subscription_statement_charges", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1b (F6, [CANCEL-TX], passo 3): `UPDATE subscription_statement_charges SET status = 'cancelled', cancelled_at = $4 WHERE tenant_id = $1 AND provider = $2 AND external_charge_id = $3 AND status IN (<a lista gerada de CHARGE_RULES.cancelTarget>)` — a cobrança da tabela, só se a cobrança é alvo de cancelamento (`CHARGE_RULES`, `cancelTarget`: `pending` e o estado desconhecido; conserto da J-579), com a organização no predicado; tabela FORCE da MESMA organização. Provado em tests/ass-08c-charge-cancel-db.test.ts (CC1; CC6f: a injeção de falha depois deste passo desfaz tudo).",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.recordChargeCancelOutcome", "tx", "RAW-SQL($executeRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c1b (F6, [CANCEL-TX], passo 4): `UPDATE billing_outbox SET status = 'SKIPPED', skip_reason = NULL, last_error = 'charge_cancelled' … WHERE id = $1 AND tenant_id = $2 AND kind = 'charge_create' AND status = 'SENT'` — a `charge_create` alvo deixa o conjunto vivo MANTENDO o `external_id` (EK1); billing_outbox (FORCE) da MESMA organização. Provado em tests/ass-08c-charge-cancel-db.test.ts (CC1: `external_id` mantido, `skip_reason` NULL).",
  ],
  // B-ASS-08c2 (plano de abertura §4.17 e §4.1 item 5): as chaves que o bloco acrescenta, medidas pelo gerador no head do bloco,
  // só acréscimo. Gerador e WRAPPERS intocados; literal L0 intocado (nenhuma tabela FORCE nova).
  [
    k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.invoiceIntentFacts", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statement_invoices", "PARAMETRO(tx)", "×1"),
    "B-ASS-08c2 (F3, §4.1 item 5): `SELECT COALESCE(max(seq), 0)::int AS max FROM subscription_statement_invoices WHERE statement_id = $1`, só leitura, no MESMO `tx` do movimento (o `tx` de `prismaTx(tx, tenantId)`, que só nasce dentro de `PrismaStatementRepository.transaction` → `withTenantRls(this.client, tenantId, …)`, cujo helper põe o setter do GUC da organização como 1ª instrução, src/database/rls.ts), chamado pelas funções da intenção de nota do settlement DEPOIS da trava do demonstrativo (`lockOrNotFound`/`lockById`). Tabela FORCE da mesma organização: a RLS recorta a leitura.",
  ],
  // B-ASS-08c3 (plano `plano-B-ASS-08c3-fechamento.md` §4.7, §4.3 e F-I1/F-I1b da Emenda 1, "a FROZEN final e o T13"): as 5
  // chaves que o bloco acrescenta, coladas da saída do gerador no head da integração (edd579f4), com o motivo e a fatia por
  // chave. Gerador e WRAPPERS intocados; literal L0 intocado (nenhuma tabela FORCE nova; nenhuma migração no bloco).
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.confirmCancelledByOperator", "tx", "RAW-SQL($queryRawUnsafe)", "subscription_statements", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c3, F-B4 (F-B4a da Emenda 1; plano §4.7 passo 1, [CONFIRM-LOCK]): `SELECT o.id, … FROM billing_outbox o JOIN subscription_statements s ON s.id = o.statement_id AND s.tenant_id = o.tenant_id WHERE o.id = $1 AND o.tenant_id = $2 FOR NO KEY UPDATE OF s FOR UPDATE OF o` — o demonstrativo travado PRIMEIRO (a ordem do [CANCEL-TX]), no callback de `withTenantRlsBudget(this.client, tenantId, CLAIM_BUDGET, …)`, cujo setter do GUC da organização do CORPO é a 1ª instrução (src/database/rls.ts l.128); tabela FORCE da MESMA organização, com `tenant_id` no predicado. Provado em tests/ass-08c3-cancel-conferido-db.test.ts (CF1, CF5: id de B com o tenantId de A → 404; CF9: a trava do demonstrativo antes de qualquer escrita) e no cenário `outbox.confirmCancelledByOperator` do T-LOCK-2, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.confirmCancelledByOperator", "tx", "RAW-SQL($queryRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "B-ASS-08c3, F-B4 (F-B4a da Emenda 1; plano §4.7 passos 1 e 5): as 2 instruções sobre billing_outbox — a leitura travada da linha no MESMO SELECT do [CONFIRM-LOCK] (`FOR UPDATE OF o`) e o `UPDATE billing_outbox SET status = 'SENT', external_id = $3 … WHERE id = $1 AND tenant_id = $2 RETURNING *`, só depois de o [CONFIRM-CODES] aceitar a linha (charge_cancel em NEEDS_REVIEW com charge_not_listed ou charge_state_unknown) e de o chargeId do corpo bater com o payload (senão 422, sem escrita); o `external_id` é a cobrança cancelada, nunca nulo (EK1). No callback de `withTenantRlsBudget` (GUC na 1ª instrução); billing_outbox (FORCE) da MESMA organização. Provado em tests/ass-08c3-cancel-conferido-db.test.ts (CF1 a CF5, CF-T1) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.confirmCancelledByOperator", "tx", "RAW-SQL($executeRawUnsafe)", "subscription_statement_charges", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c3, F-B4 (F-B4a da Emenda 1; plano §4.7 passo 5, o efeito do [CANCEL-TX]): `UPDATE subscription_statement_charges SET status = 'cancelled', cancelled_at = $4 WHERE tenant_id = $1 AND provider = $2 AND external_charge_id = $3 AND status IN (<a lista gerada de CHARGE_RULES.cancelTarget>)` — a MESMA instrução do [CANCEL-TX] passo 3 (conserto único do #608, A-1: só a cobrança alvo de cancelamento vira `cancelled`), com a organização no predicado além do RLS, no callback de `withTenantRlsBudget`; tabela FORCE da MESMA organização. Provado em tests/ass-08c3-cancel-conferido-db.test.ts (CF-A1 no Prisma sob papel NOSUPERUSER NOBYPASSRLS: paga, estornada ou contestada fica; pendente vira `cancelled`; CF5: nada muda em B).",
  ],
  [
    k("L1", "src/modules/subscription-billing/outbox/outbox.prisma.ts", "PrismaOutboxRepository.confirmCancelledByOperator", "tx", "RAW-SQL($executeRawUnsafe)", "billing_outbox", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-ASS-08c3, F-B4 (F-B4a da Emenda 1; plano §4.7 passo 5, o efeito do [CANCEL-TX] passo 4): `UPDATE billing_outbox SET status = 'SKIPPED', skip_reason = NULL, last_error = 'charge_cancelled' … WHERE id = $1 AND tenant_id = $2 AND kind = 'charge_create' AND status = 'SENT'` — a `charge_create` alvo deixa o conjunto vivo MANTENDO o `external_id` (EK1), no callback de `withTenantRlsBudget`; billing_outbox (FORCE) da MESMA organização. Provado em tests/ass-08c3-cancel-conferido-db.test.ts (CF1: a charge_create alvo SKIPPED com o external_id mantido; CF6: a saída depois da confirmação).",
  ],
  [
    k("L1", "src/modules/subscription-billing/vault/vault.prisma-runtime.ts", "PrismaProviderConfigRepository.enableLocked", "tx", "RAW-SQL($queryRaw) OPACO", "?", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-ASS-08c3, F-A2 (plano §4.3, [ENABLE-TX]): `SELECT provider, kind, … FROM billing_provider_configs WHERE provider = ${provider} FOR UPDATE` dentro do `$transaction` do `enable`, antes de o serviço avaliar as precondições ([ENABLE-GATE]) e de gravar `enabled` no MESMO tx; a tabela é GLOBAL da plataforma, sem tenant_id e sem RLS (migração 20260899000000_ass05_billing_vault: \"SEM política de RLS, exceção declarada\"; plano §7 item 6), sob `platform:billing-providers:manage`, então não há GUC a fixar e nenhuma tabela FORCE é tocada — a MESMA classe da chave irmã `PrismaCredentialRepository.replaceActive` (B-ASS-05) já congelada acima. Provado em tests/ass-08c3-provider-routes-db.test.ts (EN1 a EN5, EN8) e no cenário `providerConfig.enableLocked` do T-LOCK-2.",
  ],  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.chargeSharedPasswordFailure", "tx.user", "user.findFirst", "users", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.groupOfTenantToday", "tx", "RAW-SQL($queryRaw)", "economic_group_members", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.identityOfPair", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.lockEarlierLinksOfIdentity", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.resolveResetFamily", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×2"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.resolveResetFamily", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/auth/services/password-family.ts", "-.readLoginPasswordPairs", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×3"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/auth/services/password-family.ts", "-.readLoginPasswordPairs", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×2"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/auth/services/password-family.ts", "-.readLoginPasswordPairs", "tx", "RAW-SQL($queryRaw)", "local_auth_credentials", "PARAMETRO(tx)", "×2"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/services/group-peer-probe.ts", "-.probeGroupPeers", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/services/group-peer-probe.ts", "-.readMembership", "tx", "RAW-SQL($queryRaw)", "economic_group_members", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/services/group-peer-probe.ts", "-.readPeerUsers", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/services/group-peer-probe.ts", "-.readPeerUsers", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/services/user-creation-log.ts", "-.confirmAccessGrant", "tx.userCreationLog", "userCreationLog.updateMany", "user_creation_log", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/services/user-creation-log.ts", "-.confirmCreation", "tx.userCreationLog", "userCreationLog.updateMany", "user_creation_log", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/services/user-creation-log.ts", "-.insertCancelledCreation", "tx.userCreationLog", "userCreationLog.create", "user_creation_log", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/services/user-creation-log.ts", "-.openCreationLog", "tx.userCreationLog", "userCreationLog.create", "user_creation_log", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/store/prisma-core-saas.store.ts", "PrismaCoreSaasStore.createUser", "tx.user", "user.findFirst", "users", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L1", "src/modules/core-saas/store/prisma-core-saas.store.ts", "PrismaCoreSaasStore.grantAccess", "tx.user", "user.findFirst", "users", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/auth/services/identity-link.service.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx)", "×2"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/auth/services/identity-link.service.ts", "new LocalAuthCredentialRepository(tx)", "PARAMETRO(tx)", "×3"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/auth/services/password-family.ts", "new IdentityLinkRepository(tx)", "PARAMETRO(tx)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new IdentityLinkEventRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new IdentityLinkRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new LocalAuthCredentialRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new RoleRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new UserRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  [
    k("L2", "src/modules/core-saas/store/prisma-core-saas.store.ts", "new UserRoleRepository(tx)", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "IS2C/T13: chave nova medida por comm e dentro do diff.",
  ],
  // B-APP-ORG-2S, Emenda 1.8.3.17 (C5-02 e C2-04; o censo do A8): as 2 chaves deste conserto, com motivo próprio.
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.lockOtherLinksOfIdentityForShare", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×1"),
    "B-APP-ORG-2S, Emenda 1.8.3.17 §2.1 (C5-02): `SELECT tenant_id FROM auth_identity_links WHERE tenant_id = <outro pátio> AND identity_id = <identidade do ator> FOR SHARE`, organização a organização, com `setTenantRlsContext(tx, <outro pátio>)` antes de cada leitura e o GUC do pátio ativo reposto no `finally`; o `tx` é o da transação da religação, e o resultado só passa por `assertRowsBelongToTenant` (a leitura trava e não devolve dado a ninguém). Provado em tests/bapporg2s_senha-corrida-db.test.ts (GR8-LV e GR8-RV, nas 2 ordens de id, pelo app real sob papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L2", "src/modules/auth/auth-runtime.ts", "new LocalAuthCredentialRepository(tx)", "PARAMETRO(tx)", "×2"),
    "B-APP-ORG-2S, Emenda 1.8.3.17 §2.2 (C2-04): a 2ª ocorrência é a volta de `clearAcrossPairs` em `acrossPairsInTx`, com a `tx` da transação do login (`withTenantRls` do pátio do login), o GUC de cada par posto antes da escrita e o do pátio do login reposto no `finally`; substitui o espelho que abria transação própria no cliente global. Provado em tests/bapporg2s_login-conexao-db.test.ts (GL-POOL1, o app com 1 conexão) e tests/bapporg2s_login-pares-db.test.ts (GL2 e GL5, sob papel NOSUPERUSER NOBYPASSRLS).",
  ],
  // B-GRUPO-GESTOR, Emenda 3 §2.3/§2.4: a trilha do pátio é gravada dentro da transação de duas voltas da marca.
  [
    k("L2", "src/modules/subscription-billing/economic-groups/economic-group-managers.prisma.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-GRUPO-GESTOR, Emenda 3: o AuditLogRepository recebe o tx da transação única de grant/revoke; antes da trilha o repositório fixa o GUC do pátio com setTenantRlsContext, e só depois troca para a organização platform para gravar a marca e a trilha global. Provado em tests/grupo-gestor-marca-db.test.ts (RLS-1/T-ORG-SIS) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  // B-GRUPO-GESTOR (1a, F2), Emenda 3 §2.3/§2.4: o passo 0 do Painel lê a marca da própria pessoa.
  [
    k("L1", "src/modules/group-panel/group-panel.prisma.ts", "PrismaGroupManagerMarksReader.listMarksForActor", "tx.economicGroupManager", "economicGroupManager.findMany", "economic_group_managers", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-GRUPO-GESTOR, Emenda 3 §2.3 (passo 0 do Painel): a 1ª instrução do `$transaction` é `setIdentityRlsContext(tx, actor)` — o setter de `src/database/rls.ts` que o gerador não reconhece como setter —, que fixa o GUC de organização no pátio ATIVO do token e o GUC de identidade pelo par re-resolvido; a leitura filtra por `identity_id` e passa pelo canário `assertMarksOfIdentity`. Provado em tests/grupo-gestor-isolamento-db.test.ts (LMK-1 a LMK-4, GM-1 a GM-5) sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  // B-APP-ORG-2S-c (SC): as 6 chaves da guarda de saída de grupo, com motivo próprio.
  [
    k("L1", "src/modules/core-saas/services/grant-group-guard.ts", "-.endGrant", "tx.authSession", "authSession.updateMany", "auth_sessions", "PARAMETRO(tx)", "×1"),
    "B-APP-ORG-2S-c (SC, D3-2): a queda do acesso por saída de grupo revoga as sessões do par `(Y, usuário)` com `where` em `tenant_id` e `user_id`; o `tx` é sempre o de uma transação que já pôs o GUC do pátio Y do par na 1ª instrução: `withTenantRlsBudget` da sessão viva, `runWithTenantContext` da renovação, `setTenantRlsContext(tx, requestedTenantId)` da troca de organização, `withTenantRls` do candidato do Entrar e do `isGrantOutsideGroup` do store. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X1 e a renovação do X2, sob papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/core-saas/services/grant-group-guard.ts", "-.endGrant", "tx.user", "user.updateMany", "users", "PARAMETRO(tx)", "×1"),
    "B-APP-ORG-2S-c (SC, D3-2): a queda inativa o usuário de Y (`where` em `id`, `tenant_id` e `status: active`; idempotente); o `tx` é sempre o de uma transação que já pôs o GUC do pátio Y do par na 1ª instrução: `withTenantRlsBudget` da sessão viva, `runWithTenantContext` da renovação, `setTenantRlsContext(tx, requestedTenantId)` da troca de organização, `withTenantRls` do candidato do Entrar e do `isGrantOutsideGroup` do store. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X1 e X4, sob papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/core-saas/services/grant-group-guard.ts", "-.isGrantOutsideGroup", "tx.authIdentityLink", "authIdentityLink.findFirst", "auth_identity_links", "PARAMETRO(tx)", "×1"),
    "B-APP-ORG-2S-c (SC, X5): a única leitura do par que não é `concessao` — o modo do vínculo `(Y, usuário)`, `where` em `tenant_id` e `user_id`; o `tx` é sempre o de uma transação que já pôs o GUC do pátio Y do par na 1ª instrução: `withTenantRlsBudget` da sessão viva, `runWithTenantContext` da renovação, `setTenantRlsContext(tx, requestedTenantId)` da troca de organização, `withTenantRls` do candidato do Entrar e do `isGrantOutsideGroup` do store. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X5) e no custo da HD1 (tests/bapporg2sc_custo-db.test.ts).",
  ],
  [
    k("L1", "src/modules/core-saas/services/grant-group-guard.ts", "-.readGrantOrigin", "tx.userCreationLog", "userCreationLog.findFirst", "user_creation_log", "PARAMETRO(tx)", "×1"),
    "B-APP-ORG-2S-c (SC, D3-2): a origem do acesso é a linha `concessao` do registro de criações de `(Y, usuário)` (o `origin_tenant_id` gravado pela S2a), `where` em `tenant_id` e `user_id`; o `tx` é sempre o de uma transação que já pôs o GUC do pátio Y do par na 1ª instrução: `withTenantRlsBudget` da sessão viva, `runWithTenantContext` da renovação, `setTenantRlsContext(tx, requestedTenantId)` da troca de organização, `withTenantRls` do candidato do Entrar e do `isGrantOutsideGroup` do store. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X1–X6).",
  ],
  [
    k("L1", "src/modules/core-saas/services/grant-group-guard.ts", "-.readMembershipRows", "tx", "RAW-SQL($queryRaw)", "economic_group_members", "PARAMETRO(tx)", "×1"),
    "B-APP-ORG-2S-c (SC, D3-2): `SELECT … FROM economic_group_members WHERE tenant_id = <pátio>`, com o resultado passado por `assertRowsBelongToTenant`; para Y, sob o GUC de Y; para o pátio de origem, com `setTenantRlsContext(tx, <origem>)` antes e o GUC de Y reposto no `finally` (o mesmo desenho de `group-peer-probe.readMembership`); o `tx` é sempre o de uma transação que já pôs o GUC do pátio Y do par na 1ª instrução: `withTenantRlsBudget` da sessão viva, `runWithTenantContext` da renovação, `setTenantRlsContext(tx, requestedTenantId)` da troca de organização, `withTenantRls` do candidato do Entrar e do `isGrantOutsideGroup` do store. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X1–X4, a virada do dia em São Paulo).",
  ],
  [
    k("L2", "src/modules/core-saas/services/grant-group-guard.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-APP-ORG-2S-c (SC, D3-2): a auditoria `user.access_ended_group_exit` gravada em Y, na mesma transação da queda e sob o GUC de Y, sem dado de outro pátio; o `tx` é sempre o de uma transação que já pôs o GUC do pátio Y do par na 1ª instrução: `withTenantRlsBudget` da sessão viva, `runWithTenantContext` da renovação, `setTenantRlsContext(tx, requestedTenantId)` da troca de organização, `withTenantRls` do candidato do Entrar e do `isGrantOutsideGroup` do store. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X1).",
  ],
  [
    k("L2", "src/modules/charging/charge-locked-reader.ts", "new PrismaChargeRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-PATIO-LEILAO-DIARIAS (F5): o reader travado de cobrança (`createLockedChargeReader`) nasce com o `tx` já aberto no chamador (callbacks `withTenantRls`/`withTenantRlsBudget`, com GUC na 1ª instrução) para calcular gates de leilão/liquidação sob o mesmo contexto tenant; o arquivo só encapsula o repositório e não abre transação própria.",
  ],
  [
    k("L1", "src/modules/platform/platform-organizations-prisma.repository.ts", "PrismaPlatformOrganizationsRepository.assertGroupCapacity", "tx.economicGroupMember", "economicGroupMember.count", "economic_group_members", "PARAMETRO(tx)", "×1"),
    "B-PLAT-ORG-REAL PR-a: `assertGroupCapacity` percorre organizações globais e, imediatamente antes de cada COUNT em `economic_group_members` (FORCE), executa `setTenantRlsContext(tx, tenant.id)`; o predicado repete `tenant_id: tenant.id` e `group_id`, dentro da transação já serializada pelo `FOR UPDATE` do grupo.",
  ],
  [
    k("L1", "src/modules/platform/platform-organizations-prisma.repository.ts", "PrismaPlatformOrganizationsRepository.assertOrganizationNameAvailable", "tx.economicGroupMember", "economicGroupMember.findFirst", "economic_group_members", "PARAMETRO(tx)", "×1"),
    "B-PLAT-ORG-REAL PR-a: para cada organização homônima, a leitura do vínculo FORCE vem imediatamente depois de `setTenantRlsContext(tx, tenant.id)` e filtra explicitamente `tenant_id: tenant.id` mais `group_id`; C10 prova o contrato sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/platform/platform-organizations-prisma.repository.ts", "PrismaPlatformOrganizationsRepository.create", "tx.economicGroupMember", "economicGroupMember.create", "economic_group_members", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"),
    "B-PLAT-ORG-REAL PR-a: a inserção do vínculo FORCE ocorre na mesma transação da organização e depois de `setTenantRlsContext(tx, tenant.id)`; os dados levam o mesmo `tenant_id`, e a suíte de isolamento executa a criação pelo papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/platform/platform-organizations-prisma.repository.ts", "PrismaPlatformOrganizationsRepository.lockExistingGroup", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"),
    "B-PLAT-ORG-REAL PR-a: `SELECT ... FROM economic_groups ... FOR UPDATE` toca somente `economic_groups`, tabela global sem RLS; a trava serializa criação e renomeação no mesmo grupo antes de qualquer acesso tenant-scoped.",
  ],
  [
    k("L2", "src/modules/platform/platform-organizations-prisma.repository.ts", "new AuditLogRepository(tx)", "$TRANSACTION-SEM-SETTER-PROVADO", "×2"),
    "B-PLAT-ORG-REAL PR-a: as duas trilhas em `audit_logs` (FORCE) recebem o tx da criação após `setTenantRlsContext(tx, tenant.id)`; a trilha de mudança de situação recebe o tx cujo primeiro comando é `setTenantRlsContext(tx, id)`. C15/S10 e a suíte de isolamento conferem as escritas sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L2", "src/modules/mobile/mobile-evidence-prisma.repository.ts", "new PrismaMobileEvidenceRepository(tx)", "PARAMETRO(tx de callback de run)", "×5"),
    "B-EVIDENCIA-INDICE (F2b): os 5 métodos do envoltório `RlsPrismaMobileEvidenceRepository` (findByClientEvidenceId, createAccepted, markFileStored, listByWorkOrder, findByIdForWorkOrder) entregam o repositório ao `tx` do privado `run`, que é `withTenantRls(await this.resolveClient(), tenantId, work)` — o GUC da organização é a 1ª instrução da transação, e todo `where` repete `tenant_id`. O mesmo desenho do anexo de OS. `mobile_evidences` tem FORCE RLS pela migração 20261127000000_add_mobile_evidences; o caso D8 de tests/evidencia-indice-db.test.ts prova a política e o filtro separadamente, sobre uma conexão de superuser que contorna a política.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.ts", "-.putMap", "tx.legacyRecordMap", "legacyRecordMap.upsert", "legacy_record_maps", "PARAMETRO(tx)", "×1"),
    "B-LEG-M11-03: o upsert do mapa legado usa o tx tenant-scoped da reconciliação e repete tenant_id na chave e nos dados.",
  ],
  [
    k("L2", "src/modules/core-saas/middleware/persistent-rbac-context.middleware.ts", "new UserPermissionGrantRepository(tx)", "PARAMETRO(tx de callback de withTenantRls)", "×1"),
    "B-LEG-M11-03: grants persistentes são lidos no tx do withTenantRls do ator e toda consulta repete tenant_id e user_id.",
  ],
  // B-LEG-M14-03: a trava NOMINADA da exportação do arquivo, colada da saída do gerador no head do bloco, com o motivo.
  [
    k("L1", "src/database/financial-period-lock.ts", "-.acquireNamedLockExclusive", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×1"),
    "B-LEG-M14-03: acquireNamedLockExclusive (legacy_archive_export:<approvalId>, uso único da exportação) fica no LAR ÚNICO de pg_advisory — o mesmo arquivo das chaves irmãs acquirePeriodLockExclusive/Shared já congeladas, e o guard de varredura só libera pg_advisory aqui; o tx é o do callback de withTenantRls em PrismaLegacyArchiveReadRepository.recordExport, cujo setter do GUC é a 1ª instrução da transação (src/database/rls.ts); SQL cru sem tabela literal é OPACO por desenho do gerador — não toca tabela FORCE.",
  ],
  // B-LEG-M11-05: as 3 chaves do repositório dos fluxos de conta, coladas da saída do gerador no head do bloco.
  [
    k("L1", "src/modules/auth/repositories/account-security.repository.ts", "-.setPasswordAndRevoke", "tx.authSession", "authSession.updateMany", "auth_sessions", "PARAMETRO(tx)", "×1"),
    "B-LEG-M11-05: setPasswordAndRevoke é helper privado chamado SÓ de consumeInvitationAndSetPassword e de consumePasswordRecoveryAndSetPassword, os dois dentro do callback de withTenantRls; o tx recebido tem o GUC da organização como 1ª instrução da transação (src/database/rls.ts) e o updateMany que revoga as sessões repete tenant_id e user_id.",
  ],
  [
    k("L2", "src/modules/auth/repositories/account-security.repository.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M11-05: a trilha do convite emitido nasce dentro do callback de withTenantRls de replaceInvitation; o tx já tem o GUC da organização e o create repete tenant_id, actor_user_id e entity_id do convite criado na mesma transação.",
  ],
  [
    k("L1", "src/modules/legacy-archive/retention.service.ts", "PrismaLegacyRetentionOrderRepository.createPlanned", "this.tx.legacyRetentionOrder", "legacyRetentionOrder.create", "legacy_retention_orders", "INJETADO", "×1"),
    "B-LEG-M14-12: a ordem de retenção é criada pelo repositório que recebe exclusivamente um Prisma.TransactionClient; o chamador deve injetar o tx tenant-scoped, e a escrita repete tenant_id nos dados. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-archive/retention.service.ts", "PrismaLegacyRetentionOrderRepository.markExecuted", "this.tx.legacyRetentionOrder", "legacyRetentionOrder.updateMany", "legacy_retention_orders", "INJETADO", "×1"),
    "B-LEG-M14-12: a conclusão usa o mesmo Prisma.TransactionClient injetado e restringe o update pela composição id + tenant_id + state=planned; o bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  // B-LEG-M02-07B: as 4 chaves do vínculo documento de custódia → exigência, medidas no head do bloco.
  [
    k("L1", "src/modules/attachments/attachment-prisma.repository.ts", "-.lockCustodyProcess", "client", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(client)", "×1"),
    "B-LEG-M02-07B: a trava do processo recebe exclusivamente o executor do PrismaAttachmentRepository, que em produção é criado pelo RlsPrismaAttachmentRepository dentro de withTenantRls; o SELECT FOR UPDATE repete tenant_id e id. A suíte b-leg-m02-07b-document-requirements-db prova a serialização e o isolamento sob o envoltório RLS.",
  ],
  [
    k("L1", "src/modules/release/release-document-requirements.prisma.ts", "-.findActiveReleaseId", "client.impoundRelease", "impoundRelease.findFirst", "impound_releases", "PARAMETRO(client)", "×1"),
    "B-LEG-M02-07B: o projetor recebe o tx já tenant-scoped do RlsPrismaAttachmentRepository ou do RlsPrismaReleaseRepository; a busca da liberação ativa repete tenant_id e process_id, e nunca devolve dado ao cliente.",
  ],
  [
    k("L1", "src/modules/release/release-document-requirements.prisma.ts", "-.syncCustodyDocumentReleaseRequirements", "client.attachment", "attachment.findFirst", "attachments", "PARAMETRO(client)", "×1"),
    "B-LEG-M02-07B: a leitura do documento ativo usa o mesmo tx tenant-scoped e filtra tenant_id, entity_type, entity_id, status e deleted_at; a suíte PostgreSQL do bloco prova que documento de outra organização não altera o checklist.",
  ],
  [
    k("L1", "src/modules/release/release-document-requirements.prisma.ts", "-.syncCustodyDocumentReleaseRequirements", "client.releaseRequirementCheck", "releaseRequirementCheck.updateMany", "release_requirement_checks", "PARAMETRO(client)", "×2"),
    "B-LEG-M02-07B: as duas projeções (satisfação e evidência) rodam no mesmo tx tenant-scoped e restringem update por tenant_id, release_id e code; a projeção de evidência ainda exige satisfied=false. Os testes do bloco cobrem isolamento, última exclusão e concorrência.",
  ],
  [
    k("L1", "src/modules/parties/external-lookup/external-lookup-prisma.repository.ts", "-.settledReservation", "tx", "RAW-SQL($queryRaw)", "external_lookup_reservations", "PARAMETRO(tx)", "×1"),
    "B-LEG-M08-10C: settledReservation só é chamada dentro do callback de withTenantRls de recordResult e recordUnappliedResult (o tx recebido já tem app.current_tenant_id); lê o status de UMA reserva filtrando tenant_id e id, depois de o UPDATE da transição única não achar a reserva RESERVED, para responder 409 reservation_already_settled. Não escreve nada.",
  ],
  // B-LEG-M02-03a (Emenda 03a-escopo-2, chave e motivo conferidos contra a saída do gerador na CI do head):
  // a alça que grava o vínculo AUTO da vistoria de pátio.
  [
    k("L2", "src/modules/impound/impound.checklist-link-prisma.repository.ts", "new PrismaImpoundChecklistLinkRepository(handleasPrisma.TransactionClient)", "OUTRO(transaction.checklistTransaction)", "×1"),
    "B-LEG-M02-03a: `handle` vem de `transaction.checklistTransaction` (l.335), passado como `this.client` pelo callback `afterRunInserted` dentro da transação da run aberta por `withTenantRls`, que define `app.current_tenant_id` antes do callback (src/database/rls.ts l.29-36). O vínculo reutiliza essa mesma transação — é o que faz run + vínculo AUTO uma unidade (A-03). A analogia com B-O6R-07c-b1 limita-se ao GUC da organização estabelecido antes do acesso; o b1 descreve `$transaction` interno, portanto não se afirma identidade de estrutura transacional.",
  ],
  // B-GRV-LEGADO-CONTEUDO: as 5 chaves do helper único da pendência M02 (legacy-import-issues.service.ts), coladas da saída do
  // gerador no head do bloco; a chave do upsert de m02.import.ts (B-LEG-M02-15a) saiu daqui e tem `remove` no evento
  // tests/fixtures/census-contracts/t13/changes/b-leg-m02-15z-grv-legado-conteudo-t13.json.
  [
    k("L1", "src/modules/legacy-import/legacy-import-issues.service.ts", "-.upsertLegacyImportIssuePreservingReasons", "tx.legacyImportIssue", "legacyImportIssue.findFirst", "legacy_import_issues", "PARAMETRO(tx)", "×1"),
    "B-GRV-LEGADO-CONTEUDO (E1-04): upsertLegacyImportIssuePreservingReasons recebe o Prisma.TransactionClient aberto por withTenantRls(client, tenantId, ...) em applySlice de m02.import.ts e de m02-media.import.ts (único chamador de cada importador), sempre com o tenant da carga. O findFirst filtra tenant_id + lote + tabela + origem + código (a chave única tenant-first); legacy_import_issues tem FORCE ROW LEVEL SECURITY. Substitui o upsert com update vazio, que perdia a razão nova.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-import-issues.service.ts", "-.upsertLegacyImportIssuePreservingReasons", "tx.legacyImportIssue", "legacyImportIssue.create", "legacy_import_issues", "PARAMETRO(tx)", "×1"),
    "B-GRV-LEGADO-CONTEUDO (E1-04): upsertLegacyImportIssuePreservingReasons recebe o Prisma.TransactionClient aberto por withTenantRls(client, tenantId, ...) em applySlice de m02.import.ts e de m02-media.import.ts (único chamador de cada importador), sempre com o tenant da carga. O create grava tenant_id = tenantId e o lote da carga; é o ramo 'ausente' do antigo upsert, com os mesmos dados.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-import-issues.service.ts", "-.upsertLegacyImportIssuePreservingReasons", "tx.legacyImportIssue", "legacyImportIssue.updateMany", "legacy_import_issues", "PARAMETRO(tx)", "×1"),
    "B-GRV-LEGADO-CONTEUDO (E1-02): upsertLegacyImportIssuePreservingReasons recebe o Prisma.TransactionClient aberto por withTenantRls(client, tenantId, ...) em applySlice de m02.import.ts e de m02-media.import.ts (único chamador de cada importador), sempre com o tenant da carga. O updateMany filtra tenant_id + id + state = 'open' e só troca reason/updated_by pela união estável das razões; pendência já decidida não é alterada (D-DONO-1812-RESPOSTAS-1045 item 2).",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-import-issues.service.ts", "-.upsertLegacyImportIssuePreservingReasons", "tx.auditLog", "auditLog.findMany", "audit_logs", "PARAMETRO(tx)", "×1"),
    "B-GRV-LEGADO-CONTEUDO (D-DONO-1812-RESPOSTAS-1045 item 2): upsertLegacyImportIssuePreservingReasons recebe o Prisma.TransactionClient aberto por withTenantRls(client, tenantId, ...) em applySlice de m02.import.ts e de m02-media.import.ts (único chamador de cada importador), sempre com o tenant da carga. Lê o histórico da própria pendência (tenant_id + entity legacy_import_issue + entity_id + ação reason_after_decision) para não repetir a mesma razão num replay; audit_logs tem FORCE ROW LEVEL SECURITY.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-import-issues.service.ts", "-.upsertLegacyImportIssuePreservingReasons", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×1"),
    "B-GRV-LEGADO-CONTEUDO (D-DONO-1812-RESPOSTAS-1045 item 2): upsertLegacyImportIssuePreservingReasons recebe o Prisma.TransactionClient aberto por withTenantRls(client, tenantId, ...) em applySlice de m02.import.ts e de m02-media.import.ts (único chamador de cada importador), sempre com o tenant da carga. Grava no histórico da pendência já decidida a razão nova (códigos curados coluna:classe, nunca texto da linha), com tenant_id = tenantId; a pendência decidida não muda.",
  ],
  // B-LEG-M08-05 (E4.23): as 4 chaves do helper da cadeia de notificação (impound.notification-chain-tx.ts), coladas da saída do gerador no head do bloco.
  [
    k("L1", "src/modules/impound/impound.notification-chain-tx.ts", "-.appendNotificationEventTx", "client.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(client)", "×1"),
    "B-LEG-M08-05 (E4.3): helper da cadeia de notificação extraído de PrismaNotificationRepository sem mudar o comportamento; recebe o cliente da transação de quem chama (RlsPrismaNotificationDispatchRepository / RlsPrismaNotificationRepository), sempre dentro de withTenantRls com o tenant do ator. O create grava tenant_id = tenantId; audit_logs tem FORCE ROW LEVEL SECURITY. PARAMETRO(client) é a classificação do gerador para o cliente recebido por parâmetro, não acesso sem contexto.",
  ],
  [
    k("L1", "src/modules/impound/impound.notification-chain-tx.ts", "-.appendNotificationEventTx", "client.custodyEvent", "custodyEvent.create", "custody_events", "PARAMETRO(client)", "×1"),
    "B-LEG-M08-05 (E4.3): mesmo helper, mesmo cliente de transação sob withTenantRls do tenant do ator. O create grava tenant_id = tenantId e process_id; custody_events tem FORCE ROW LEVEL SECURITY. Réplica fiel do appendChargeEventTx já congelado; PARAMETRO(client) é a forma do cliente por parâmetro, sem acesso novo sem contexto.",
  ],
  [
    k("L1", "src/modules/impound/impound.notification-chain-tx.ts", "-.appendNotificationEventTx", "client.impoundProcess", "impoundProcess.update", "impound_processes", "PARAMETRO(client)", "×1"),
    "B-LEG-M08-05 (E4.3): mesmo helper, mesmo cliente de transação sob withTenantRls do tenant do ator. O update usa where { id: processId } SEM tenant_id no where; o isolamento vem do FORCE ROW LEVEL SECURITY de impound_processes, que restringe a linha ao tenant do GUC, e de processId já resolvido por lockProcessTx (WHERE tenant_id = ... AND id = ...). Predicado idêntico ao de origin/main (impound.notifications-prisma.repository.ts, appendNotificationEventTx): a extração não mudou o comportamento. PARAMETRO(client) é a forma do cliente por parâmetro.",
  ],
  [
    k("L1", "src/modules/impound/impound.notification-chain-tx.ts", "-.lockProcessTx", "client", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(client)", "×1"),
    "B-LEG-M08-05 (E4.3): trava SELECT ... FOR UPDATE do processo, extraída sem mudar o comportamento; recebe o cliente da transação sob withTenantRls do tenant do ator. O SQL cru filtra explicitamente WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid; impound_processes tem FORCE ROW LEVEL SECURITY. PARAMETRO(client) é a forma do cliente por parâmetro; RAW-SQL($queryRaw) com tabela literal impound_processes.",
  ],
  [
    k("L1", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "-.resolveCanonicalUserAccessScopes", "tx.user", "user.findFirst", "users", "PARAMETRO(tx)", "×1"),
    "B-LEG-M09-03a: resolveCanonicalUserAccessScopes consulta usuário para compor escopo canônico — mesma família L1 de user-access-scope já congelada.",
  ],
  [
    k("L1", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "-.resolveCanonicalUserAccessScopes", "tx.yard", "yard.findMany", "yards", "PARAMETRO(tx)", "×1"),
    "B-LEG-M09-03a: resolveCanonicalUserAccessScopes consulta pátios derivados de filiais no escopo — mesma família L1 de user-access-scope.",
  ],
  [
    k("L1", "src/modules/suppliers/supplier-access-scope.repository.ts", "-.lockSupplierForAccessScopeWrite", "tx", "RAW-SQL($queryRaw)", "suppliers", "PARAMETRO(tx)", "×1"),
    "B-LEG-M09-03a: lockSupplierForAccessScopeWrite usa SELECT FOR UPDATE via queryRaw para travar supplier durante escrita de escopo.",
  ],
  [
    k("L1", "src/modules/suppliers/supplier-access-scope.repository.ts", "-.resolveSupplierActorAccessInTx", "tx.towDriver", "towDriver.findFirst", "tow_drivers", "PARAMETRO(tx)", "×1"),
    "B-LEG-M09-03a: resolveSupplierActorAccessInTx consulta tow_drivers para resolver vínculo de motorista no escopo de acesso a prestadores.",
  ],
  [
    k("L2", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "new UserAccessScopeRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M09-03a: nova instanciação L2 de UserAccessScopeRepository no supplier-access-scope.repository.ts — mesma família de PARAMETRO(tx) já congelada.",
  ],
  [
    k("L2", "src/modules/suppliers/supplier-access-scope.repository.ts", "new UserAccessScopeRepository(tx)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/financial-uow/financial-uow-prisma.ts:new PrismaSupplierRepository(tx) PARAMETRO(tx))", "×1"),
    "B-LEG-M09-03a × main (merge): `PrismaSupplierAccessUnit` instancia `UserAccessScopeRepository(tx)` com o `tx` recebido. Merge da main b5bf424db com o B-LEG-M09-03a (PR #759): a main (#787, B-LEG-M03-04a) extraiu 1:1 o construtor do contexto da unidade financeira para `createFinancialUowContextForTx(tx, tenantId)`, cuja chave `new PrismaSupplierRepository(tx)` PARAMETRO(tx) já está congelada com motivo; o bloco fez o `PrismaSupplierRepository` aceitar o PrismaClient raiz e abrir o recorte de acesso do prestador (`withAccessUnit`) NA MESMA transação. O merge porta a edição do bloco para a fábrica (3º parâmetro opcional `rootClient`, passado por `PrismaFinancialUnitOfWork.run`), e o gerador passa a seguir, transitivamente a partir da chave suspeita da fábrica, a instanciação desta chave. Os únicos chamadores da fábrica passam o `tx` do callback de `withTenantRls` (setter do GUC da organização como primeira instrução); a composição não cria acesso novo sem contexto. Chave colada da saída do guarda no resultado do merge (novasSemMotivo); gerador e WRAPPERS intocados. Registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m09-03a-merge-uow-supplier-t13.json.",
  ],
  [
    k("L2", "src/modules/suppliers/supplier-prisma.repository.ts", "new PrismaSupplierAccessUnit(this.clientasPrisma.TransactionClient)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/financial-uow/financial-uow-prisma.ts:new PrismaSupplierRepository(tx) PARAMETRO(tx))", "×1"),
    "B-LEG-M09-03a × main (merge): `PrismaSupplierRepository.withAccessUnit` instancia `PrismaSupplierAccessUnit` com o próprio `client` (o `tx` da unidade). Merge da main b5bf424db com o B-LEG-M09-03a (PR #759): a main (#787, B-LEG-M03-04a) extraiu 1:1 o construtor do contexto da unidade financeira para `createFinancialUowContextForTx(tx, tenantId)`, cuja chave `new PrismaSupplierRepository(tx)` PARAMETRO(tx) já está congelada com motivo; o bloco fez o `PrismaSupplierRepository` aceitar o PrismaClient raiz e abrir o recorte de acesso do prestador (`withAccessUnit`) NA MESMA transação. O merge porta a edição do bloco para a fábrica (3º parâmetro opcional `rootClient`, passado por `PrismaFinancialUnitOfWork.run`), e o gerador passa a seguir, transitivamente a partir da chave suspeita da fábrica, a instanciação desta chave. Os únicos chamadores da fábrica passam o `tx` do callback de `withTenantRls` (setter do GUC da organização como primeira instrução); a composição não cria acesso novo sem contexto. Chave colada da saída do guarda no resultado do merge (novasSemMotivo); gerador e WRAPPERS intocados. Registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m09-03a-merge-uow-supplier-t13.json.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.checklistRun", "checklistRun.create", "checklist_runs", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); a criação do checklist run inclui tenant_id nos dados. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.checklistRunAnswer", "checklistRunAnswer.createMany", "checklist_run_answers", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); createMany inclui tenant_id em cada registro. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.historicalAttachment", "historicalAttachment.create", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); historicalAttachment.create inclui tenant_id nos dados (tabela nova da migração do bloco). O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); historicalAttachment.findFirst filtra por tenant_id no where (tabela nova da migração do bloco). O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.impoundProcess", "impoundProcess.findFirst", "impound_processes", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); impoundProcess.findFirst filtra por tenant_id no where. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.impoundProcessChecklistLink", "impoundProcessChecklistLink.create", "impound_process_checklist_links", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); a criação do link de checklist inclui tenant_id nos dados. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.legacyInspectionMap", "legacyInspectionMap.create", "legacy_inspection_maps", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); legacyInspectionMap.create inclui tenant_id nos dados. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.legacyInspectionMap", "legacyInspectionMap.findMany", "legacy_inspection_maps", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); legacyInspectionMap.findMany filtra por tenant_id no where. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.legacyInspectionMap", "legacyInspectionMap.update", "legacy_inspection_maps", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); legacyInspectionMap.update filtra por tenant_id no where. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.legacyRecordMap", "legacyRecordMap.findMany", "legacy_record_maps", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: applySlice recebe tx de withTenantRls(client, tenantId, ...); legacyRecordMap.findMany filtra por tenant_id no where. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.archiveRow", "tx.historicalRecord", "historicalRecord.upsert", "historical_records", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15a: archiveRow recebe tx de withTenantRls(client, tenantId, ...) via applySlice; historicalRecord.upsert inclui tenant_id no where (índice único composto) e nos dados. O bloco não publica rota nem instancia o repositório com o cliente global.",
  ],
  // B-PROV-MODELOS-PATIO (Emenda EM-711): as 8 chaves de yard-checklist.provisioning.ts, geradas da saída de
  // `node scripts/san3-05-acessos-de-plataforma.mjs .` no head do bloco; o mesmo conjunto do change-file b-prov-modelos-patio-t13.json.
  [
    k("L1", "src/modules/checklists/yard-checklist.legacy-baseline.ts", "-.assertTenantContext", "tx", "RAW-SQL($queryRawUnsafe) OPACO", "?", "PARAMETRO(tx)", "×1"),
    "B-PROV-MODELOS-PATIO (movida 1:1 para yard-checklist.legacy-baseline.ts no B-GRV-VEICULO-CUSTODIA-VIRADA, para o importador do legado não alcançar fila/job): assertTenantContext lê o GUC para conferir que o contexto de tenant bate com o tenantId informado; tx recebido de transação com setTenantRlsContext como 1ª instrução.",
  ],
  [
    k("L1", "src/modules/checklists/yard-checklist.legacy-baseline.ts", "-.lockTenantRow", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"),
    "B-PROV-MODELOS-PATIO (movida 1:1 para yard-checklist.legacy-baseline.ts no B-GRV-VEICULO-CUSTODIA-VIRADA, para o importador do legado não alcançar fila/job): lockTenantRow trava a linha da organização com FOR UPDATE antes de provisionar; tenants é tabela GLOBAL sem RLS; tx recebido de transação com contexto RLS.",
  ],
  [
    k("L1", "src/modules/checklists/yard-checklist.provisioning.ts", "-.organizationRuleExists", "tx", "RAW-SQL($queryRawUnsafe)", "checklist_applicability_rules", "PARAMETRO(tx)", "×1"),
    "B-PROV-MODELOS-PATIO: organizationRuleExists verifica se já existe regra da organização para o tipo+role antes de criar; tx recebido de transação com contexto RLS.",
  ],
  [
    k("L1", "src/modules/checklists/yard-checklist.provisioning.ts", "-.provisionYardChecklistTemplates", "tx.checklistApplicabilityRule", "checklistApplicabilityRule.create", "checklist_applicability_rules", "PARAMETRO(tx)", "×1"),
    "B-PROV-MODELOS-PATIO: Cria regra de aplicabilidade do modelo sob o tx da transação com contexto RLS definido.",
  ],
  [
    k("L1", "src/modules/checklists/yard-checklist.provisioning.ts", "-.provisionYardChecklistTemplates", "tx.checklistTemplate", "checklistTemplate.create", "checklist_templates", "PARAMETRO(tx)", "×1"),
    "B-PROV-MODELOS-PATIO: Cria modelo de checklist sob o tx da transação com contexto RLS definido.",
  ],
  [
    k("L1", "src/modules/checklists/yard-checklist.provisioning.ts", "-.provisionYardChecklistTemplates", "tx.checklistTemplateComponent", "checklistTemplateComponent.createMany", "checklist_template_components", "PARAMETRO(tx)", "×1"),
    "B-PROV-MODELOS-PATIO: Cria componentes do modelo sob o tx da transação com contexto RLS definido.",
  ],
  [
    k("L1", "src/modules/checklists/yard-checklist.provisioning.ts", "-.templateExists", "tx", "RAW-SQL($queryRawUnsafe)", "checklist_templates", "PARAMETRO(tx)", "×1"),
    "B-PROV-MODELOS-PATIO: templateExists verifica se já existe modelo do tipo antes de criar; tx recebido de transação com contexto RLS.",
  ],
  [
    k("L2", "src/modules/checklists/yard-checklist.provisioning.ts", "new AuditLogRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-PROV-MODELOS-PATIO: recordProvisioningTrail cria AuditLogRepository com o tx da transação; a trilha de auditoria fica sob o mesmo contexto RLS.",
  ],
  [
    k("L1", "src/modules/subscription-billing/plans/subscriptions-prisma.repository.ts", "PrismaSubscriptionsRepository.work", "t.tenantSubscription", "tenantSubscription.create", "tenant_subscriptions", "PARAMETRO(t)", "×1"),
    "B-PROV-MODELOS-PATIO J01: work closure do createSubscription; o t recebido vem de setTenantRlsContext(tx, tenantId) quando ha tx externo, ou de withTenantRls(this.client, tenantId, work). O GUC ja foi setado antes de work(t).",
  ],
  [
    k("L1", "src/modules/subscription-billing/plans/subscriptions-prisma.repository.ts", "PrismaSubscriptionsRepository.work", "t.tenantSubscription", "tenantSubscription.updateMany", "tenant_subscriptions", "PARAMETRO(t)", "×1"),
    "B-PROV-MODELOS-PATIO J01: work closure do closeSubscription; mesmo padrao de contexto que createSubscription.",
  ],
  [
    k("L1", "src/modules/subscription-billing/plans/subscriptions-prisma.repository.ts", "PrismaSubscriptionsRepository.work", "t.tenantSubscriptionAddon", "tenantSubscriptionAddon.create", "tenant_subscription_addons", "PARAMETRO(t)", "×1"),
    "B-PROV-MODELOS-PATIO J01: work closure do createAddon; mesmo padrao de contexto.",
  ],
  [
    k("L1", "src/modules/subscription-billing/plans/subscriptions-prisma.repository.ts", "PrismaSubscriptionsRepository.work", "t.tenantSubscriptionAddon", "tenantSubscriptionAddon.updateMany", "tenant_subscription_addons", "PARAMETRO(t)", "×1"),
    "B-PROV-MODELOS-PATIO J01: work closure do closeAddon; mesmo padrao de contexto.",
  ],
  // B-GRAVE-M11-2FA-RESET — as 7 chaves do reset do 2º fator por administrador (emenda de topo
  // em-2fa-a5dt-871, saída 2): 6 L1 de `resetSecondFactorByAdmin`/`revokePairSecondFactor` e 1 L2 do
  // arquivo NOVO identity-session-revocation.ts. Coladas da saída do gerador; gerador e WRAPPERS intocados.
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.resetSecondFactorByAdmin", "tx.user", "user.findFirst", "users", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-GRAVE-M11-2FA-RESET: o alvo e lido por id + tenant_id no tx do callback de `withTenantRlsBudget`, cujo setter do GUC da organizacao do ator e a 1a instrucao da transacao; sem a linha, 404 `user_not_found` (alvo de outra organizacao cai no MESMO 404, sem vazar existencia), e `status` diferente de `active` da 409 `user_inactive`. Espelha 1:1 a leitura de `resetPasswordByAdmin`. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-03, T-05). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.resetSecondFactorByAdmin", "tx.userRoleAssignment", "userRoleAssignment.findMany", "user_role_assignments", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-GRAVE-M11-2FA-RESET (E-850, D-DONO-0712-2FA-HIERARQUIA-A): os papeis do alvo sao lidos na MESMA transacao tenant-scoped (`where` tenant_id + user_id) para as duas guardas de autoridade - papel de plataforma do alvo (403 `target_not_manageable`) e a regua de hierarquia ator x alvo, que recusa alvo com papel MAIOR OU IGUAL ao do ator (Q1 = A, fail-closed). A leitura e REUTILIZADA pela regua, nao duplicada. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-05, T-12, T-13, T-14, T-15). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.resetSecondFactorByAdmin", "tx.userRoleAssignment", "userRoleAssignment.findMany.select.role", "roles", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-GRAVE-M11-2FA-RESET: a `key` do papel vem da tabela `roles` pelo select aninhado da MESMA consulta de user_role_assignments, no mesmo tx e sob o GUC da organizacao ativa; e a mesma leitura que ja existe em `resetPasswordByAdmin` (reutilizada, nao duplicada). Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-12, T-13, T-14, T-15). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.revokePairSecondFactor", "tx.mfaEnrollment", "mfaEnrollment.updateMany", "mfa_enrollments", "PARAMETRO(tx)", "×1"),
    "B-GRAVE-M11-2FA-RESET: o helper revoga o enrollment `pending`/`active` do par (`status` = revoked, `revoked_at`, `failed_attempts` 0, `locked_until` null) DEPOIS de `setTenantRlsContext(tx, pair.tenantId)` e das travas nomeadas account_security:<tenant>:<user>:mfa e :mfa-login, na ordem fixa; o `where` repete tenant_id + user_id do par. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-03, T-04, T-06, T-07). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.revokePairSecondFactor", "tx.mfaRecoveryCode", "mfaRecoveryCode.updateMany", "mfa_recovery_codes", "PARAMETRO(tx)", "×1"),
    "B-GRAVE-M11-2FA-RESET: invalida os codigos de recuperacao NAO usados do par (`where` used_at: null -> used_at = now), no mesmo tx e sob o GUC do par; os ja usados permanecem como historico e o re-enroll os apaga. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-03, T-04, T-06). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.revokePairSecondFactor", "tx.mfaLoginChallenge", "mfaLoginChallenge.updateMany", "mfa_login_challenges", "PARAMETRO(tx)", "×1"),
    "B-GRAVE-M11-2FA-RESET: fecha a janela de desafio de login emitido ANTES do reset (`where` consumed_at: null e revoked_at: null -> revoked_at = now), sem marca-lo como consumido; mesmo tx e GUC do par. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-03, T-06, T-07). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  [
    k("L2", "src/modules/auth/services/identity-session-revocation.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-GRAVE-M11-2FA-RESET (emenda de topo em-2fa-a5dt-871, saida 2): `revokeIdentitySessionsForPairs` revoga as sessoes ativas de CADA par da familia de identidade do alvo, construindo o repositorio de sessoes sobre o tx recebido POR PARAMETRO e chamando `setTenantRlsContext(tx, pair.tenantId)` ANTES de cada updateMany - sem o GUC na organizacao do par, auth_sessions (RLS de tenant) atualiza ZERO linhas SEM ERRO. O `where` repete tenant_id + user_id do par. Mesmos pares, mesma ordem e mesma semantica do `resetPasswordByAdmin` aprovado; o arquivo proprio existe para manter a contagem L2 congelada de identity-link.service.ts em ×1 (invariante medida: 4 ocorrencias de `new AuthSessionRepository(` naquele arquivo, como no origin/main). Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-03, T-06) sob papel NOSUPERUSER NOBYPASSRLS. Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  // B-GRAVE-M11-2FA-RESET VOLTA A-01 (em-2fa-volta-cl-0912) — as 2 chaves L1 do método novo
  // `assertFamilyPairsManageable`, que estende a régua de hierarquia a CADA pátio da família.
  // Coladas da saída do gerador; gerador e WRAPPERS intocados.
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.assertFamilyPairsManageable", "tx.userRoleAssignment", "userRoleAssignment.findMany", "user_role_assignments", "PARAMETRO(tx)", "×1"),
    "B-GRAVE-M11-2FA-RESET VOLTA A-01 (em-2fa-volta-cl-0912; D-DONO-0712-2FA-HIERARQUIA-A, Q1 = A): o metodo novo `assertFamilyPairsManageable` le os papeis de CADA par da familia de identidade NO patio do par (`where` tenant_id + user_id), DEPOIS de `setTenantRlsContext(tx, pair.tenantId)` e ANTES de qualquer escrita da volta, na mesma transacao de `withTenantRlsBudget`; sem o setter do GUC a RLS devolve zero linhas e o par conta como sem papel. Par com papel de plataforma, ou com papel MAIOR OU IGUAL ao do ator, recusa o reset INTEIRO com 403 `target_not_manageable`, e a transacao desfaz o que as voltas anteriores ja tinham gravado. O canario `assertRowsBelongToTenant` vira 503 `reset_unavailable` pelo `catch`. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-16, T-17, T-18, T-19, T-21, T-22; controle T-20). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.assertFamilyPairsManageable", "tx.userRoleAssignment", "userRoleAssignment.findMany.select.role", "roles", "PARAMETRO(tx)", "×1"),
    "B-GRAVE-M11-2FA-RESET VOLTA A-01: a `key` do papel do par vem da tabela `roles` pelo select aninhado da MESMA consulta de user_role_assignments, no mesmo tx e sob o GUC do patio do par; alimenta `isPlatformRole` e `minTenantRoleRank` (a regua do §3.6), sem criar regua paralela. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-18, T-19, T-20, T-21, T-22). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  // B-GRAVE-M11-2FA-RESET VOLTA A-952-01 (em-2fa-952-fb-954 + replano verif-volta952-2fa-bk +
  // D-DONO-0912-HIERARQUIA-3-SIM) — as 3 chaves L1 do método novo `readPairHeldPermissionKeys`, que lê o
  // PODER do par (role_permissions dos papéis atribuídos + concessões individuais allow não revogadas) sob
  // o GUC que o chamador já pôs, para `resetTargetRank`. Método NOVO de propósito: nenhuma chave existente
  // muda de contagem. Coladas da saída do gerador; gerador e WRAPPERS intocados.
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.readPairHeldPermissionKeys", "tx.userRoleAssignment", "userRoleAssignment.findMany", "user_role_assignments", "PARAMETRO(tx)", "×1"),
    "B-GRAVE-M11-2FA-RESET VOLTA A-952-01 (em-2fa-952-fb-954 + replano verif-volta952-2fa-bk + D-DONO-0912-HIERARQUIA-3-SIM): o metodo novo readPairHeldPermissionKeys le as atribuicoes de papel do par (where tenant_id + user_id) na transacao de withTenantRlsBudget, sob o GUC que o chamador JA pos, para medir o PODER que o par carrega NAQUELE patio - a regua deixa de olhar so o NOME do papel (achado A-952-01: o Gestor de unidade carrega users.manage/roles.manage pelo perfil e era lido como ultimo degrau). Metodo NOVO de proposito: nenhuma chave existente muda de contagem. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-23, T-24, T-27, T-28) sob papel NOSUPERUSER NOBYPASSRLS. Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.readPairHeldPermissionKeys", "tx.userRoleAssignment", "userRoleAssignment.findMany.select.role", "roles", "PARAMETRO(tx)", "×1"),
    "B-GRAVE-M11-2FA-RESET VOLTA A-952-01: as permissoes dos papeis do par vem da tabela roles pelo select aninhado role -> role_permissions -> permission.key da MESMA consulta de user_role_assignments, no mesmo tx e sob o GUC do contexto; alimenta resetTargetRank (o poder pelo perfil NAQUELE patio), sem criar regua paralela nem ler o servico de autorizacao. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-23, T-28(a)(b)(d), T-34(c)(h)) sob papel NOSUPERUSER NOBYPASSRLS. Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  [
    k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.readPairHeldPermissionKeys", "tx.userPermissionGrant", "userPermissionGrant.findMany", "user_permission_grants", "PARAMETRO(tx)", "×1"),
    "B-GRAVE-M11-2FA-RESET VOLTA A-952-01 (em-2fa-952-fb-954): o metodo novo readPairHeldPermissionKeys le as CONCESSOES INDIVIDUAIS do par (where tenant_id + user_id, effect = allow, revoked_at nulo) sob o GUC que o chamador JA pos - no passo 4b o da organizacao do ator, na familia o do par posto pelo setTenantRlsContext do laco; a chave da permissao vem pelo select aninhado de permission. Concessao deny ou revogada NAO da poder (T-27(c)(d)); assertDeadline e o canario assertRowsBelongToTenant (divergencia vira 503 reset_unavailable pelo catch) depois da leitura. Alimenta resetTargetRank: par com permissao da lista fechada de gestao de acesso vale degrau 0 e nao e alcancavel. Provado em tests/b-grave-m11-2fa-reset-db.test.ts (T-23, T-25, T-27, T-34(d)) sob papel NOSUPERUSER NOBYPASSRLS. Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-grave-m11-2fa-reset-t13.json.",
  ],
  // B-LEG-M08-05C — acessos do cadastro oficial da carta. As quatro chaves usam o `tx` do callback
  // de `withTenantRls` com o tenant do ator e repetem `tenant_id` no dado ou no predicado.
  [
    k("L1", "src/modules/letter-cadastros/letter-cadastros-prisma.repository.ts", "PrismaLetterCadastrosRepository.appendAudit", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×1"),
    "B-LEG-M08-05C: appendAudit recebe o tx do callback de withTenantRls usado por cada escrita; a entrada de auditoria leva tenant_id do ator e é criada na mesma transação tenant-scoped.",
  ],
  [
    k("L1", "src/modules/letter-cadastros/letter-cadastros-prisma.repository.ts", "PrismaLetterCadastrosRepository.resolveIssuerContextTx", "tx.impoundProcess", "impoundProcess.findFirst", "impound_processes", "PARAMETRO(tx)", "×1"),
    "B-LEG-M08-05C: resolveIssuerContextTx recebe o tx do callback de withTenantRls de loadValidSignatories/loadAuthoritySeal e busca o processo com where tenant_id do ator + id.",
  ],
  [
    k("L1", "src/modules/letter-cadastros/letter-cadastros-prisma.repository.ts", "PrismaLetterCadastrosRepository.resolveIssuerContextTx", "tx.impoundProcess", "impoundProcess.findFirst.select.service_order", "work_orders", "PARAMETRO(tx)", "×1"),
    "B-LEG-M08-05C: o select aninhado da OS ocorre na mesma consulta tenant_id+id ao processo e no mesmo tx do withTenantRls do tenant do ator; não abre acesso raiz paralelo.",
  ],
  [
    k("L1", "src/modules/letter-cadastros/letter-cadastros-prisma.repository.ts", "PrismaLetterCadastrosRepository.resolveIssuerContextTx", "tx.yard", "yard.findFirst", "yards", "PARAMETRO(tx)", "×1"),
    "B-LEG-M08-05C: resolveIssuerContextTx lê o pátio no mesmo tx do withTenantRls e repete where tenant_id do ator + yard_id obtido do processo tenant-scoped.",
  ],
  [
    k("L1", "src/modules/parties/external-lookup/external-lookup-prisma.repository.ts", "-.lockPartyTx", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"),
    "B-FIX-M08-CONTATO-VIGENTE-UNICO: lockPartyTx é a trava da pessoa exigida pelo §3.2 — um SELECT p.id FROM parties p ... FOR UPDATE via $queryRaw, chamado como PRIMEIRA instrução de addMissingContacts (antes do findMany dos vigentes), para serializar por pessoa toda escrita de party_contacts na consulta externa. O tx vem do callback de withTenantRls (recordResult), com o GUC da organização já setado; o SQL é estático com bind tenant_id/id e não lê nem escreve outra tabela — a forma é a do precedente lockTenantRow (B-PROV-MODELOS-PATIO). Não muda ordem, resultado ordenado nem regra de negócio da escrita (P2 segue na fatia 2, PARADA).",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.applySlice", "tx.historicalAttachment", "historicalAttachment.findMany", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: applySlice recebe tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media; historicalAttachment.findMany filtra por tenant_id no where. O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.applySlice", "tx.legacyImportIssue", "legacyImportIssue.upsert", "legacy_import_issues", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: applySlice recebe tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media; legacyImportIssue.upsert inclui tenant_id no where (indice unico composto) e nos dados. O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.resolveCustody", "tx.historicalRecord", "historicalRecord.findFirst", "historical_records", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: resolveCustody recebe tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media; historicalRecord.findFirst filtra por tenant_id no where. O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.resolveCustody", "tx.impoundProcess", "impoundProcess.findFirst", "impound_processes", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: resolveCustody recebe tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media; impoundProcess.findFirst filtra por tenant_id no where. O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.storeOpenAttachment", "tx.attachment", "attachment.create", "attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: storeOpenAttachment recebe tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media; attachment.create inclui tenant_id nos dados (tabela FORCE RLS). O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.storeOpenAttachment", "tx.attachment", "attachment.findFirst", "attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: storeOpenAttachment recebe tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media; attachment.findFirst filtra por tenant_id no where. O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertManifestRow", "tx.historicalAttachment", "historicalAttachment.create", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: upsertManifestRow recebe tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media; historicalAttachment.create inclui tenant_id nos dados (tabela FORCE RLS). O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertManifestRow", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: upsertManifestRow recebe tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media; historicalAttachment.findFirst filtra por tenant_id no where. O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertManifestRow", "tx.historicalAttachment", "historicalAttachment.update", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: upsertManifestRow recebe tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media; historicalAttachment.update filtra por tenant_id no where (tenant_id_id). O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.persistPendingSignatureOnTx", "tx.historicalAttachment", "historicalAttachment.create", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: persistPendingSignatureOnTx recebe tx de withTenantRls(client, tenantId, ...) (PrismaLegacyMediaPersistence.storePendingSignature e o executor M02); historicalAttachment.create inclui tenant_id nos dados (tabela FORCE RLS). O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.persistPendingSignatureOnTx", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: persistPendingSignatureOnTx recebe tx de withTenantRls(client, tenantId, ...) (PrismaLegacyMediaPersistence.storePendingSignature e o executor M02); historicalAttachment.findFirst filtra por tenant_id no where. O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.persistPendingSignatureOnTx", "tx.historicalAttachment", "historicalAttachment.update", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b: persistPendingSignatureOnTx recebe tx de withTenantRls(client, tenantId, ...) (PrismaLegacyMediaPersistence.storePendingSignature e o executor M02); historicalAttachment.update filtra por tenant_id no where (tenant_id_id). O bloco nao publica rota nem instancia o repositorio com o cliente global.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.findLegacyM02MediaManifestRow", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×2"),
    "B-LEG-M02-15b Emenda 5 (VOLTA do #826, R5): findLegacyM02MediaManifestRow recebe o tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media/applySlice/recordLegacyM02MediaNonStoredState; as duas historicalAttachment.findFirst (assinatura por registro historico + tabela + coluna; demais por manifest_ref + coluna) filtram por tenant_id no where. Sem rota nova e sem cliente global. Provado em tests/b-leg-m02-15b-media-db.test.ts (T-10, T-11, T-12, T-14). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-leg-m02-15b-t13.json.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.recordLegacyM02MediaNonStoredState", "tx.historicalAttachment", "historicalAttachment.create", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b Emenda 5 (VOLTA do #826, R1/R2): recordLegacyM02MediaNonStoredState recebe o tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media/applySlice; sem linha na coluna, historicalAttachment.create inclui tenant_id nos dados (tabela FORCE RLS), com status nao-stored e sem storage. Sem rota nova e sem cliente global. Provado em tests/b-leg-m02-15b-media-db.test.ts (T-12, T-14). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-leg-m02-15b-t13.json.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.recordLegacyM02MediaNonStoredState", "tx.historicalAttachment", "historicalAttachment.updateMany", "historical_attachments", "PARAMETRO(tx)", "×1"),
    "B-LEG-M02-15b Emenda 5 (VOLTA do #826, R1/R2): recordLegacyM02MediaNonStoredState recebe o tx de withTenantRls(client, tenantId, ...) via applyLegacyM02Media/applySlice; historicalAttachment.updateMany filtra por tenant_id + id e pela condicao status diferente de stored no where (zero linha afetada = midia stored preservada). Sem rota nova e sem cliente global. Provado em tests/b-leg-m02-15b-media-db.test.ts (T-10, T-11, T-12, T-14). Chave registrada tambem em tests/fixtures/census-contracts/t13/changes/b-leg-m02-15b-t13.json.",
  ],

  // B-LEG-M02-04a — as 3 chaves L2 do fechamento de diárias dentro da transação da liberação.
  // Coladas da saída do gerador no head do bloco; gerador e WRAPPERS intocados.
  [
    k("L2", "src/modules/charging/charge.accrual.service.ts", "new PrismaChargeRepository(client)", "PARAMETRO(client)", "×2"),
    "B-LEG-M09-03c: closeDailiesInReleaseTransaction e reconcileRemovalTariffInReleaseTransaction recebem o mesmo client de consumeReleaseAtomic (PrismaReleaseRepository), aberto por RlsPrismaReleaseRepository com withTenantRls(input.tenantId, ...); o setter do GUC da organização é a primeira instrução. As diárias e a reconciliação da remoção rodam na MESMA transação da liberação, sem client raiz. Provado em tests/b-leg-m02-04-release-db.test.ts (T-07) e tests/leg-m09-03c-removal-exit-rezone-db.test.ts (T06–T08).",
  ],
  [
    k("L2", "src/modules/charging/charge.accrual.service.ts", "new PrismaPriceTableRepository(client)", "PARAMETRO(client)", "×2"),
    "B-LEG-M09-03c: os dois helpers da liberação usam o mesmo client/tx de withTenantRls(input.tenantId, ...); a resolução das tabelas publicadas permanece escopada à organização dentro da MESMA transação da liberação, sem client raiz. Provado em tests/b-leg-m02-04-release-db.test.ts (T-07) e tests/leg-m09-03c-removal-exit-rezone-db.test.ts (T06–T08).",
  ],
  [
    k("L2", "src/modules/charging/charge.accrual.service.ts", "new PrismaTariffRepository(client)", "PARAMETRO(client)", "×2"),
    "B-LEG-M09-03c: os dois helpers da liberação usam o mesmo client/tx de withTenantRls(input.tenantId, ...); resolveTariff obtém a tarifa ativa dentro da MESMA transação serializada pela trava do processo, sem client raiz. Provado em tests/b-leg-m02-04-release-db.test.ts (T-07) e tests/leg-m09-03c-removal-exit-rezone-db.test.ts (T06–T08).",
  ],

  // B-LEG-M06-01 01c0: os acessos novos do servidor dos números de Leilões, coladas da saída do
  // gerador no head da fatia; todos sob withTenantRls (o tx do wrapper RLS do repositório de leilão).
  [
    k("L1", "src/modules/auction/auction-prisma.repository.ts", "-.buildAuctionLotProcessSnapshots", "tx.impoundProcess", "impoundProcess.findMany", "impound_processes", "PARAMETRO(tx)", "×1"),
    "B-LEG-M06-01 01c0: buildAuctionLotProcessSnapshots só roda dentro do callback de withTenantRls de RlsPrismaAuctionEventRepository (listLots e restrictionAlertCountFor); tx.impoundProcess.findMany filtra tenant_id no where. PARAMETRO(tx) é a forma do gerador para o tx recebido pelo callback, que seta o GUC da organização antes."
  ],
  [
    k("L1", "src/modules/auction/auction-prisma.repository.ts", "-.buildAuctionLotProcessSnapshots", "tx.vehicleType", "vehicleType.findMany", "vehicle_types", "PARAMETRO(tx)", "×1"),
    "B-LEG-M06-01 01c0: buildAuctionLotProcessSnapshots só roda dentro do callback de withTenantRls de RlsPrismaAuctionEventRepository; tx.vehicleType.findMany filtra tenant_id no where. PARAMETRO(tx) é a forma do gerador para o tx do callback, que seta o GUC da organização antes."
  ],
  [
    k("L1", "src/modules/auction/auction-prisma.repository.ts", "-.restrictionAlertCountFor", "tx.auctionLot", "auctionLot.findMany", "auction_lots", "PARAMETRO(tx)", "×1"),
    "B-LEG-M06-01 01c0: restrictionAlertCountFor roda dentro do callback de withTenantRls do resumo (RlsPrismaAuctionEventRepository.summary); tx.auctionLot.findMany filtra tenant_id e event_id no where. PARAMETRO(tx) é a forma do gerador para o tx do callback, que seta o GUC da organização antes."
  ],
  [
    k("L2", "src/modules/auction/auction-prisma.repository.ts", "new PrismaImpoundRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-LEG-M06-01 01c0: buildAuctionLotProcessSnapshots instancia PrismaImpoundRepository com o MESMO tx do callback de withTenantRls e chama listActiveLegalRestrictions, cujo findMany filtra tenant_id. Não usa client raiz nem cria acesso sem contexto."
  ],
  [k("L1", "src/database/rls.ts", "-.restoreIdentityRlsContext", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×1"), "B-SEG-RESET-GESTOR-GRUPO: `restoreIdentityRlsContext` executa somente `SELECT set_config('app.current_identity_id', <valor anterior>, true)` no tx recebido; devolve o GUC de identidade que `withTargetIdentityRlsContext` encontrou; não lê nem grava tabela."],
  [k("L1", "src/database/rls.ts", "-.restoreTenantRlsContext", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×1"), "B-SEG-RESET-GESTOR-GRUPO: `restoreTenantRlsContext` executa somente `SELECT set_config('app.current_tenant_id', <valor anterior>, true)` no tx recebido; devolve o GUC de organização que `withTargetIdentityRlsContext` encontrou; não lê nem grava tabela."],
  [k("L1", "src/database/rls.ts", "-.withTargetIdentityRlsContext", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×1"), "B-SEG-RESET-GESTOR-GRUPO: o `$executeRaw` de `withTargetIdentityRlsContext` é o `set_config` do GUC de identidade com a identidade que o próprio helper acabou de resolver; não lê nem grava tabela."],
  [k("L1", "src/database/rls.ts", "-.withTargetIdentityRlsContext", "tx", "RAW-SQL($queryRaw)", "auth_identity_links", "PARAMETRO(tx)", "×1"), "B-SEG-RESET-GESTOR-GRUPO: `withTargetIdentityRlsContext` resolve a identidade do par (organização do ator, alvo) em `auth_identity_links` depois de `setTenantRlsContext(tx, actor.tenantId)` no mesmo tx, com `tenant_id` do ator repetido no WHERE (a mesma leitura de `setIdentityRlsContext`); o único chamador é a catraca do reset, dentro de `withTenantRlsBudget`."],
  [k("L1", "src/database/rls.ts", "-.withTargetIdentityRlsContext", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"), "B-SEG-RESET-GESTOR-GRUPO: o `$queryRaw` opaco de `withTargetIdentityRlsContext` lê só `current_setting('app.current_tenant_id')` e `current_setting('app.current_identity_id')` para restaurá-los no `finally`; não acessa tabela."],
  [k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.assertTargetIsNotGroupManager", "tx", "RAW-SQL($queryRaw)", "economic_group_managers", "PARAMETRO(tx)", "×1"), "B-SEG-RESET-GESTOR-GRUPO: a catraca lê a marca de gestor no tx do reset (callback de `withTenantRlsBudget`, GUC da organização do ator como 1ª instrução, reposto na catraca) DENTRO de `withTargetIdentityRlsContext`, pelo braço de identidade da política, filtrando identidade do alvo, grupo vigente e `revoked_at IS NULL`, com o canário `assertRowsBelongToIdentity`; nunca troca para a organização da plataforma."],
  [k("L1", "src/modules/auth/services/identity-link.service.ts", "IdentityLinkService.assertTargetIsNotGroupManager", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"), "B-SEG-RESET-GESTOR-GRUPO: o `$queryRaw` opaco da catraca lê `economic_groups` (tabela GLOBAL sem RLS, migração 20260903000000) só para conferir `deleted_at IS NULL` do grupo vigente, no tx do reset (callback de `withTenantRlsBudget`)."],
  [k("L1", "src/modules/charging/charge.process-access.ts", "-.assertChargeProcessInScopeInTx", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"), "B-LEG-M03-03r (R3, E-2): a guarda de pátio do ato de cobrança trava a linha do ator (`SELECT id FROM users … FOR SHARE`, `tenant_id` do ator no WHERE) no `tx` do ato, depois da trava do processo. Todo chamador passa o `tx` do callback de `withTenantRls` (unidades de remoção, quitação e leitura; repositório de cobrança instanciado com esse `tx`; comentário), cujo setter do GUC da organização é a 1ª instrução. Provado em tests/charging-yard-race-db.test.ts (T-R3-DB-02, 11). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-03r-t13.json."],
  [k("L1", "src/modules/charging/charge.process-access.ts", "-.assertChargeProcessInScopeInTx", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "B-LEG-M03-03r (R3, E-2): a guarda de pátio do ato de cobrança trava o pátio atual do processo travado (`SELECT id FROM yards … FOR SHARE`, `tenant_id` do ator no WHERE) no `tx` do ato. Todo chamador passa o `tx` do callback de `withTenantRls`, cujo setter do GUC da organização é a 1ª instrução. Provado em tests/charging-yard-race-db.test.ts (T-R3-DB-01, 13). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-03r-t13.json."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.linkedYardIdsTx", "client", "RAW-SQL($queryRaw)", "financial_account_yards", "PARAMETRO(client)", "×1"), "B-J4 (etapa A): os pátios a que a conta serve (financial_account_yards): recebe o `tx` de quem chama; todos os chamadores o abrem com `withTenantRls`/`withTenantRlsBudget` (setter do GUC como 1ª instrução), e o `WHERE` repete o `tenant_id` do ator. Provado sob papel NOSUPERUSER NOBYPASSRLS em tests/b-j4-baixa-agrupada-caixa-db.test.ts (T-J4-09, T-J4-31, T-J4-32). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-j4-baixa-agrupada-caixa-t13.json. Autorizada pelo dono: D-DONO-2312-OITO-RESPOSTAS, item 1."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.linkedYardIdsTx", "client", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(client)", "×1"), "B-J4 (etapa A): os pátios a que a conta serve (yards): recebe o `tx` de quem chama; todos os chamadores o abrem com `withTenantRls`/`withTenantRlsBudget` (setter do GUC como 1ª instrução), e o `WHERE` repete o `tenant_id` do ator. Provado sob papel NOSUPERUSER NOBYPASSRLS em tests/b-j4-baixa-agrupada-caixa-db.test.ts (T-J4-09, T-J4-31, T-J4-32). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-j4-baixa-agrupada-caixa-t13.json. Autorizada pelo dono: D-DONO-2312-OITO-RESPOSTAS, item 1."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.lockCashSessionIfOpenTx", "client", "RAW-SQL($queryRaw)", "financial_cash_sessions", "PARAMETRO(client)", "×1"), "B-J4 (etapa A): trava o caixa do lançamento antes de excluí-lo: recebe o `tx` de quem chama; todos os chamadores o abrem com `withTenantRls`/`withTenantRlsBudget` (setter do GUC como 1ª instrução), e o `WHERE` repete o `tenant_id` do ator. Provado sob papel NOSUPERUSER NOBYPASSRLS em tests/b-j4-baixa-agrupada-caixa-db.test.ts (T-J4-28). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-j4-baixa-agrupada-caixa-t13.json. Autorizada pelo dono: D-DONO-2312-OITO-RESPOSTAS, item 1."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.lockOpenCashSessionsTx", "client", "RAW-SQL($queryRaw)", "financial_cash_sessions", "PARAMETRO(client)", "×1"), "B-J4 (etapa A): trava, por id, os caixas abertos do pátio e das contas: recebe o `tx` de quem chama; todos os chamadores o abrem com `withTenantRls`/`withTenantRlsBudget` (setter do GUC como 1ª instrução), e o `WHERE` repete o `tenant_id` do ator. Provado sob papel NOSUPERUSER NOBYPASSRLS em tests/b-j4-baixa-agrupada-caixa-db.test.ts (T-J4-13, T-J4-17, T-J4-22). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-j4-baixa-agrupada-caixa-t13.json. Autorizada pelo dono: D-DONO-2312-OITO-RESPOSTAS, item 1."],
  [k("L1", "src/modules/financial-entries/financial-settlement-batch-prisma.repository.ts", "PrismaFinancialSettlementBatchUow.own", "tx.cheque", "cheque.findMany", "cheques", "PARAMETRO(tx)", "×1"), "B-J4 (etapa A): cheques do lote, para a repetição devolver a mesma resposta, no `tx` do `withTenantRlsBudget` aberto por `PrismaFinancialSettlementBatchUow.run`, cujo setter do GUC da organização é a 1ª instrução, com `tenant_id` do ator no `where`. Provado sob papel NOSUPERUSER NOBYPASSRLS em tests/b-j4-baixa-agrupada-caixa-db.test.ts (T-J4-16, T-J4-19, T-J4-20). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-j4-baixa-agrupada-caixa-t13.json. Autorizada pelo dono: D-DONO-2312-OITO-RESPOSTAS, item 1."],
  [k("L1", "src/modules/financial-entries/financial-settlement-batch-prisma.repository.ts", "PrismaFinancialSettlementBatchUow.own", "tx.financialEntry", "financialEntry.findMany", "financial_entries", "PARAMETRO(tx)", "×1"), "B-J4 (etapa A): lançamentos do lote, para a repetição devolver a mesma resposta, no `tx` do `withTenantRlsBudget` aberto por `PrismaFinancialSettlementBatchUow.run`, cujo setter do GUC da organização é a 1ª instrução, com `tenant_id` do ator no `where`. Provado sob papel NOSUPERUSER NOBYPASSRLS em tests/b-j4-baixa-agrupada-caixa-db.test.ts (T-J4-16, T-J4-19, T-J4-20). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-j4-baixa-agrupada-caixa-t13.json. Autorizada pelo dono: D-DONO-2312-OITO-RESPOSTAS, item 1."],
  [k("L1", "src/modules/financial-entries/financial-settlement-batch-prisma.repository.ts", "PrismaFinancialSettlementBatchUow.own", "tx.financialSettlementBatch", "financialSettlementBatch.create", "financial_settlement_batches", "PARAMETRO(tx)", "×1"), "B-J4 (etapa A): registro do ato de baixa agrupada ou busca da repetição dele, no `tx` do `withTenantRlsBudget` aberto por `PrismaFinancialSettlementBatchUow.run`, cujo setter do GUC da organização é a 1ª instrução, com `tenant_id` do ator no `where`. Provado sob papel NOSUPERUSER NOBYPASSRLS em tests/b-j4-baixa-agrupada-caixa-db.test.ts (T-J4-16, T-J4-19, T-J4-20). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-j4-baixa-agrupada-caixa-t13.json. Autorizada pelo dono: D-DONO-2312-OITO-RESPOSTAS, item 1."],
  [k("L1", "src/modules/financial-entries/financial-settlement-batch-prisma.repository.ts", "PrismaFinancialSettlementBatchUow.own", "tx.financialSettlementBatch", "financialSettlementBatch.findFirst", "financial_settlement_batches", "PARAMETRO(tx)", "×1"), "B-J4 (etapa A): registro do ato de baixa agrupada ou busca da repetição dele, no `tx` do `withTenantRlsBudget` aberto por `PrismaFinancialSettlementBatchUow.run`, cujo setter do GUC da organização é a 1ª instrução, com `tenant_id` do ator no `where`. Provado sob papel NOSUPERUSER NOBYPASSRLS em tests/b-j4-baixa-agrupada-caixa-db.test.ts (T-J4-16, T-J4-19, T-J4-20). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-j4-baixa-agrupada-caixa-t13.json. Autorizada pelo dono: D-DONO-2312-OITO-RESPOSTAS, item 1."],
  [k("L1", "src/modules/price-tables/yard-price-sheet-prisma.repository.ts", "-.yardPriceSheetYardInScopeInTx", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"), "B-SEG-ROTAS-ESCOPO-PATIO (F1): a escrita da planilha do pátio trava a linha do ator (`SELECT id FROM users … FOR SHARE`, `tenant_id` do ator no WHERE) no `tx` do `withTenantRls` aberto por `inYardScope`, depois da trava do pátio e antes de reler as concessões no mesmo `tx` (molde de `charge.process-access.ts`). Provado em tests/b-seg-rotas-planilha-patio-db.test.ts (P10a, P10b). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-seg-rotas-planilha-t13.json."],
  [k("L1", "src/modules/price-tables/yard-price-sheet-prisma.repository.ts", "-.yardPriceSheetYardInScopeInTx", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "B-SEG-ROTAS-ESCOPO-PATIO (F1): a escrita da planilha trava o pátio alvo (`SELECT id FROM yards … FOR SHARE`, `tenant_id` do ator no WHERE) no `tx` do `withTenantRls` aberto por `inYardScope`, cujo setter do GUC da organização é a 1ª instrução. Provado em tests/b-seg-rotas-planilha-patio-db.test.ts (P05, P10a). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-seg-rotas-planilha-t13.json."],
  [k("L2", "src/modules/price-tables/yard-price-sheet-prisma.repository.ts", "new PrismaYardPriceSheetRepository(tx)", "PARAMETRO(tx de callback de inYardScope)", "×2"), "B-SEG-ROTAS-ESCOPO-PATIO (F1): `inYardScope` instancia o repositório da planilha com o MESMO `tx` do callback de `withTenantRls` em que o pátio e o ator foram travados; as 3 escritas (planilha, item novo, item editado) e a leitura do pátio dono correm nesse `tx`, que filtra `tenant_id`. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-seg-rotas-planilha-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.readMediaParity", "tx.attachment", "attachment.findFirst", "attachments", "PARAMETRO(tx)", "×1"), "B-LEG-M10-04a: readMediaParity recebe tx de withTenantRls e attachment.findFirst filtra tenant_id; releitura antes do commit, provada por T04A-05/06/10-db e M04A-01/02/03. Chave em tests/fixtures/census-contracts/t13/changes/b-leg-m10-04a-reconciliation-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.readInitialHistoricalKinds", "tx.historicalAttachment", "historicalAttachment.findMany", "historical_attachments", "PARAMETRO(tx)", "×1"), "B-LEG-M10-04a: readInitialHistoricalKinds recebe o tx de withTenantRls e filtra tenant_id, registro, tabela e coluna antes da escrita; preserva o kind da assinatura pendente sem origem. T-12 da 15b e T04A-10 provam o comportamento. Chave no evento T13 da fatia."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.readMediaParity", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"), "B-LEG-M10-04a: readMediaParity recebe tx de withTenantRls e historicalAttachment.findFirst filtra tenant_id; releitura antes do commit, provada por T04A-05/06/10-db e M04A-01/02/03. Chave em tests/fixtures/census-contracts/t13/changes/b-leg-m10-04a-reconciliation-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.readInspectionParity", "tx.checklistRun", "checklistRun.findMany", "checklist_runs", "PARAMETRO(tx)", "×1"), "B-LEG-M10-04a: readInspectionParity recebe tx de withTenantRls e checklistRun.findMany filtra tenant_id; releitura antes do commit, provada por T04A-05/06/10-db e M04A-01/02/03. Chave em tests/fixtures/census-contracts/t13/changes/b-leg-m10-04a-reconciliation-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.readInspectionParity", "tx.checklistRunAnswer", "checklistRunAnswer.findMany", "checklist_run_answers", "PARAMETRO(tx)", "×1"), "B-LEG-M10-04a: readInspectionParity recebe tx de withTenantRls e checklistRunAnswer.findMany filtra tenant_id; releitura antes do commit, provada por T04A-05/06/10-db e M04A-01/02/03. Chave em tests/fixtures/census-contracts/t13/changes/b-leg-m10-04a-reconciliation-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.readInspectionParity", "tx.historicalAttachment", "historicalAttachment.findMany", "historical_attachments", "PARAMETRO(tx)", "×1"), "B-LEG-M10-04a: readInspectionParity recebe tx de withTenantRls e historicalAttachment.findMany filtra tenant_id; releitura antes do commit, provada por T04A-05/06/10-db e M04A-01/02/03. Chave em tests/fixtures/census-contracts/t13/changes/b-leg-m10-04a-reconciliation-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.readInspectionParity", "tx.historicalRecord", "historicalRecord.findMany", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M10-04a: readInspectionParity recebe tx de withTenantRls e historicalRecord.findMany filtra tenant_id; releitura antes do commit, provada por T04A-05/06/10-db e M04A-01/02/03. Chave em tests/fixtures/census-contracts/t13/changes/b-leg-m10-04a-reconciliation-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.readInspectionParity", "tx.impoundProcessChecklistLink", "impoundProcessChecklistLink.findMany", "impound_process_checklist_links", "PARAMETRO(tx)", "×1"), "B-LEG-M10-04a: readInspectionParity recebe tx de withTenantRls e impoundProcessChecklistLink.findMany filtra tenant_id; releitura antes do commit, provada por T04A-05/06/10-db e M04A-01/02/03. Chave em tests/fixtures/census-contracts/t13/changes/b-leg-m10-04a-reconciliation-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.readInspectionParity", "tx.legacyInspectionMap", "legacyInspectionMap.findMany", "legacy_inspection_maps", "PARAMETRO(tx)", "×1"), "B-LEG-M10-04a: readInspectionParity recebe tx de withTenantRls e legacyInspectionMap.findMany filtra tenant_id; releitura antes do commit, provada por T04A-05/06/10-db e M04A-01/02/03. Chave em tests/fixtures/census-contracts/t13/changes/b-leg-m10-04a-reconciliation-t13.json."],
  // B-LEG-M05-06 (F1): as 5 pontas de acesso a dados do registro antecipado da notificação OWNER_INITIAL
  // (rota POST /impound-processes/:id/notifications/register-performed). Todo o acesso roda numa transação
  // única sob withTenantRls(tenantId das claims), papel de runtime NOSUPERUSER NOBYPASSRLS; nenhuma
  // leitura/escrita cruza organização. Chaves coladas da saída do gerador no head do bloco; gerador e
  // WRAPPERS intocados. Registradas também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-06-register-performed-t13.json.
  [k("L1", "src/modules/impound/impound.notifications-prisma.repository.ts", "-.createPerformedProjection", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"), "B-LEG-M05-06 (F1): lock do processo sob a tx autorizada — SELECT custody_seq_head, custody_hash_head, yard_id, profile_id FROM impound_processes WHERE tenant_id=$1 AND id=$2 FOR UPDATE, via $queryRaw com bind de tenant+id; 1ª instrução de createPerformedProjection, serializa registro×sweep por processo e fornece yardId/authorityId ao predicado de pátio (canRegisterPerformedResource) ANTES de ler negócio; o tx vem do callback de withTenantRls (GUC da organização já setado). Provada em tests/b-leg-m05-06-register-performed-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-06-register-performed-t13.json."],
  [k("L1", "src/modules/impound/impound.notifications-prisma.repository.ts", "-.createPerformedProjection", "tx", "RAW-SQL($queryRaw)", "process_notifications", "PARAMETRO(tx)", "×1"), "B-LEG-M05-06 (F1): checagem de existência sob o lock — SELECT 1 FROM process_notifications WHERE tenant_id=$1 AND process_id=$2 AND kind=$3 LIMIT 1, via $queryRaw com bind de tenant+process+kind; decide 409 already_registered (uma linha OWNER_INITIAL por processo) antes de criar a projeção; estático, não escreve, não cruza tabela nem organização. Provada em tests/b-leg-m05-06-register-performed-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-06-register-performed-t13.json."],
  [k("L1", "src/modules/impound/impound.notifications-prisma.repository.ts", "-.createPerformedProjection", "tx.processNotification", "processNotification.create", "process_notifications", "PARAMETRO(tx)", "×1"), "B-LEG-M05-06 (F1): cria a projeção ISSUED do registro antecipado em process_notifications (tenant_id das claims, process_id, kind=OWNER_INITIAL, status ISSUED, due_at=marco do perfil, issued_at=fato, created_by/updated_by=ator) sob a mesma tx de withTenantRls; o índice único (tenant,process,kind) faz backstop ao 23505 ⇒ already_registered. Provada em tests/b-leg-m05-06-register-performed-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-06-register-performed-t13.json."],
  [k("L1", "src/modules/impound/impound.notifications-prisma.repository.ts", "-.finishPerformed", "tx.attachment", "attachment.create", "attachments", "PARAMETRO(tx)", "×1"), "B-LEG-M05-06 (F1): persiste o comprovante da prova (quando houver) em attachments, vinculado à notificação (entity_type=process_notification, entity_id=notificationId, tenant_id das claims, status stored) na MESMA tx do fecho; qualquer falha posterior desfaz também este insert (rollback total — T-08). Provada em tests/b-leg-m05-06-register-performed-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-06-register-performed-t13.json."],
  [k("L2", "src/modules/impound/impound.notifications-prisma.repository.ts", "new PrismaNotificationDispatchRepository(tx)", "PARAMETRO(tx)", "×1"), "B-LEG-M05-06 (F1): instancia o repositório de envios com o MESMO executor da operação (tx) para inserir o 1º envio POSTAL/SNE (sequence=1, sent_at=fato) dentro da transação única; reusa o repositório de dispatch existente sem abrir segunda transação, mantendo o isolamento por organização do withTenantRls. Provada em tests/b-leg-m05-06-register-performed-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-06-register-performed-t13.json."],
  [k("L2", "src/modules/impound/impound.document-prisma.repository.ts", "new PrismaImpoundDocumentRepository(executor)", "PARAMETRO(executor)", "×1"), "B-LEG-M02-12 (fatia 12a): prismaTransactionForwarders instancia o repositório de documentos com o MESMO executor da transação (executor = tx de withTenantRls do RlsPrismaImpoundDocumentRepository.runInTransaction, GUC do tenant fixado e RLS FORCE, ou o tx do $transaction do PrismaImpoundDocumentRepository.runInTransaction) para expor apenas as 3 escritas permitidas no ato (snapshot versionado, impressão, log de PII) dentro da transação única; as operações L1 (createVersionedDocument/createPrint/createPersonalDataAccessLog) filtram por tenant_id, isolando por organização. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m02-12a-t13.json."],
  [k("L1", "src/modules/reports/notification-edict.repository.ts", "PrismaNotificationEdictRepository.listHistorico", "tx", "RAW-SQL($queryRaw)", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M13-05a: listHistorico recebe exclusivamente o tx do callback de withTenantRls aberto por list. As rotas ERP exigem reports:read e o print também reports:export; o portal exige JWE, credencial ACTIVE e unidade/descendentes. A consulta filtra historical_records pelo tenant_id do contexto autenticado e pela janela do edital. B-GRV-TESTES-914: na MESMA consulta (a contagem segue ×1), o escopo de pátio/filial e o de unidade do portal saem do processo vivo do promovido (um elo só) ou do de-para único `patios`→Yard e `uop`→AuthorityUnit da mesma organização; vínculo nulo nunca casa e escopo vazio devolve zero. Provado em tests/leg-m13-05-edicts-db.test.ts (T-914-DB-01..09) sob papel NOSUPERUSER NOBYPASSRLS. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m13-05a-notification-edict-t13.json."],
  [k("L1", "src/modules/reports/notification-edict.repository.ts", "PrismaNotificationEdictRepository.listHistorico", "tx", "RAW-SQL($queryRaw)", "authority_unit_yards", "PARAMETRO(tx)", "×1"), "D-DONO-1812-EDITAL-HISTORICO-2: listHistorico lê authority_unit_yards numa consulta `$queryRaw` própria (mesma tx e mesmo tenant de withTenantRls), fechada em auy.tenant_id = input.tenantId e auy.is_active, agrupando por pátio com HAVING count(DISTINCT auy.unit_id) = 1 — a exclusividade do pátio é contada sobre TODOS os vínculos ativos, antes do escopo da credencial; o vínculo ativo unidade–pátio é a fonte explícita do órgão único e nenhum campo é acrescentado à resposta. Provado em tests/leg-m13-05-edicts-db.test.ts (G2) sob papel NOSUPERUSER NOBYPASSRLS. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m13-05a-notification-edict-t13.json."],
  // B-LEG-M05-05 F2: chaves geradas da saída do guarda no head do bloco; o mesmo conjunto do change-file b-leg-m05-05-f2-t13.json.
  [k("L1", "src/modules/fiscal/fiscal-prisma.repository.ts", "-.activeGroupIdInTransaction", "tx.economicGroupMember", "economicGroupMember.findMany", "economic_group_members", "PARAMETRO(tx)", "×1"), "B-LEG-M05-05 F2b: listFiscalConfigurationInTransaction recebe o tx da projeção M05 (withTenantRls do ator, RepeatableRead); lê a configuração local do ator e, se o ator for membro vigente de um grupo econômico com fonte fiscal, troca o GUC para a organização-fonte só para conferir que ela é membro vigente do MESMO grupo e ler as regras GROUP daquele grupo, restaurando o GUC do ator no finally antes de qualquer gravação; toda linha devolvida é conferida por tenant_id/grupo/escopo. Provada em tests/leg-m05-05-fiscal-profile-db.test.ts (T-13TX, T-14TX, T-15TX). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-05-f2-t13.json."],
  [k("L1", "src/modules/legacy-import/legacy-import-payout-gate.ts", "-.hasValidActivePayoutProfileInTransaction", "tx", "RAW-SQL($queryRaw)", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M05-05 F2a (EM-1130): hasValidActivePayoutProfileInTransaction recebe exclusivamente o tx do callback de withTenantRls(client, tenantId) aberto por PrismaLegacyImportIssueRepository.resolveIssue; o portão financeiro lê, no MESMO tx que decide a pendência M05_E07, o pátio mapeado do legado, o perfil de repasse ACTIVE (FOR SHARE até o commit) e as cotas; toda consulta repete tenant_id do ator, e as tabelas têm FORCE RLS. Provada em tests/leg-m05-05-payout-gate-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-05-f2-t13.json."],
  [k("L1", "src/modules/legacy-import/legacy-import-payout-gate.ts", "-.hasValidActivePayoutProfileInTransaction", "tx", "RAW-SQL($queryRaw)", "legacy_record_maps", "PARAMETRO(tx)", "×1"), "B-LEG-M05-05 F2a (EM-1130): hasValidActivePayoutProfileInTransaction recebe exclusivamente o tx do callback de withTenantRls(client, tenantId) aberto por PrismaLegacyImportIssueRepository.resolveIssue; o portão financeiro lê, no MESMO tx que decide a pendência M05_E07, o pátio mapeado do legado, o perfil de repasse ACTIVE (FOR SHARE até o commit) e as cotas; toda consulta repete tenant_id do ator, e as tabelas têm FORCE RLS. Provada em tests/leg-m05-05-payout-gate-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-05-f2-t13.json."],
  [k("L1", "src/modules/legacy-import/legacy-import-payout-gate.ts", "-.hasValidActivePayoutProfileInTransaction", "tx", "RAW-SQL($queryRaw)", "yard_payout_profile_shares", "PARAMETRO(tx)", "×1"), "B-LEG-M05-05 F2a (EM-1130): hasValidActivePayoutProfileInTransaction recebe exclusivamente o tx do callback de withTenantRls(client, tenantId) aberto por PrismaLegacyImportIssueRepository.resolveIssue; o portão financeiro lê, no MESMO tx que decide a pendência M05_E07, o pátio mapeado do legado, o perfil de repasse ACTIVE (FOR SHARE até o commit) e as cotas; toda consulta repete tenant_id do ator, e as tabelas têm FORCE RLS. Provada em tests/leg-m05-05-payout-gate-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-05-f2-t13.json."],
  [k("L1", "src/modules/legacy-import/legacy-import-payout-gate.ts", "-.hasValidActivePayoutProfileInTransaction", "tx", "RAW-SQL($queryRaw)", "yard_payout_profiles", "PARAMETRO(tx)", "×1"), "B-LEG-M05-05 F2a (EM-1130): hasValidActivePayoutProfileInTransaction recebe exclusivamente o tx do callback de withTenantRls(client, tenantId) aberto por PrismaLegacyImportIssueRepository.resolveIssue; o portão financeiro lê, no MESMO tx que decide a pendência M05_E07, o pátio mapeado do legado, o perfil de repasse ACTIVE (FOR SHARE até o commit) e as cotas; toda consulta repete tenant_id do ator, e as tabelas têm FORCE RLS. Provada em tests/leg-m05-05-payout-gate-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-05-f2-t13.json."],
  [k("L1", "src/modules/legacy-import/legacy-import-payout-gate.ts", "-.hasValidActivePayoutProfileInTransaction", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "B-LEG-M05-05 F2a (EM-1130): hasValidActivePayoutProfileInTransaction recebe exclusivamente o tx do callback de withTenantRls(client, tenantId) aberto por PrismaLegacyImportIssueRepository.resolveIssue; o portão financeiro lê, no MESMO tx que decide a pendência M05_E07, o pátio mapeado do legado, o perfil de repasse ACTIVE (FOR SHARE até o commit) e as cotas; toda consulta repete tenant_id do ator, e as tabelas têm FORCE RLS. Provada em tests/leg-m05-05-payout-gate-db.test.ts. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-05-f2-t13.json."],
  [k("L2", "src/modules/fiscal/fiscal-prisma.repository.ts", "new PrismaFiscalRepository(tx)", "PARAMETRO(tx)", "×2"), "B-LEG-M05-05 F2b: listFiscalConfigurationInTransaction recebe o tx da projeção M05 (withTenantRls do ator, RepeatableRead); lê a configuração local do ator e, se o ator for membro vigente de um grupo econômico com fonte fiscal, troca o GUC para a organização-fonte só para conferir que ela é membro vigente do MESMO grupo e ler as regras GROUP daquele grupo, restaurando o GUC do ator no finally antes de qualquer gravação; toda linha devolvida é conferida por tenant_id/grupo/escopo. Provada em tests/leg-m05-05-fiscal-profile-db.test.ts (T-13TX, T-14TX, T-15TX). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m05-05-f2-t13.json."],
  // B-LEG-M07-04c (D7): a única ponta de acesso a dados da guarda do rito fiscal — a leitura `findFirst`
  // de `fiscal_documents` no executor (tx) da transação que vai gravar (mesma tx ⇒ rollback único).
  [k("L1", "src/modules/fiscal/fiscal-reversal.guard.ts", "-.assertFiscalRitoInTx", "executor.fiscalDocument", "fiscalDocument.findFirst", "fiscal_documents", "PARAMETRO(executor)", "×1"), "B-LEG-M07-04c (D7): o rito fiscal consulta o primeiro documento fiscal VIVO (DRAFT/PROCESSING/UNKNOWN/CONFIRMED/CANCELLING) do processo via `executor.fiscalDocument.findFirst` — leitura única da D7, no executor (tx) da transação que vai gravar (mesma tx ⇒ rollback único). O predicado repete `tenant_id` (D7_TENANT_SCOPE) + `process_id` + status vivo e seleciona só `id`; todo chamador passa o executor do callback de `withTenantRls` (GUC da organização já setado) ou a role efêmera NOSUPERUSER NOBYPASSRLS nos testes. Acesso escopado por organização, sem cruzar tenant. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m07-04c-fiscal-rite-t13.json."],
  [k("L2", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "new RlsPrismaImpoundPaymentRepository(prisma)", "CRU", "×1"), "B-LEG-M03-06a: a fábrica recebe o client raiz, mas devolve somente o envoltório RLS; cada operação do ingresso executa no callback de withTenantRls e repete tenant_id nos predicados e dados. Chave colada da saída do gerador oficial e registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-06a-provider-event-t13.json."],
  [k("L2", "src/modules/impound-payments/impound-payment.service.ts", "new RlsPrismaImpoundPaymentRepository(client)", "PARAMETRO(client)", "×1"), "B-LEG-M03-06a: o serviço constrói o mesmo envoltório RLS sobre o client injetado; recebimento, recibo idempotente e entrega à fila usam transações tenant-scoped, sem efeito financeiro. Chave colada da saída do gerador oficial e registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-06a-provider-event-t13.json."],
  // B-LEG-M08-08-F2 (CA-31 / E7, fixvolta-pr910): a chave nova do gate de versão do acervo de veículos.
  [k("L1", "src/modules/legacy-import/importers/m08-prisma.target.ts", "-.assertNoExistingLegacyVehicleArchiveVersion", "tx.historicalRecord", "historicalRecord.findFirst", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M08-08-F2 (CA-31/E7): assertNoExistingLegacyVehicleArchiveVersion é o gate de versão do acervo imutável de veículos, chamado como 1ª instrução de archive com o tx do callback de withTenantRls(client, actor.tenantId, ...) de createPrismaM08PeopleTarget.runTable (GUC da organização já setado); historicalRecord.findFirst repete tenant_id ao filtrar source_table='veiculos' e payload_schema_version='veiculos@1' e, se achar @1, lança legacy_vehicle_archive_version_exists fechando a escrita de @2. Provada por T-F2-VERSAO-GATE sob papel NOSUPERUSER NOBYPASSRLS (CA-31, M35). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m08-08f2-version-gate-t13.json."],
  [
    k("L1", "src/modules/impound/impound-prisma.repository.ts", "RlsPrismaImpoundRepository.work", "executor.impoundVoidAction", "impoundVoidAction.create", "impound_void_actions", "PARAMETRO(executor)", "×1"),
    "B-LEG-M01-05a: createVoidAction grava o ato append-only no executor cuja primeira instrução é setTenantRlsContext; quando recebe o client raiz, withTenantRls abre a transação antes do helper.",
  ],
  [
    k("L2", "src/modules/impound/impound-prisma.repository.ts", "new PrismaImpoundChecklistLinkRepository(this.client)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/auction/auction-prisma.repository.ts:new PrismaImpoundRepository(tx) PARAMETRO(tx))", "×1"),
    "Trem D: o inventário cita a origem de leilão para a instância já registrada do repositório de vínculos de checklist. A leitura de checklist e a gravação do vínculo usam tenant_id.",
  ],
  [
    k("L2", "src/modules/impound/impound-prisma.repository.ts", "new PrismaImpoundRepository(executor)", "PARAMETRO(executor)", "×1"),
    "B-LEG-M01-05a: executor é o tx com GUC definido na instrução anterior do helper createVoidAction; o repositório revalida lock, efeitos e idempotência no mesmo contexto.",
  ],
  [
    k("L2", "src/modules/impound/impound-prisma.repository.ts", "new PrismaImpoundRepository(client)", "PARAMETRO(client)", "×1"),
    "B-LEG-M01-05b: createReentryAction recebe o executor da transação depois de setTenantRlsContext e prepara o ato append-only antes de criar a nova passagem.",
  ],
  [
    k("L2", "src/modules/impound/impound-prisma.repository.ts", "new PrismaImpoundRepository(tx)", "$TRANSACTION-SEM-SETTER-PROVADO", "×2"),
    "B-LEG-M01-05a/05b: void e reentrada concluem status, processo e eventos no mesmo tx; cada fluxo define o GUC da organização antes da primeira consulta.",
  ],
  [
    k("L2", "src/modules/impound/impound-prisma.repository.ts", "new PrismaVehicleIdentityRepository(this.client)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/auction/auction-prisma.repository.ts:new PrismaImpoundRepository(tx) PARAMETRO(tx))", "×2"),
    "Trem D: o inventário cita a origem de leilão para as duas instâncias já registradas do repositório de identidades. A resolução por placa e a criação usam tenant_id.",
  ],
  [
    k("L2", "src/modules/impound/impound-prisma.repository.ts", "new PrismaYardRepository(this.client)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/auction/auction-prisma.repository.ts:new PrismaImpoundRepository(tx) PARAMETRO(tx))", "×1"),
    "Trem D: o inventário cita a origem de leilão para a instância já registrada do repositório de pátios. As operações de ocupação usam tenant_id.",
  ],
  // B-GRV-VEICULO-CUSTODIA-VIRADA: as 4 chaves novas, da saída do guarda no head do bloco; o mesmo conjunto do
  // change-file b-grv-custodia-virada-t13.json.
  [
    k("L1", "src/modules/checklists/yard-checklist.legacy-baseline.ts", "-.ensureLegacyYardChecklistV1Templates", "tx.checklistTemplate", "checklistTemplate.create", "checklist_templates", "PARAMETRO(tx)", "×1"),
    "B-GRV-VEICULO-CUSTODIA-VIRADA: cria a versão 1 do legado (modelo oculto, archived) da própria organização sob o tx recebido de transação com contexto RLS (assertTenantContext + lockTenantRow no início da função); tenant_id do ator do lote nos dados.",
  ],
  [
    k("L1", "src/modules/checklists/yard-checklist.legacy-baseline.ts", "-.ensureLegacyYardChecklistV1Templates", "tx.checklistTemplateComponent", "checklistTemplateComponent.createMany", "checklist_template_components", "PARAMETRO(tx)", "×1"),
    "B-GRV-VEICULO-CUSTODIA-VIRADA: cria os componentes da versão 1 do legado no mesmo tx com contexto RLS; tenant_id nos dados.",
  ],
  [
    k("L1", "src/modules/checklists/yard-checklist.legacy-baseline.ts", "-.legacyBaselineExists", "tx", "RAW-SQL($queryRawUnsafe)", "checklist_templates", "PARAMETRO(tx)", "×1"),
    "B-GRV-VEICULO-CUSTODIA-VIRADA: confere se a versão 1 do legado do tipo já existe, com tenant_id = $1 parametrizado, no tx recebido de transação com contexto RLS; só leitura.",
  ],
  [
    k("L1", "src/modules/legacy-import/importers/legacy-custody-timeline.ts", "-.readLegacyCustodyEvents", "tx", "RAW-SQL($queryRaw)", "custody_events", "PARAMETRO(tx)", "×1"),
    "B-GRV-VEICULO-CUSTODIA-VIRADA: lê os eventos LEGACY_IMPORT do veículo na cadeia assinada com tenant_id parametrizado no WHERE, no tx da fatia do importador (withTenantRls); só leitura. Provado em tests/b-grv-custodia-virada-db.test.ts (T-06, papel sem bypass e superusuário).",
  ],
  // B-LEG-M03-04b (F2b): as 6 pontas de leitura da fotografia do recibo v2, no tx da unidade do ato de quitação.
  [k("L1", "src/modules/charging/charge-prisma.repository.ts", "-.loadSettlementReceiptSourcesInTx", "tx.impoundProcess", "impoundProcess.findFirst", "impound_processes", "PARAMETRO(tx)", "×1"), "B-LEG-M03-04b (F2b): `loadSettlementReceiptSourcesInTx` lê a fotografia do recibo v2 com o `tx` da unidade do ato (`PrismaSettlementUnitRunner.run` → `withTenantRls`, cujo setter do GUC da organização é a 1ª instrução), com filtro explícito por tenant_id; só leitura: processo e veículo do recibo. Provado em tests/b-leg-m03-04b-receipt-data-db.test.ts (T-02, T-07, T-08) sob papel NOSUPERUSER NOBYPASSRLS. Chave colada da saída do guarda (novasSemMotivo); gerador e WRAPPERS intocados. Registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04b-receipt-sources-t13.json."],
  [k("L1", "src/modules/charging/charge-prisma.repository.ts", "-.loadSettlementReceiptSourcesInTx", "tx.impoundProcess", "impoundProcess.findFirst.select.vehicle_type", "vehicle_types", "PARAMETRO(tx)", "×1"), "B-LEG-M03-04b (F2b): `loadSettlementReceiptSourcesInTx` lê a fotografia do recibo v2 com o `tx` da unidade do ato (`PrismaSettlementUnitRunner.run` → `withTenantRls`, cujo setter do GUC da organização é a 1ª instrução), com filtro explícito por tenant_id; só leitura: nome do tipo de veículo, relação aninhada da mesma consulta. Provado em tests/b-leg-m03-04b-receipt-data-db.test.ts (T-02, T-07, T-08) sob papel NOSUPERUSER NOBYPASSRLS. Chave colada da saída do guarda (novasSemMotivo); gerador e WRAPPERS intocados. Registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04b-receipt-sources-t13.json."],
  [k("L1", "src/modules/charging/charge-prisma.repository.ts", "-.loadSettlementReceiptSourcesInTx", "tx.serviceCatalog", "serviceCatalog.findMany", "service_catalog", "PARAMETRO(tx)", "×1"), "B-LEG-M03-04b (F2b): `loadSettlementReceiptSourcesInTx` lê a fotografia do recibo v2 com o `tx` da unidade do ato (`PrismaSettlementUnitRunner.run` → `withTenantRls`, cujo setter do GUC da organização é a 1ª instrução), com filtro explícito por tenant_id; só leitura: limite (quantity_cap) dos itens quitados. Provado em tests/b-leg-m03-04b-receipt-data-db.test.ts (T-02, T-07, T-08) sob papel NOSUPERUSER NOBYPASSRLS. Chave colada da saída do guarda (novasSemMotivo); gerador e WRAPPERS intocados. Registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04b-receipt-sources-t13.json."],
  [k("L1", "src/modules/charging/charge-prisma.repository.ts", "-.loadSettlementReceiptSourcesInTx", "tx.yard", "yard.findFirst", "yards", "PARAMETRO(tx)", "×1"), "B-LEG-M03-04b (F2b): `loadSettlementReceiptSourcesInTx` lê a fotografia do recibo v2 com o `tx` da unidade do ato (`PrismaSettlementUnitRunner.run` → `withTenantRls`, cujo setter do GUC da organização é a 1ª instrução), com filtro explícito por tenant_id; só leitura: fuso e filial do pátio do processo. Provado em tests/b-leg-m03-04b-receipt-data-db.test.ts (T-02, T-07, T-08) sob papel NOSUPERUSER NOBYPASSRLS. Chave colada da saída do guarda (novasSemMotivo); gerador e WRAPPERS intocados. Registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04b-receipt-sources-t13.json."],
  [k("L2", "src/modules/charging/charge-prisma.repository.ts", "new PrismaBranchRepository(tx)", "PARAMETRO(tx)", "×1"), "B-LEG-M03-04b (F2b): `loadSettlementReceiptSourcesInTx` lê a fotografia do recibo v2 com o `tx` da unidade do ato (`PrismaSettlementUnitRunner.run` → `withTenantRls`, cujo setter do GUC da organização é a 1ª instrução), com filtro explícito por tenant_id; só leitura: repositório de filiais sobre o mesmo tx, só findById (timbre). Provado em tests/b-leg-m03-04b-receipt-data-db.test.ts (T-02, T-07, T-08) sob papel NOSUPERUSER NOBYPASSRLS. Chave colada da saída do guarda (novasSemMotivo); gerador e WRAPPERS intocados. Registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04b-receipt-sources-t13.json."],
  [k("L2", "src/modules/charging/charge-prisma.repository.ts", "new PrismaProcessPartyRoleRepository(tx)", "PARAMETRO(tx)", "×1"), "B-LEG-M03-04b (F2b): `loadSettlementReceiptSourcesInTx` lê a fotografia do recibo v2 com o `tx` da unidade do ato (`PrismaSettlementUnitRunner.run` → `withTenantRls`, cujo setter do GUC da organização é a 1ª instrução), com filtro explícito por tenant_id; só leitura: repositório de papéis sobre o mesmo tx, só findActiveByRole (pagador PAYER → OWNER). Provado em tests/b-leg-m03-04b-receipt-data-db.test.ts (T-02, T-07, T-08) sob papel NOSUPERUSER NOBYPASSRLS. Chave colada da saída do guarda (novasSemMotivo); gerador e WRAPPERS intocados. Registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m03-04b-receipt-sources-t13.json."],
[k("L1", "src/modules/expense-management/expense-management-prisma.repository.ts", "-.assertExpenseVehicle", "tx.vehicle", "vehicle.findFirst", "vehicles", "PARAMETRO(tx)", "×1"), "B-FROTA-RDV (D-DONO-1612-RDV-DESTINO-POR-MODULO): lê a viatura do gasto por `{ tenant_id, id }` ANTES de qualquer escrita; ausente → 404 uniforme. O `tx` é o do `PrismaExpenseManagementRepository` ligado à transação RLS de `withSyncTransaction`/`withTenantRls` (setter do GUC da organização como primeira instrução); filtro `tenant_id` da claim no WHERE/data."],
  [k("L1", "src/modules/expense-management/expense-management-prisma.repository.ts", "-.routeExpenseDestination", "tx.damage", "damage.create", "damages", "PARAMETRO(tx)", "×1"), "B-FROTA-RDV (D-DONO-1612-RDV-DESTINO-POR-MODULO): cria o Damage da Frota (origem `expense_report`) na mesma transação do item, com `tenant_id` da claim. O `tx` é o do `PrismaExpenseManagementRepository` ligado à transação RLS de `withSyncTransaction`/`withTenantRls` (setter do GUC da organização como primeira instrução); filtro `tenant_id` da claim no WHERE/data."],
  [k("L1", "src/modules/expense-management/expense-management-prisma.repository.ts", "-.routeExpenseDestination", "tx.expenseItem", "expenseItem.update", "expense_items", "PARAMETRO(tx)", "×1"), "B-FROTA-RDV (D-DONO-1612-RDV-DESTINO-POR-MODULO): grava `fleet_effect_kind`/`fleet_effect_id` no item recém-criado, por `tenant_id_id`. O `tx` é o do `PrismaExpenseManagementRepository` ligado à transação RLS de `withSyncTransaction`/`withTenantRls` (setter do GUC da organização como primeira instrução); filtro `tenant_id` da claim no WHERE/data."],
  [k("L1", "src/modules/expense-management/expense-management-prisma.repository.ts", "-.routeExpenseDestination", "tx.expenseReport", "expenseReport.findFirst", "expense_reports", "PARAMETRO(tx)", "×1"), "B-FROTA-RDV (D-DONO-1612-RDV-DESTINO-POR-MODULO): lê `work_order_id` do relatório por `{ tenant_id, id }` para conferir o alcance da OS. O `tx` é o do `PrismaExpenseManagementRepository` ligado à transação RLS de `withSyncTransaction`/`withTenantRls` (setter do GUC da organização como primeira instrução); filtro `tenant_id` da claim no WHERE/data."],
  [k("L1", "src/modules/expense-management/expense-management-prisma.repository.ts", "-.routeExpenseDestination", "tx.vehicle", "vehicle.findFirst", "vehicles", "PARAMETRO(tx)", "×1"), "B-FROTA-RDV (EMENDA A-970-02): o `resolveVehicle` do `FuelLogService` lê a viatura por `{ tenant_id, id }` (o mesmo filtro tenant-first do serviço de Frota). O `tx` é o do `PrismaExpenseManagementRepository` ligado à transação RLS de `withSyncTransaction`/`withTenantRls` (setter do GUC da organização como primeira instrução); filtro `tenant_id` da claim no WHERE/data."],
  [k("L2", "src/modules/expense-management/expense-management-prisma.repository.ts", "new PrismaFuelLogRepository(tx)", "PARAMETRO(tx)", "×1"), "B-FROTA-RDV (EMENDA A-970-02): o abastecimento do RDV passa pelo `FuelLogService` com o repositório da Frota preso à MESMA transação do item (herda a RN-ABA-05); toda escrita/leitura do repositório filtra por `tenant_id`. O `tx` é o do `PrismaExpenseManagementRepository` ligado à transação RLS de `withSyncTransaction`/`withTenantRls` (setter do GUC da organização como primeira instrução); filtro `tenant_id` da claim no WHERE/data."],
  [k("L1", "src/modules/expense-management/expense-management-prisma.repository.ts", "-.routeExpenseDestination", "tx.impoundProcess", "impoundProcess.findFirst", "impound_processes", "PARAMETRO(tx)", "×1"), "B-FROTA-RDV (D-DONO-1612-RDV-DESTINO-POR-MODULO): lê pátio/filial do processo ligado à OS do RDV para `canAccessScopedResource`. O `tx` é o do `PrismaExpenseManagementRepository` ligado à transação RLS de `withSyncTransaction`/`withTenantRls` (setter do GUC da organização como primeira instrução); filtro `tenant_id` da claim no WHERE/data."],
  [k("L1", "src/modules/expense-management/expense-management-prisma.repository.ts", "-.routeExpenseDestination", "tx.userAccessScope", "userAccessScope.findMany", "user_access_scopes", "PARAMETRO(tx)", "×1"), "B-FROTA-RDV (D-DONO-1612-RDV-DESTINO-POR-MODULO): lê as concessões do próprio ator para `resolveActorAccessScope`. O `tx` é o do `PrismaExpenseManagementRepository` ligado à transação RLS de `withSyncTransaction`/`withTenantRls` (setter do GUC da organização como primeira instrução); filtro `tenant_id` da claim no WHERE/data."],
  [k("L1", "src/modules/expense-management/expense-management-prisma.repository.ts", "-.routeExpenseDestination", "tx.workOrder", "workOrder.findFirst", "work_orders", "PARAMETRO(tx)", "×1"), "B-FROTA-RDV (D-DONO-1612-RDV-DESTINO-POR-MODULO): lê a equipe da OS do RDV para `canAccessScopedResource`. O `tx` é o do `PrismaExpenseManagementRepository` ligado à transação RLS de `withSyncTransaction`/`withTenantRls` (setter do GUC da organização como primeira instrução); filtro `tenant_id` da claim no WHERE/data."],
[k("L1", "src/modules/legacy-import/legacy-import-lease.ts", "-.lockAndAssertLegacyImportLease", "tx", "RAW-SQL($queryRaw)", "legacy_import_tenant_leases", "PARAMETRO(tx)", "×1"), "B-GRV-LEGADO-IDEMPOTENCIA: Cerca do dono vigente: SELECT … FOR UPDATE da lease (dono, geração, prazo) como primeira instrução dentro do tx com contexto RLS de cada escritor. Lease da carga do legado (B-GRV-LEGADO-IDEMPOTENCIA, CA-01/CA-03): legacy_import_tenant_leases é ENABLE+FORCE por organização e a chamada recebe o tx de withTenantRls do PrismaLegacyImportRepository (ou da fachada M02, que chama setTenantRlsContext antes), com tenant_id filtrado tenant-primeiro na própria SQL."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.acquireLeaseOnTx", "tx", "RAW-SQL($queryRaw)", "legacy_import_tenant_leases", "PARAMETRO(tx)", "×1"), "B-GRV-LEGADO-IDEMPOTENCIA: Aquisição atômica: INSERT … ON CONFLICT (tenant_id) DO UPDATE … RETURNING no mesmo tx de withTenantRls que marca o lote running. Lease da carga do legado (B-GRV-LEGADO-IDEMPOTENCIA, CA-01/CA-03): legacy_import_tenant_leases é ENABLE+FORCE por organização e a chamada recebe o tx de withTenantRls do PrismaLegacyImportRepository (ou da fachada M02, que chama setTenantRlsContext antes), com tenant_id filtrado tenant-primeiro na própria SQL."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.releaseLeaseOnTx", "tx", "RAW-SQL($executeRaw)", "legacy_import_tenant_leases", "PARAMETRO(tx)", "×1"), "B-GRV-LEGADO-IDEMPOTENCIA: Liberação condicional a owner_token no mesmo tx de withTenantRls que grava done/failed. Lease da carga do legado (B-GRV-LEGADO-IDEMPOTENCIA, CA-01/CA-03): legacy_import_tenant_leases é ENABLE+FORCE por organização e a chamada recebe o tx de withTenantRls do PrismaLegacyImportRepository (ou da fachada M02, que chama setTenantRlsContext antes), com tenant_id filtrado tenant-primeiro na própria SQL."],
  [
    k("L1", "src/modules/reports/report.repository.ts", "-.listFinancialRows", "tx.financialEntry", "financialEntry.findMany", "financial_entries", "PARAMETRO(tx)", "×1"),
    "B-LEG-M13-01 01a: listFinancialRows recebe exclusivamente o tx do callback de withTenantRls e, na vista paga, lê a data real de pagamento em financial_entries pelo title_id; a consulta repete tenant_id e o escopo já foi fechado no mesmo tx. Provado em tests/b-leg-m13-01-financial-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS. Registrado também em tests/fixtures/census-contracts/t13/changes/b-leg-m13-01-financial-report-t13.json.",
  ],
  [
    k("L1", "src/modules/reports/report.repository.ts", "-.listFinancialRows", "tx.financialEntry", "financialEntry.findMany.where.title", "financial_titles", "PARAMETRO(tx)", "×1"),
    "B-LEG-M13-01 01a: a relação title da leitura da data de pagamento restringe explicitamente financial_titles ao tenant_id do ator, dentro do tx de withTenantRls. Provado em tests/b-leg-m13-01-financial-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS. Registrado também em tests/fixtures/census-contracts/t13/changes/b-leg-m13-01-financial-report-t13.json.",
  ],
  [
    k("L1", "src/modules/reports/report.repository.ts", "-.listFinancialRows", "tx.financialTitle", "financialTitle.findMany", "financial_titles", "PARAMETRO(tx)", "×2"),
    "B-LEG-M13-01 01a: listFinancialRows executa no tx de withTenantRls as duas leituras paginadas da mesma especificação financeira — ids ordenados e projeção completa — ambas com tenant_id e o escopo UOP/delegacia fail-closed. Provado em tests/b-leg-m13-01-financial-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS. Registrado também em tests/fixtures/census-contracts/t13/changes/b-leg-m13-01-financial-report-t13.json.",
  ],
  [k("L1", "src/modules/registry/geographic-codes/geographic-catalog-platform.writer.ts", "-.ensureGlobalGeographicCatalog", "tx", "RAW-SQL($executeRaw)", "geographic_codes", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "B-LEG-M12-01b-G0 (E-GLOBAL.2 item 3): escritor de plataforma do catálogo global, sem GUC de organização, E-GLOBAL: INSERT de linha global com ON CONFLICT … DO NOTHING; nunca UPDATE. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-g0-global-catalog-t13.json."],
  [k("L1", "src/modules/registry/geographic-codes/geographic-catalog-platform.writer.ts", "-.ensureGlobalGeographicCatalog", "tx", "RAW-SQL($queryRaw)", "geographic_codes", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "B-LEG-M12-01b-G0 (E-GLOBAL.2 item 3): escritor de plataforma do catálogo global, sem GUC de organização, E-GLOBAL: relê a linha global para falhar fechado na divergência de nome/UF. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-g0-global-catalog-t13.json."],
  [k("L1", "src/modules/registry/geographic-codes/geographic-catalog-platform.writer.ts", "-.ensureGlobalGeographicCatalog", "tx", "RAW-SQL($queryRaw) OPACO", "?", "$TRANSACTION-SEM-SETTER-PROVADO", "×1"), "B-LEG-M12-01b-G0 (E-GLOBAL.2 item 3): escritor de plataforma do catálogo global, sem GUC de organização, E-GLOBAL: a 1ª instrução lê só current_setting('app.current_tenant_id', true) e recusa se houver organização; não acessa tabela. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-g0-global-catalog-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m01-projection.import.ts", "-.createM01ProcessTx", "tx.impoundProcess", "impoundProcess.create", "impound_processes", "PARAMETRO(tx)", "×1"), "B-LEG-M14-14 (projetor M01, CA-01/CA-07/CA-08): createM01ProcessTx recebe o tx do callback de withTenantRls(client, tenantId) de applyLegacyM01Projection, cujo setter do GUC da organização é a 1ª instrução; a cerca lockAndAssertLegacyImportLease roda antes no mesmo tx e o create grava tenant_id do ator e o snapshot do regime do perfil lido no mesmo tx; processo em genesis. Provado em tests/legacy-m01-projection-db.test.ts (T-05, T-07 sob papel NOSUPERUSER NOBYPASSRLS, T-08). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m14-projetor-m01-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m01-projection.import.ts", "-.applySlice", "tx.jurisdictionProfile", "jurisdictionProfile.findFirst", "jurisdiction_profiles", "PARAMETRO(tx)", "×1"), "B-LEG-M14-14 (projetor M01, CA-01/CA-07/CA-08): applySlice recebe o tx do callback de withTenantRls(client, tenantId) de applyLegacyM01Projection, cujo setter do GUC da organização é a 1ª instrução; a cerca lockAndAssertLegacyImportLease roda antes no mesmo tx e a leitura do perfil filtra tenant_id e id do de-para do pátio; perfil de outra organização não é visto e vira espera. Provado em tests/legacy-m01-projection-db.test.ts (T-07). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m14-projetor-m01-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m01-projection.import.ts", "-.applySlice", "tx.jurisdictionProfile", "jurisdictionProfile.findFirst.include.daily_service_catalog", "service_catalog", "PARAMETRO(tx)", "×1"), "B-LEG-M14-14 (projetor M01, CA-01/CA-07/CA-08): applySlice recebe o tx do callback de withTenantRls(client, tenantId) de applyLegacyM01Projection, cujo setter do GUC da organização é a 1ª instrução; a cerca lockAndAssertLegacyImportLease roda antes no mesmo tx e o include só lê free_allowance e quantity_cap do catálogo de diária do próprio perfil, para o snapshot do regime. Provado em tests/legacy-m01-projection-db.test.ts (T-05). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m14-projetor-m01-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m01-projection.import.ts", "-.createM01ProcessTx", "tx.legacyRecordMap", "legacyRecordMap.create", "legacy_record_maps", "PARAMETRO(tx)", "×1"), "B-LEG-M14-14 (projetor M01, CA-01/CA-07/CA-08): createM01ProcessTx recebe o tx do callback de withTenantRls(client, tenantId) de applyLegacyM01Projection, cujo setter do GUC da organização é a 1ª instrução; a cerca lockAndAssertLegacyImportLease roda antes no mesmo tx e o mapa veiculos→ImpoundProcess é gravado com tenant_id do ator, depois do processo, na mesma fatia atômica. Provado em tests/legacy-m01-projection-db.test.ts (T-01, T-07, T-08). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m14-projetor-m01-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/m01-projection.import.ts", "-.applySlice", "tx.legacyRecordMap", "legacyRecordMap.findMany", "legacy_record_maps", "PARAMETRO(tx)", "×1"), "B-LEG-M14-14 (projetor M01, CA-01/CA-07/CA-08): applySlice recebe o tx do callback de withTenantRls(client, tenantId) de applyLegacyM01Projection, cujo setter do GUC da organização é a 1ª instrução; a cerca lockAndAssertLegacyImportLease roda antes no mesmo tx e a leitura D8 filtra tenant_id explícito, sistema, tabela veiculos, alvo ImpoundProcess e as source_key da fatia; a M-07 (filtro removido + GUC de B) fica vermelha em T-07. Provado em tests/legacy-m01-projection-db.test.ts (T-01, T-07). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m14-projetor-m01-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/geographic.import.ts", "-.persistLegacyGeographicProjection", "tx.geographicCode", "geographicCode.create", "geographic_codes", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01b: cria somente código atendido com tenant_id recebido da fronteira autenticada; o tx é o da transação única de projectGeographicCatalog, depois de setTenantRlsContext. T-DB-03/T-DB-09 provam isolamento sob papel NOSUPERUSER NOBYPASSRLS. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-geographic-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/geographic.import.ts", "-.persistLegacyGeographicProjection", "tx.geographicCode", "geographicCode.findFirst", "geographic_codes", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01b: procura código atendido somente com tenant_id da organização autenticada antes de criar ou atualizar; globais são resolvidos separadamente por tenant_id IS NULL. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-geographic-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/geographic.import.ts", "-.persistLegacyGeographicProjection", "tx.geographicCode", "geographicCode.update", "geographic_codes", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01b: atualiza somente o id encontrado pelo predicado tenant_id da organização autenticada, na mesma transação cercada por RLS. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-geographic-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/geographic.import.ts", "-.persistLegacyGeographicProjection", "tx.historicalRecord", "historicalRecord.create", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01b: cria acervo geográfico somente com tenant_id da organização autenticada, dentro da mesma transação da projeção. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-geographic-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/geographic.import.ts", "-.persistLegacyGeographicProjection", "tx.historicalRecord", "historicalRecord.findUnique", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01b: confere replay pela chave natural que inclui tenant_id da organização autenticada antes da criação imutável. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-geographic-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/geographic.import.ts", "-.persistLegacyGeographicProjection", "tx.legacyImportIssue", "legacyImportIssue.upsert", "legacy_import_issues", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01b: grava pendência com tenant_id e import_batch_id da organização autenticada na transação única. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-geographic-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/geographic.import.ts", "-.persistLegacyGeographicProjection", "tx.legacyRecordMap", "legacyRecordMap.upsert", "legacy_record_maps", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01b: grava de-para pela chave natural que inclui tenant_id da organização autenticada e alvo já resolvido na transação. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-geographic-t13.json."],
  [k("L1", "src/modules/legacy-import/importers/geographic.import.ts", "-.resolveGlobalCodes", "tx", "RAW-SQL($queryRaw)", "geographic_codes", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01b: lê somente catálogo global por tenant_id IS NULL e kind/code/version no tx tenant-scoped; nunca cria ou altera linha global. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-leg-m12-01b-geographic-t13.json."],
  // B-GRV-PATIO-CONTA-ALHEIA: as 5 chaves da conferência da conta do pátio, geradas da saída do gerador no head do bloco; o mesmo
  // conjunto do change-file b-grv-patio-conta-alheia-t13.json.
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.checkAccountLink", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"), "B-GRV-PATIO-CONTA-ALHEIA: trava a linha da pessoa (`FOR SHARE`) antes de reler as concessões no mesmo `tx` (molde de `charge.process-access.ts`). Corre no `tx` do `withTenantRls` aberto por createYard/updateYard de RlsPrismaYardRepository (via withAccountCheck), cujo setter do GUC da organização é a 1ª instrução, e repete `tenant_id` no WHERE. Provado em tests/b-grv-patio-conta-alheia-db.test.ts (T-PC-06)."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.checkAccountLink", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "B-GRV-PATIO-CONTA-ALHEIA: lê os pátios que já usam a conta, para decidir se ela serve ao alcance da pessoa e pedir a confirmação. Corre no `tx` do `withTenantRls` aberto por createYard/updateYard de RlsPrismaYardRepository (via withAccountCheck), cujo setter do GUC da organização é a 1ª instrução, e repete `tenant_id` no WHERE. Provado em tests/b-grv-patio-conta-alheia-db.test.ts (T-PC-01, T-PC-03)."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.lockAccountTarget", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "B-GRV-PATIO-CONTA-ALHEIA: trava o pátio editado (`FOR NO KEY UPDATE`) e lê a conta atual. Corre no `tx` do `withTenantRls` aberto por createYard/updateYard de RlsPrismaYardRepository (via withAccountCheck), cujo setter do GUC da organização é a 1ª instrução, e repete `tenant_id` no WHERE. Provado em tests/b-grv-patio-conta-alheia-db.test.ts (T-PC-06, T-PC-08)."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.recordAccountChange", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×1"), "B-GRV-PATIO-CONTA-ALHEIA: grava o registro da troca com o `tenant_id` da operação, junto da gravação do pátio. Corre no `tx` do `withTenantRls` aberto por createYard/updateYard de RlsPrismaYardRepository (via withAccountCheck), cujo setter do GUC da organização é a 1ª instrução, e repete `tenant_id` no WHERE. Provado em tests/b-grv-patio-conta-alheia-db.test.ts (T-PC-04)."],
  // B-SEG-2FA-PASSE: as 3 chaves novas do fechamento das falhas do 2º fator, geradas da saída do gerador no head do bloco; o
  // mesmo conjunto do change-file b-seg-2fa-passe-t13.json.
  [k("L1", "src/modules/auth/repositories/account-security.repository.ts", "-.readEnrollmentRow", "tx.mfaEnrollment", "mfaEnrollment.findUnique", "mfa_enrollments", "PARAMETRO(tx)", "×1"), "B-SEG-2FA-PASSE (F3): readEnrollmentRow lê a matrícula do par (pk tenant_id+user_id) DENTRO da transação de runVerifyLoginChallengeAttempt, depois de setTenantRlsContext e da advisory lock account_security:<tenant>:<user>:mfa; é a MESMA linha que a conferência do código e o incremento do erro precisam ver atomicamente, para N pedidos paralelos não lerem locked_until solto. Provado em tests/b-leg-m11-05f-login-second-factor-db.test.ts (T-D4a, T-D4d). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-seg-2fa-passe-t13.json."],
  [k("L1", "src/modules/auth/repositories/account-security.repository.ts", "-.registerMfaFailureInTx", "tx", "RAW-SQL($queryRaw)", "mfa_enrollments", "PARAMETRO(tx)", "×1"), "B-SEG-2FA-PASSE (F3): registerMfaFailureInTx incrementa failed_attempts e arma locked_until (~+15 min) num ÚNICO UPDATE atômico (WHERE tenant_id+user_id AND status='active', RETURNING failed_attempts/locked_until), no tx de runVerifyLoginChallengeAttempt; devolve em vez de lançar para o incremento COMITAR antes de o chamador converter em AccountSecurityError (lançar dentro do tx desfaria o próprio incremento). Provado em tests/b-leg-m11-05f-login-second-factor-db.test.ts (T-D4a, T-D1b, T-D4d). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-seg-2fa-passe-t13.json."],
  [k("L1", "src/modules/auth/repositories/mfa-login-challenge-revocation.ts", "-.revokeOpenLoginChallenges", "tx.mfaLoginChallenge", "mfaLoginChallenge.updateMany", "mfa_login_challenges", "PARAMETRO(tx)", "×1"), "B-SEG-2FA-PASSE (F2): revokeOpenLoginChallenges marca revoked_at em todos os desafios abertos do par (WHERE consumed_at null AND revoked_at null), depois de setTenantRlsContext(tx, tenantId) e das travas account_security:<tenant>:<user>:mfa e :mfa-login na ordem fixa (serializa com replaceLoginChallenge e savePendingEnrollment). Chamado pelas 4 portas de senha na MESMA transação; um passe emitido antes da troca/redefinição vira invalid_or_expired_challenge. Provado em tests/users-acesso-seg-troca-senha-db.test.ts (S7·d) sob papel NOSUPERUSER NOBYPASSRLS. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-seg-2fa-passe-t13.json."],
  [
    k("L1", "src/modules/tow-drivers/tow-driver.service.ts", "-.check", "tx.yard", "yard.findFirst", "yards", "PARAMETRO(tx)", "×1"),
    "D-DONO-2512-CINCO-RESPOSTAS, item 1 (autorização do dono, 2026-12-25, só para esta chave; B-CADASTROS-COMPLETOS F7): a conferência de pátio do guincheiro recebe o tx de quem grava (PATCH com a linha travada) ou abre withTenantRls(prisma, tenantId); o findFirst só lê o id do pátio, filtrado por tenant_id e id. Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-cadastros-completos-f7-t13.json.",
  ],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.applyRecords", "tx", "RAW-SQL($executeRaw)", "cheques", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.applyRecords roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `cheques` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.applyRecords", "tx", "RAW-SQL($executeRaw)", "financial_entries", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.applyRecords roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_entries` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.applyRecords", "tx", "RAW-SQL($executeRaw)", "financial_titles", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.applyRecords roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_titles` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.lockBatch", "tx", "RAW-SQL($queryRaw)", "financial_yard_stamp_batches", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.lockBatch roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_yard_stamp_batches` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.lockBatch", "tx.financialYardStampBatch", "financialYardStampBatch.findFirst", "financial_yard_stamp_batches", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.lockBatch roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_yard_stamp_batches` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.lockBatch", "tx.financialYardStampItem", "financialYardStampItem.findMany", "financial_yard_stamp_items", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.lockBatch roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_yard_stamp_items` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.lockFamilyRecords", "tx", "RAW-SQL($executeRaw)", "cheques", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.lockFamilyRecords roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `cheques` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.lockFamilyRecords", "tx", "RAW-SQL($executeRaw)", "financial_entries", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.lockFamilyRecords roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_entries` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.lockFamilyRecords", "tx", "RAW-SQL($executeRaw)", "financial_titles", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.lockFamilyRecords roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_titles` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.setBatchApplied", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.setBatchApplied roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `audit_logs` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.setBatchApplied", "tx.financialYardStampBatch", "financialYardStampBatch.updateMany", "financial_yard_stamp_batches", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.setBatchApplied roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_yard_stamp_batches` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.setBatchUndone", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.setBatchUndone roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `audit_logs` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.setBatchUndone", "tx.financialYardStampBatch", "financialYardStampBatch.updateMany", "financial_yard_stamp_batches", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.setBatchUndone roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_yard_stamp_batches` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.undoRecords", "tx", "RAW-SQL($executeRaw)", "cheques", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.undoRecords roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `cheques` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.undoRecords", "tx", "RAW-SQL($executeRaw)", "financial_entries", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.undoRecords roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_entries` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.undoRecords", "tx", "RAW-SQL($executeRaw)", "financial_titles", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.undoRecords roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_titles` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.updateItemsStatus", "tx.financialYardStampItem", "financialYardStampItem.updateMany", "financial_yard_stamp_items", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.updateItemsStatus roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_yard_stamp_items` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.usedAfter", "tx", "RAW-SQL($queryRaw)", "cheques", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.usedAfter roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `cheques` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.usedAfter", "tx", "RAW-SQL($queryRaw)", "financial_entries", "PARAMETRO(tx)", "×2"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.usedAfter roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_entries` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.ts", "FinancialYardStampPrismaRepository.usedAfter", "tx", "RAW-SQL($queryRaw)", "financial_title_changes", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampPrismaRepository.usedAfter roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_title_changes` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.chequeSettlementFamilies", "tx", "RAW-SQL($queryRaw)", "cheques", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.chequeSettlementFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `cheques` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.chequeSettlementFamilies", "tx", "RAW-SQL($queryRaw)", "financial_titles", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.chequeSettlementFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_titles` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.manualSettlementFamilies", "tx", "RAW-SQL($queryRaw)", "custody_events", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.manualSettlementFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `custody_events` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.manualSettlementFamilies", "tx", "RAW-SQL($queryRaw)", "financial_titles", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.manualSettlementFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_titles` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.manualSettlementFamilies", "tx", "RAW-SQL($queryRaw)", "impound_manual_settlements", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.manualSettlementFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `impound_manual_settlements` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.manualSettlementFamilies", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.manualSettlementFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `impound_processes` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.propagationByTitle", "tx", "RAW-SQL($queryRaw)", "cheques", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.propagationByTitle roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `cheques` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.propagationByTitle", "tx", "RAW-SQL($queryRaw)", "financial_entries", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.propagationByTitle roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_entries` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.propagationByTitle", "tx", "RAW-SQL($queryRaw)", "financial_titles", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.propagationByTitle roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_titles` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.reversalFamilies", "tx", "RAW-SQL($queryRaw)", "financial_entries", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.reversalFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_entries` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.reversalFamilies", "tx", "RAW-SQL($queryRaw)", "financial_titles", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.reversalFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_titles` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.workOrderTitleFamilies", "tx", "RAW-SQL($queryRaw)", "financial_titles", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.workOrderTitleFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_titles` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.workOrderTitleFamilies", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.workOrderTitleFamilies roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `impound_processes` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.yardsOfAccount", "tx", "RAW-SQL($queryRaw)", "financial_account_yards", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.yardsOfAccount roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_account_yards` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.evidence.ts", "-.yardsOfAccount", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): -.yardsOfAccount roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `yards` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.service.ts", "FinancialYardStampService.exclude", "tx.financialYardStampItem", "financialYardStampItem.updateMany", "financial_yard_stamp_items", "PARAMETRO(tx de callback de withBudget)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampService.exclude roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_yard_stamp_items` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.service.ts", "FinancialYardStampService.listPending", "tx", "RAW-SQL($queryRaw)", "cheques", "PARAMETRO(tx de callback de withBudget)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampService.listPending roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `cheques` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.service.ts", "FinancialYardStampService.listPending", "tx", "RAW-SQL($queryRaw)", "financial_entries", "PARAMETRO(tx de callback de withBudget)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampService.listPending roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_entries` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.service.ts", "FinancialYardStampService.listPending", "tx", "RAW-SQL($queryRaw)", "financial_titles", "PARAMETRO(tx de callback de withBudget)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampService.listPending roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_titles` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.service.ts", "FinancialYardStampService.recordTitleHistory", "tx.financialTitleChange", "financialTitleChange.create", "financial_title_changes", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampService.recordTitleHistory roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_title_changes` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.service.ts", "FinancialYardStampService.unlinkedAccounts", "tx", "RAW-SQL($queryRaw)", "cheques", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampService.unlinkedAccounts roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `cheques` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [k("L1", "src/modules/financial-yard-stamps/financial-yard-stamp.service.ts", "FinancialYardStampService.unlinkedAccounts", "tx", "RAW-SQL($queryRaw)", "financial_entries", "PARAMETRO(tx)", "×1"), "B-SEG-FINANCEIRO-CARIMBO (F1): FinancialYardStampService.unlinkedAccounts roda no `tx` do callback de withTenantRls (o GUC da organização é a 1ª instrução) e repete `tenant_id`; `financial_entries` tem FORCE ROW LEVEL SECURITY. Provado em tests/b-seg-financeiro-carimbo-db.test.ts sob papel NOSUPERUSER NOBYPASSRLS."],
  [
    k("L1", "src/modules/release/release-legacy-billed-period.ts", "-.readLegacyPaidOnTx", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"),
    "D-DONO-2512-T13-PAGOU-DIARIA (autorização do dono, 2026-12-25, só para esta chave; B-PAGOU-PARA-DIARIA F2): a leitura da data de pagamento do sistema antigo saiu de readReviewTx (chave retirada de NOVAS_APOS_CONVERSAO) para esta função única, que recebe o tx de quem já definiu o contexto da organização e repete tenant_id em cada tabela. Provado em tests/b-pagou-para-diaria-legado-db.test.ts (T-08, sob papel NOSUPERUSER NOBYPASSRLS). Chave registrada também em tests/fixtures/census-contracts/t13/changes/b-pagou-para-diaria-legado-t13.json.",
  ],
  // Trem 03 de 26/12 (D-DONO-2612-ACESSOS-BANCO-62-E-DELEGACAO): o mesmo conjunto do change-file trem-03-2612-t13.json.
  // A conta do pátio passa de ×1 para ×2 (a retirada também trava a conta atual).
  [k("L1", "src/modules/core-saas/services/grant-group-guard.ts", "-.endGrant", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"), "P-VOTOS-2512-39: trava só a linha da própria organização em `tenants` (`FOR NO KEY UPDATE`) antes de contar administradores, para duas quedas simultâneas não zerarem a organização. Sai opaca porque `tenants` não tem RLS. O id da organização é parâmetro da consulta. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X11 e X12)."],
  [k("L1", "src/modules/core-saas/services/tenant-admin-guard.ts", "-.isLastActiveTenantAdmin", "tx", "RAW-SQL($queryRaw)", "roles", "PARAMETRO(tx)", "×1"), "P-VOTOS-2512-39: lê o papel de administrador na contagem, ligado à atribuição da própria organização. Corre no `tx` de quem encerra a concessão, que já fixou a organização, e repete `tenant_id` no filtro. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X11 e X12)."],
  [k("L1", "src/modules/core-saas/services/tenant-admin-guard.ts", "-.isLastActiveTenantAdmin", "tx", "RAW-SQL($queryRaw)", "user_role_assignments", "PARAMETRO(tx)", "×1"), "P-VOTOS-2512-39: lê as atribuições de papel para saber se resta outro administrador. Corre no `tx` de quem encerra a concessão, que já fixou a organização, e repete `tenant_id` no filtro. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X11 e X12)."],
  [k("L1", "src/modules/core-saas/services/tenant-admin-guard.ts", "-.isLastActiveTenantAdmin", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"), "P-VOTOS-2512-39: conta os usuários ativos que são administradores. Corre no `tx` de quem encerra a concessão, que já fixou a organização, e repete `tenant_id` no filtro. Provado em tests/bapporg2sc_grant-guard-db.test.ts (X11 e X12)."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.checkAccountLink", "tx", "RAW-SQL($queryRaw)", "financial_accounts", "PARAMETRO(tx)", "×2"), "B-GRV-PATIO-CONTA-ALHEIA e B-CADASTROS-COMPLETOS F16: trava (`FOR NO KEY UPDATE`) a conta escolhida e, na retirada, a conta atual do pátio, para não correr com a abertura do caixa. Corre no `tx` do `withTenantRls` aberto por createYard/updateYard de RlsPrismaYardRepository, cujo setter do GUC da organização é a 1ª instrução, e repete `tenant_id` no filtro. Provado em tests/b-cadsem-patio-conta-guarda-db.test.ts."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.checkAccountLink", "tx.financialCashSession", "financialCashSession.findFirst", "financial_cash_sessions", "PARAMETRO(tx)", "×1"), "B-CADASTROS-COMPLETOS F16: ao retirar a conta do pátio, lê só o id de um caixa aberto daquele pátio e conta; havendo, recusa. Corre no `tx` do `withTenantRls` aberto por createYard/updateYard de RlsPrismaYardRepository, cujo setter do GUC da organização é a 1ª instrução, e repete `tenant_id` no filtro. Provado em tests/b-cadsem-patio-conta-guarda-db.test.ts."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.checkAccountLink", "tx.financialEntry", "financialEntry.findFirst", "financial_entries", "PARAMETRO(tx)", "×1"), "B-CADASTROS-COMPLETOS F16: ao retirar a conta do pátio, lê só o id de uma liquidação daquele pátio e conta; havendo, recusa. Corre no `tx` do `withTenantRls` aberto por createYard/updateYard de RlsPrismaYardRepository, cujo setter do GUC da organização é a 1ª instrução, e repete `tenant_id` no filtro. Provado em tests/b-cadsem-patio-conta-guarda-db.test.ts."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.checkAccountLink", "tx.processCharge", "processCharge.findFirst", "process_charges", "PARAMETRO(tx)", "×1"), "B-CADASTROS-COMPLETOS F16: ao retirar a conta do pátio, lê só o id de uma cobrança aberta do pátio; havendo, recusa. Corre no `tx` do `withTenantRls` aberto por createYard/updateYard de RlsPrismaYardRepository, cujo setter do GUC da organização é a 1ª instrução, e repete `tenant_id` no filtro. Provado em tests/b-cadsem-patio-conta-guarda-db.test.ts."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.checkAccountLink", "tx.processCharge", "processCharge.findFirst.where.process", "impound_processes", "PARAMETRO(tx)", "×1"), "B-CADASTROS-COMPLETOS F16: ao retirar a conta do pátio, a mesma busca de cobrança aberta filtra o pátio pelo processo. Corre no `tx` do `withTenantRls` aberto por createYard/updateYard de RlsPrismaYardRepository, cujo setter do GUC da organização é a 1ª instrução, e repete `tenant_id` no filtro. Provado em tests/b-cadsem-patio-conta-guarda-db.test.ts."],
  [k("L2", "src/modules/charging/charge-prisma.repository.ts", "new PrismaYardRepository(this.client)", "INJETADO-TRANSITIVO:SUSPEITO-ACIMA(src/modules/charging/charge.accrual.service.ts:new PrismaChargeRepository(client) PARAMETRO(client))", "×1"), "B-LEG-M03-08b: no estorno de saída indevida, o repositório de pátio recebe o mesmo cliente da transação do estorno e ocupa a vaga já travada, com `tenant_id` no filtro. Provado em tests/b-leg-m03-08a-reversal-db.test.ts."],
  [k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.upsertLegacyM02RecordYardLink", "tx.historicalLink", "historicalLink.upsert", "historical_links", "PARAMETRO(tx)", "×1"), "B-LEG-M02-15b (contadores de fotos): grava o vínculo do registro antigo com o pátio do processo de destino; repetir não duplica. Corre no `tx` do `withTenantRls`, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m02-15b-fix-placement-db.test.ts."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.resolveCounterOwner", "tx.historicalRecord", "historicalRecord.findFirst", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M02-15b (contadores de fotos): confere, só pelo id, que o registro histórico dono do contador é da própria organização. Corre no `tx` do `withTenantRls`, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m02-15b-fix-placement-db.test.ts."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.resolveCounterOwner", "tx.impoundProcess", "impoundProcess.findFirst", "impound_processes", "PARAMETRO(tx)", "×1"), "B-LEG-M02-15b (contadores de fotos): confere, só pelo id, que o processo dono do contador é da própria organização. Corre no `tx` do `withTenantRls`, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m02-15b-fix-placement-db.test.ts."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertLegacyM02MediaCounters", "tx.legacyImportIssue", "legacyImportIssue.upsert", "legacy_import_issues", "PARAMETRO(tx)", "×2"), "B-LEG-M02-15b (contadores de fotos): abre a pendência de contador sem dono e a de dono divergente; repetir não duplica. Corre no `tx` do `withTenantRls`, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m02-15b-fix-placement-db.test.ts."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertLegacyM02MediaCounters", "tx.legacyM02MediaCounter", "legacyM02MediaCounter.create", "legacy_m02_media_counters", "PARAMETRO(tx)", "×1"), "B-LEG-M02-15b (contadores de fotos): grava a contagem de fotos declarada e a achada. Corre no `tx` do `withTenantRls`, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m02-15b-fix-placement-db.test.ts."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertLegacyM02MediaCounters", "tx.legacyM02MediaCounter", "legacyM02MediaCounter.findFirst", "legacy_m02_media_counters", "PARAMETRO(tx)", "×1"), "B-LEG-M02-15b (contadores de fotos): procura o contador da mesma origem, para repetir a carga sem duplicar. Corre no `tx` do `withTenantRls`, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m02-15b-fix-placement-db.test.ts."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertLegacyM02MediaCounters", "tx.legacyM02MediaCounter", "legacyM02MediaCounter.update", "legacy_m02_media_counters", "PARAMETRO(tx)", "×1"), "B-LEG-M02-15b (contadores de fotos): atualiza a contagem quando a mesma origem é lida de novo. Corre no `tx` do `withTenantRls`, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m02-15b-fix-placement-db.test.ts."],
  [k("L2", "src/modules/support/faq/faq-prisma.repository.ts", "new PrismaFaqRepository(tx)", "PARAMETRO(tx)", "×1"), "B-CADASTROS-COMPLETOS F24: a conferência do tópico repetido e a gravação do item correm no mesmo `tx`, sob a trava do tópico. Item da organização abre `withTenantRls`; item global não tem organização e segue a regra de sempre da tabela."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.persistM05PresentationTx", "tx.impoundPresentation", "impoundPresentation.create", "impound_presentations", "PARAMETRO(tx)", "×1"), "B-LEG-M05-08b: grava a apresentação antiga com a origem do legado, no processo já achado dentro da organização. Corre no `tx` do `withTenantRls` da carga, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m05-08b-presentation-import-db.test.ts."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.putM05PresentationIssueTx", "tx.legacyImportIssue", "legacyImportIssue.upsert", "legacy_import_issues", "PARAMETRO(tx)", "×1"), "B-LEG-M05-08b: abre a pendência da linha antiga que ficou em espera; repetir não muda nada. Corre no `tx` do `withTenantRls` da carga, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m05-08b-presentation-import-db.test.ts."],
  [k("L1", "src/modules/legacy-import/reconciliation-prisma.repository.ts", "-.saveLegacyReconciliationTx", "tx.legacyImportBatch", "legacyImportBatch.findFirst", "legacy_import_batches", "PARAMETRO(tx)", "×1"), "B-LEG-M05-08b: lê só o id do lote, para conferir que é da organização. Código que já existia em `save`, extraído para rodar na mesma transação da carga. Corre no `tx` do `withTenantRls` da carga, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m05-08b-presentation-import-db.test.ts."],
  [k("L1", "src/modules/legacy-import/reconciliation-prisma.repository.ts", "-.saveLegacyReconciliationTx", "tx.legacyReconciliationResult", "legacyReconciliationResult.upsert", "legacy_reconciliation_results", "PARAMETRO(tx)", "×1"), "B-LEG-M05-08b: grava o resultado da conferência do lote. Código que já existia em `save`, extraído para rodar na mesma transação da carga. Corre no `tx` do `withTenantRls` da carga, que já fixou a organização, e repete `tenant_id` no filtro ou na linha gravada. Provado em tests/b-leg-m05-08b-presentation-import-db.test.ts."],
  [k("L1", "src/modules/legacy-import/importers/m03-physical-record.ts", "-.completeM03Record", "tx", "RAW-SQL($queryRaw)", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: trava a linha do acervo antes de completar os campos que faltavam. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/importers/m03-physical-record.ts", "-.completeM03Record", "tx.historicalLink", "historicalLink.findMany", "historical_links", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: confere se o registro já está ligado a outro pátio. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/importers/m03-physical-record.ts", "-.completeM03Record", "tx.historicalLink", "historicalLink.upsert", "historical_links", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: grava o vínculo do registro com o pátio; repetir não duplica. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/importers/m03-physical-record.ts", "-.completeM03Record", "tx.historicalRecord", "historicalRecord.findUniqueOrThrow", "historical_records", "PARAMETRO(tx)", "×2"), "B-LEG-M03-11: relê a linha travada e a já completada. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/importers/m03-physical-record.ts", "-.completeM03Record", "tx.historicalRecord", "historicalRecord.updateMany", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: completa a linha só se o conteúdo ainda for o lido (confere o resumo). Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/importers/m03-physical-record.ts", "-.completeM03Record", "tx.legacyImportBatch", "legacyImportBatch.findFirst", "legacy_import_batches", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: confere se a linha veio da mesma cópia do sistema antigo. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.requireLockedLegacyImportBatch", "tx", "RAW-SQL($queryRaw)", "legacy_import_batches", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: trava o lote durante a gravação. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.requireLockedLegacyImportBatch", "tx.legacyImportBatch", "legacyImportBatch.findFirst", "legacy_import_batches", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: lê o lote travado. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.persistLegacyTableRows", "tx.historicalLink", "historicalLink.createMany", "historical_links", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: grava os vínculos com o pátio das linhas novas. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.persistLegacyTableRows", "tx.historicalRecord", "historicalRecord.createManyAndReturn", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: arquiva as linhas novas, pulando as que já existem. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.persistLegacyTableRows", "tx.historicalRecord", "historicalRecord.findMany", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: lê as linhas que já estavam no acervo. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.persistLegacyTableRows", "tx.historicalRecord", "historicalRecord.upsert", "historical_records", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: arquiva a linha; repetir não duplica. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.persistLegacyTableRows", "tx.legacyImportIssue", "legacyImportIssue.upsert", "legacy_import_issues", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: abre a pendência da linha; repetir não duplica. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.persistLegacyTableRows", "tx.legacyRecordMap", "legacyRecordMap.createMany", "legacy_record_maps", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: grava o de-para das linhas novas. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.persistLegacyTableRows", "tx.legacyRecordMap", "legacyRecordMap.upsert", "legacy_record_maps", "PARAMETRO(tx)", "×1"), "B-LEG-M03-11: grava o de-para da linha; repetir não duplica. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.projectM03Archive", "tx.legacyImportBatch", "legacyImportBatch.update", "legacy_import_batches", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"), "B-LEG-M03-11: atualiza os contadores do lote. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.projectM03Archive", "tx.legacyRecordMap", "legacyRecordMap.findMany", "legacy_record_maps", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"), "B-LEG-M03-11: acha o pátio de hoje pelo de-para do pátio antigo. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "PrismaLegacyImportRepository.projectM03Archive", "tx.yard", "yard.findFirst", "yards", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"), "B-LEG-M03-11: confere, só pelo id, que o pátio é da própria organização. Corre no `tx` da carga, com a organização já fixada, e repete `tenant_id` no filtro ou na linha gravada."],
  [k("L1", "src/modules/legacy-import/reconciliation-prisma.repository.ts", "-.saveLegacyReconciliationTx", "tx", "RAW-SQL($queryRaw)", "legacy_import_batches", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01: trava a linha do lote para duas conferências não gravarem juntas. Corre no `tx` que já fixou a organização e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-prisma.repository.ts", "-.saveLegacyReconciliationTx", "tx.legacyReconciliationResult", "legacyReconciliationResult.findFirst", "legacy_reconciliation_results", "PARAMETRO(tx)", "×1"), "B-LEG-M12-01: recusa hash divergente para a mesma organização, lote e versão da conferência. Corre no `tx` que já fixou a organização e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.listCashEvents", "tx.impoundManualSettlement", "impoundManualSettlement.findMany", "impound_manual_settlements", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê os recebimentos e estornos do período. Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.listCashEvents", "tx.impoundManualSettlement", "impoundManualSettlement.findMany.select.lines", "impound_manual_settlement_lines", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê os recebimentos e estornos do período (parte select.lines da mesma consulta). Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.listCashEvents", "tx.impoundManualSettlement", "impoundManualSettlement.findMany.select.lines.select.charge", "process_charges", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê os recebimentos e estornos do período (parte select.lines.select.charge da mesma consulta). Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.listCashEvents", "tx.impoundManualSettlement", "impoundManualSettlement.findMany.select.process", "impound_processes", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê os recebimentos e estornos do período (parte select.process da mesma consulta). Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.listCashEvents", "tx.impoundManualSettlement", "impoundManualSettlement.findMany.select.reversal", "impound_settlement_reversals", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê os recebimentos e estornos do período (parte select.reversal da mesma consulta). Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.listMonthlyDailies", "tx.processCharge", "processCharge.findMany", "process_charges", "PARAMETRO(tx)", "×2"), "B-LEG-M13-04: lê as diárias da competência e os ajustes delas. Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.listVehicleCharges", "tx.processCharge", "processCharge.findMany", "process_charges", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê as cobranças dos veículos do período. Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.listVehicleCharges", "tx.processCharge", "processCharge.findMany.select.process", "impound_processes", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê as cobranças dos veículos do período (parte select.process da mesma consulta). Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.settledProcesses", "tx.impoundManualSettlement", "impoundManualSettlement.findMany", "impound_manual_settlements", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê cobranças e recebimentos para saber quais processos estão quitados. Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.settledProcesses", "tx.impoundManualSettlement", "impoundManualSettlement.findMany.select.reversal", "impound_settlement_reversals", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê cobranças e recebimentos para saber quais processos estão quitados (parte select.reversal da mesma consulta). Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.settledProcesses", "tx.impoundManualSettlement", "impoundManualSettlement.findMany.where.reversal", "impound_settlement_reversals", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê cobranças e recebimentos para saber quais processos estão quitados (parte where.reversal da mesma consulta). Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/reports/billing/billing.repository.ts", "-.settledProcesses", "tx.processCharge", "processCharge.findMany", "process_charges", "PARAMETRO(tx)", "×1"), "B-LEG-M13-04: lê cobranças e recebimentos para saber quais processos estão quitados. Corre no `tx` do `withTenantRls`; o filtro nasce de billingChargeWhere, com `tenant_id` e o recorte de pátio do ator."],
  [k("L1", "src/modules/work-orders/work-order-prisma.repository.ts", "-.deriveTowKmOnCompletion", "tx", "RAW-SQL($executeRaw)", "work_orders", "PARAMETRO(tx)", "×1"), "B-LEG-M09-04: preenche o km até a entrega na conclusão da remoção, só quando ainda vazio e com os dois odômetros. Corre no `tx` da conclusão, com a organização já fixada, e repete `tenant_id` no filtro."],
  // Trem 04 de 26/12 (D-DONO-2612-ACESSOS-BANCO-62-E-DELEGACAO): o mesmo conjunto do change-file trem-04-2612-t13.json.
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.authorityCredential", "authorityCredential.findMany", "authority_credentials", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.authorityUnit", "authorityUnit.findMany", "authority_units", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.checklistRun", "checklistRun.findMany", "checklist_runs", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.fieldDispatchEvent", "fieldDispatchEvent.findMany", "field_dispatch_events", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.fieldDispatchEvent", "fieldDispatchEvent.findMany.select.dispatch", "field_dispatches", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.geographicCode", "geographicCode.findMany", "geographic_codes", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê o nome do município de destino, da própria organização ou do catálogo comum, para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.providerVehicle", "providerVehicle.findMany", "provider_vehicles", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.supplier", "supplier.findMany", "suppliers", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.towDriver", "towDriver.findMany", "tow_drivers", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.workOrder", "workOrder.findMany", "work_orders", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "-.readTargets", "tx.yard", "yard.findMany", "yards", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): lê, só pelos ids do de-para, os registros de destino para comparar com o arquivo antigo. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "PrismaLegacyM10ParityRepository.deleteLeaseSentinel", "tx", "RAW-SQL($executeRaw)", "legacy_import_tenant_leases", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): retira só a reserva que a própria conferência fez, pelo código dela. Corre no `tx` da conferência, com a organização já fixada, e repete `tenant_id` no filtro."],
  [k("L1", "src/modules/legacy-import/reconciliation-m10-parity-prisma.repository.ts", "PrismaLegacyM10ParityRepository.insertLeaseSentinel", "tx", "RAW-SQL($queryRaw)", "legacy_import_tenant_leases", "PARAMETRO(tx)", "×1"), "B-CONC-1005 (M10-05a): reserva a vez da organização para a conferência não correr junto com uma carga; se já houver reserva, não grava nada. Corre no `tx` da conferência, com a organização já fixada, e grava só a linha da própria organização."],
  [k("L1", "src/modules/legacy-import/importers/m06-legacy-sale.ts", "-.applyLegacySaleTx", "tx.auctionAttempt", "auctionAttempt.create", "auction_attempts", "PARAMETRO(tx)", "×1"), "B-LEG-M06-08: grava a venda que já existia no sistema antigo, uma por veículo leiloado, com origem de importação. Corre no `tx` da carga, com a organização já fixada, e grava `tenant_id` na linha."],
  [k("L2", "src/modules/legacy-import/importers/m06-legacy-sale.ts", "new PrismaImpoundRepository(tx)", "PARAMETRO(tx)", "×1"), "B-LEG-M06-08: usa o repositório da custódia no mesmo `tx` da carga, com a organização já fixada, para anotar a venda importada na cadeia uma única vez."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "-.manager", "tx.economicGroupManager", "economicGroupManager.findFirst", "economic_group_managers", "PARAMETRO(tx)", "×1"), "B-PROV-F1: confere se a identidade de quem pede é gestora ativa do grupo da organização. Corre no `tx` do `withTenantRls`, com a identidade fixada no mesmo `tx`."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "-.manager", "tx.economicGroupMember", "economicGroupMember.findMany", "economic_group_members", "PARAMETRO(tx)", "×1"), "B-PROV-F1: descobre o grupo da própria organização que está valendo hoje, para saber se quem pede é gestor do grupo. Corre no `tx` do `withTenantRls`, com `tenant_id` no filtro."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "ProviderStore.audit", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×1"), "B-PROV-F1: registra na auditoria a criação da conexão e a troca de credencial, sem o segredo. Corre no `tx` do `withTenantRls` e grava `tenant_id`."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "ProviderStore.create", "tx", "RAW-SQL($executeRaw)", "provider_connections", "PARAMETRO(tx de callback de run)", "×1"), "B-PROV-F1: cria o rascunho da conexão com o provedor. Corre no `tx` do `withTenantRls` e grava `tenant_id`."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "ProviderStore.list", "tx", "RAW-SQL($queryRaw)", "provider_connection_credentials", "PARAMETRO(tx de callback de run)", "×1"), "B-PROV-F1: lista as conexões da organização e só os 4 últimos dígitos das credenciais em uso. Corre no `tx` do `withTenantRls`, com `tenant_id` no filtro."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "ProviderStore.list", "tx", "RAW-SQL($queryRaw)", "provider_connections", "PARAMETRO(tx de callback de run)", "×1"), "B-PROV-F1: lista as conexões da organização e só os 4 últimos dígitos das credenciais em uso. Corre no `tx` do `withTenantRls`, com `tenant_id` no filtro."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "ProviderStore.rotate", "tx", "RAW-SQL($executeRaw)", "provider_connection_credentials", "PARAMETRO(tx de callback de run)", "×1"), "B-PROV-F1: encerra a credencial anterior quando uma nova é gravada. Corre no `tx` do `withTenantRls`, com `tenant_id` no filtro."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "ProviderStore.rotate", "tx", "RAW-SQL($queryRaw)", "provider_connection_credentials", "PARAMETRO(tx de callback de run)", "×2"), "B-PROV-F1: trava a conexão e a credencial em uso e grava a nova credencial cifrada. Corre no `tx` do `withTenantRls`, com `tenant_id` no filtro e na linha gravada."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "ProviderStore.rotate", "tx", "RAW-SQL($queryRaw)", "provider_connections", "PARAMETRO(tx de callback de run)", "×1"), "B-PROV-F1: trava a conexão e a credencial em uso e grava a nova credencial cifrada. Corre no `tx` do `withTenantRls`, com `tenant_id` no filtro e na linha gravada."],
  [k("L1", "src/modules/impound/impound.presentation-proof.ts", "-.requireStoredPresentationProofTx", "tx", "RAW-SQL($queryRaw)", "attachments", "PARAMETRO(tx)", "×1"), "Confere, na mesma transação do ato, que o comprovante guardado pertence à apresentação ou notificação da organização; só leitura com trava compartilhada."],
  // Trem A de 27/12: leituras autorizadas no evento trem-a-2712-t13.json.
  [k("L1", "src/modules/technician-performance/technician-performance-prisma.repository.ts", "PrismaTechnicianPerformanceRepository.candidates", "tx.workOrder", "workOrder.groupBy", "work_orders", "PARAMETRO(tx de callback de read)", "×1"), "B-SEG-USUARIO-ALVO B3a: agrupa candidatos a técnico nas OS, com tenant_id e recorte de leitura de pátio, em withTenantRls."],
  [k("L1", "src/modules/technician-performance/technician-performance-prisma.repository.ts", "PrismaTechnicianPerformanceRepository.getPerformance", "tx.workOrder", "workOrder.findMany", "work_orders", "PARAMETRO(tx de callback de read)", "×1"), "B-SEG-USUARIO-ALVO B3a: lê OS dos técnicos alcançáveis, com tenant_id e recorte de leitura de pátio, em withTenantRls."],
  // Trem B de 27/12: trocas de e-mail autorizadas no evento trem-b-2712-t13.json.
  [k("L1", "src/modules/auth/repositories/revalidated-requester.ts", "-.revalidateRequester", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"), "B-USUARIO-TROCA-EMAIL: revalidateRequester trava a linha do usuário-alvo com tenant_id e id no WHERE, no tx da troca."],
  [k("L1", "src/modules/auth/repositories/revalidated-requester.ts", "-.revalidateRequester", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"), "B-USUARIO-TROCA-EMAIL: revalidateRequester trava a linha da organização com tenants.id igual ao tenantId da troca; o gerador classifica a consulta como OPACO."],
  [k("L1", "src/modules/auth/repositories/revalidated-requester.ts", "-.revalidateRequester", "tx.user", "user.findFirst", "users", "PARAMETRO(tx)", "×2"), "B-USUARIO-TROCA-EMAIL: revalidateRequester lê alvo e solicitante com tenant_id e o id de cada usuário, no tx da troca."],
  [k("L1", "src/modules/auth/repositories/revalidated-requester.ts", "-.revalidateRequester", "tx.user", "user.findFirst.select.local_auth_credentials", "local_auth_credentials", "PARAMETRO(tx)", "×1"), "B-USUARIO-TROCA-EMAIL: revalidateRequester lê a senha provisória na credencial local do solicitante selecionado por tenant_id e id."],
  [k("L1", "src/modules/auth/repositories/revalidated-requester.ts", "-.revalidateRequester", "tx.user", "user.findFirst.select.permission_grants", "user_permission_grants", "PARAMETRO(tx)", "×2"), "B-USUARIO-TROCA-EMAIL: revalidateRequester lê concessões do alvo e negações do solicitante nos selects de usuário por tenant_id e id."],
  [k("L1", "src/modules/auth/repositories/revalidated-requester.ts", "-.revalidateRequester", "tx.user", "user.findFirst.select.role_assignments", "user_role_assignments", "PARAMETRO(tx)", "×2"), "B-USUARIO-TROCA-EMAIL: revalidateRequester lê as atribuições de papéis do alvo e do solicitante por tenant_id e id."],
  [k("L1", "src/modules/auth/repositories/revalidated-requester.ts", "-.revalidateRequester", "tx.user", "user.findFirst.select.role_assignments.select.role", "roles", "PARAMETRO(tx)", "×2"), "B-USUARIO-TROCA-EMAIL: revalidateRequester lê os papéis pelas atribuições do alvo e do solicitante nos selects de usuário por tenant_id e id."],
  [k("L1", "src/modules/auth/repositories/open-link-revocation.ts", "-.revokeOpenLinks", "tx.passwordRecoveryChallenge", "passwordRecoveryChallenge.updateMany", "password_recovery_challenges", "PARAMETRO(tx)", "×1"), "B-USUARIO-TROCA-EMAIL: revokeOpenLinks moveu de account-security.repository.ts e continua a revogar os desafios de recuperação da família por tenant_id e user_id, no tx com contexto de cada par; preserva a prova T-03 de tests/b-senha-convite-pessoa-db.test.ts."],
  [k("L1", "src/modules/auth/repositories/open-link-revocation.ts", "-.revokeOpenLinks", "tx.userInvitation", "userInvitation.updateMany", "user_invitations", "PARAMETRO(tx)", "×1"), "B-USUARIO-TROCA-EMAIL: revokeOpenLinks moveu de account-security.repository.ts e continua a revogar os convites abertos da família por tenant_id e user_id, no tx com contexto de cada par; preserva a prova T-03 de tests/b-senha-convite-pessoa-db.test.ts."],
  [k("L2", "src/modules/auth/repositories/revalidated-requester.ts", "new RoleRepository(tx)", "PARAMETRO(tx)", "×1"), "B-USUARIO-TROCA-EMAIL: RoleRepository usa o tx da revalidação para resolver os papéis do solicitante em resolveForActor com o tenantId da troca."],
  [k("L2", "src/modules/auth/repositories/revalidated-requester.ts", "new UserPermissionGrantRepository(tx)", "PARAMETRO(tx)", "×1"), "B-USUARIO-TROCA-EMAIL: UserPermissionGrantRepository usa o tx da revalidação para ler as concessões do solicitante por tenant_id e user_id em resolveForActor."],
  [k("L2", "src/modules/auth/repositories/revalidated-requester.ts", "new UserRoleRepository(tx)", "PARAMETRO(tx)", "×1"), "B-USUARIO-TROCA-EMAIL: UserRoleRepository usa o tx da revalidação para ler as atribuições do solicitante pelo tenantId da troca em resolveForActor."],
  // Trem D de 27/12: chaves autorizadas no evento trem-d-2712-t13.json.
  [k("L1", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "RlsUserAccessScopeRepository.read", "tx.userAccessScope", "userAccessScope.findMany", "user_access_scopes", "PARAMETRO(tx)", "×1"), "B3b: read resolve o alcance das pessoas em user_access_scopes com tenant_id na consulta ou no vínculo do papel, no executor do contexto da organização."],
  [k("L1", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "RlsUserAccessScopeRepository.read", "tx.user", "user.findMany", "users", "PARAMETRO(tx)", "×1"), "B3b: read resolve o alcance das pessoas em users com tenant_id na consulta ou no vínculo do papel, no executor do contexto da organização."],
  [k("L1", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "RlsUserAccessScopeRepository.read", "tx.yard", "yard.findMany", "yards", "PARAMETRO(tx)", "×1"), "B3b: read resolve o alcance das pessoas em yards com tenant_id na consulta ou no vínculo do papel, no executor do contexto da organização."],
  [k("L1", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "RlsUserAccessScopeRepository.read", "tx.userRoleAssignment", "userRoleAssignment.findMany", "user_role_assignments", "PARAMETRO(tx)", "×1"), "B3b: read resolve o alcance das pessoas em user_role_assignments com tenant_id na consulta ou no vínculo do papel, no executor do contexto da organização."],
  [k("L1", "src/modules/core-saas/repositories/user-access-scope.repository.ts", "RlsUserAccessScopeRepository.read", "tx.userRoleAssignment", "userRoleAssignment.findMany.where.role", "roles", "PARAMETRO(tx)", "×1"), "B3b: read resolve o alcance das pessoas em roles com tenant_id na consulta ou no vínculo do papel, no executor do contexto da organização."],
  [k("L1", "src/database/financial-period-lock.ts", "-.acquireScopedTransactionLock", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×2"), "N8-LOCKPRECO: adquire trava consultiva compartilhada ou exclusiva. A chave de preços inclui a organização."],
  [k("L1", "src/database/financial-period-lock.ts", "-.tryAcquireNamedLockExclusive", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"), "N9-FECHAMED: tenta adquirir a trava transacional mensal da organização."],
  [k("L1", "src/modules/subscription-billing/statements/statement.prisma-runtime.ts", "-.listUsageDaysInTx", "tx.tenantUsageDaily", "tenantUsageDaily.findMany", "tenant_usage_daily", "PARAMETRO(tx)", "×1"), "N9-FECHAMED: relê a medição diária por tenant_id e período no executor do fechamento."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.checkAccountLink", "tx.impoundPaymentIntent", "impoundPaymentIntent.findFirst", "impound_payment_intents", "PARAMETRO(tx)", "×1"), "N9-ONLCONTA: consulta impound_payment_intents com tenant_id na consulta ou na relação composta, no executor da organização."],
  [k("L1", "src/modules/yard/yard-prisma.repository.ts", "-.checkAccountLink", "tx.impoundPaymentIntent", "impoundPaymentIntent.findFirst.where.process", "impound_processes", "PARAMETRO(tx)", "×1"), "N9-ONLCONTA: consulta impound_processes com tenant_id na consulta ou na relação composta, no executor da organização."],
  [k("L1", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "-.findYardAccount", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "N9-ONLCONTA: consulta yards com tenant_id na consulta ou na relação composta, no executor da organização."],
  [k("L1", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "-.findYardAccount", "tx", "RAW-SQL($queryRaw)", "financial_accounts", "PARAMETRO(tx)", "×1"), "N9-ONLCONTA: consulta financial_accounts com tenant_id na consulta ou na relação composta, no executor da organização."],
  // Trem E de 27/12: acessos autorizados no evento trem-e-2712-t13.json.
  [k("L1", "src/modules/core-saas/access-scope/branch-resource-scope.ts", "-.canWriteBranchResourcesInTx", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"), "N7-RECF10TX: lê e trava o usuário da gravação por tenant_id e id."],
  [k("L1", "src/modules/fiscal/fiscal-manual-document-prisma.repository.ts", "-.lockProcess", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"), "N9-NOTAMAO1: lê e toma FOR SHARE; processo e pátio atual. Usa o tenant_id do contexto."],
  [k("L1", "src/modules/fiscal/fiscal-manual-document-prisma.repository.ts", "-.findRegistration", "tx.fiscalManualDocument", "fiscalManualDocument.findFirst", "fiscal_manual_documents", "PARAMETRO(tx)", "×1"), "N9-NOTAMAO1: lê replay por ator e ação. Usa o tenant_id do contexto."],
  [k("L1", "src/modules/fiscal/fiscal-manual-document-prisma.repository.ts", "-.assertNoDuplicate", "tx.fiscalManualDocument", "fiscalManualDocument.findFirst", "fiscal_manual_documents", "PARAMETRO(tx)", "×2"), "N9-NOTAMAO1: lê chave de acesso ativa e número ativo do processo. Usa o tenant_id do contexto."],
  [k("L1", "src/modules/fiscal/fiscal-manual-document-prisma.repository.ts", "-.assertNoDuplicate", "tx.fiscalDocument", "fiscalDocument.findFirst", "fiscal_documents", "PARAMETRO(tx)", "×1"), "N9-NOTAMAO1: lê chave emitida não cancelada. Usa o tenant_id do contexto."],
  [k("L1", "src/modules/fiscal/fiscal-manual-document-prisma.repository.ts", "-.insertDocument", "tx.fiscalManualDocument", "fiscalManualDocument.create", "fiscal_manual_documents", "PARAMETRO(tx)", "×1"), "N9-NOTAMAO1: grava documento na organização da ação. Usa o tenant_id do contexto."],
  [k("L1", "src/modules/fiscal/fiscal-manual-document-prisma.repository.ts", "-.writeAudit", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×1"), "N9-NOTAMAO1: grava trilha sanitizada e atômica na organização da alteração. Usa o tenant_id do contexto."],
  [k("L1", "src/modules/auth/repositories/account-security.repository.ts", "-.eligiblePasswordPairs", "tx.user", "user.findFirstOrThrow", "users", "PARAMETRO(tx)", "×1"), "N9-SENHAIRMAO: lê a caixa atual do par por tenant_id e id para compará-la com a caixa comprovada."],
  [k("L1", "src/modules/auth/repositories/account-security.repository.ts", "-.writeRecoveredPasswordToFamily", "tx.localAuthCredential", "localAuthCredential.findFirst", "local_auth_credentials", "PARAMETRO(tx)", "×1"), "N9-SENHAIRMAO: lê a credencial por tenant_id e user_id para preservar senha definitiva no aceite."],
  [k("L1", "src/modules/auth/services/account-security.service.ts", "AccountSecurityService.resolveLoginSecondFactor", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×3"), "N7-LOGINAUDIT: comandos de controle do savepoint na transação, sem leitura ou gravação de tabela."],
  [k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.assertNoMixedChargeDuplicates", "tx", "RAW-SQL($executeRaw)", "service_catalog", "PARAMETRO(tx)", "×1"), "N8-CONFLIB: trava as linhas de service_catalog usadas na conferência, por tenant_id e IDs de serviço, antes de reler os nomes."],
]);

const REMOVIDAS_POSTERIORES: ReadonlyMap<string, string> = new Map([
  [k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.historicalAttachment", "historicalAttachment.create", "historical_attachments", "PARAMETRO(tx)", "×1"), "A criação direta passou ao helper escritor único por tenant e origem."],
  [k("L1", "src/modules/legacy-import/importers/m02.import.ts", "-.applySlice", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"), "A resolução direta passou ao helper por tenant e origem."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.applySlice", "tx.historicalAttachment", "historicalAttachment.findMany", "historical_attachments", "PARAMETRO(tx)", "×1"), "A paridade remanescente usa readOriginSnapshot/readMediaParity."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.applySlice", "tx.legacyImportIssue", "legacyImportIssue.upsert", "legacy_import_issues", "PARAMETRO(tx)", "×1"), "O acesso continua sob withTenantRls, mas o gerador passou a classificá-lo como SOB-CONTEXTO."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.findLegacyM02MediaManifestRow", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×2"), "A função saiu e a resolução passou ao helper por origem."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.readInitialHistoricalKinds", "tx.historicalAttachment", "historicalAttachment.findMany", "historical_attachments", "PARAMETRO(tx)", "×1"), "A função saiu e o replay passou a ler o snapshot da origem."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.readMediaParity", "tx.attachment", "attachment.findFirst", "attachments", "PARAMETRO(tx)", "×1"), "A paridade deixou de consultar attachment diretamente."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.readMediaParity", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"), "A paridade usa readOriginSnapshot sobre a identidade completa."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.recordLegacyM02MediaNonStoredState", "tx.historicalAttachment", "historicalAttachment.create", "historical_attachments", "PARAMETRO(tx)", "×1"), "A criação/reserva passou ao helper escritor único."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.recordLegacyM02MediaNonStoredState", "tx.historicalAttachment", "historicalAttachment.updateMany", "historical_attachments", "PARAMETRO(tx)", "×1"), "A transição não armazenada passou ao helper escritor único."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.storeOpenAttachment", "tx.attachment", "attachment.create", "attachments", "PARAMETRO(tx)", "×1"), "storeOpenAttachment saiu e a peça passou ao fluxo por origem."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.storeOpenAttachment", "tx.attachment", "attachment.findFirst", "attachments", "PARAMETRO(tx)", "×1"), "storeOpenAttachment saiu e a busca passou ao fluxo por origem."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertManifestRow", "tx.historicalAttachment", "historicalAttachment.create", "historical_attachments", "PARAMETRO(tx)", "×1"), "A criação passou ao helper escritor único."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertManifestRow", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"), "A leitura passou ao helper por origem."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.upsertManifestRow", "tx.historicalAttachment", "historicalAttachment.update", "historical_attachments", "PARAMETRO(tx)", "×1"), "A transição passou ao helper escritor único."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.persistPendingSignatureOnTx", "tx.historicalAttachment", "historicalAttachment.create", "historical_attachments", "PARAMETRO(tx)", "×1"), "A reserva pendente passou ao helper de origem única."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.persistPendingSignatureOnTx", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"), "A resolução passou ao helper por tenant e origem."],
  [k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.persistPendingSignatureOnTx", "tx.historicalAttachment", "historicalAttachment.update", "historical_attachments", "PARAMETRO(tx)", "×1"), "A reserva e a transição passaram ao helper escritor único."],
]);

const NOVAS_R2: ReadonlyMap<string, string> = new Map([
  [k("L1", "src/modules/legacy-archive/historical-attachment-origin.ts", "-.resolveHistoricalAttachmentOrigin", "tx.historicalRecord", "historicalRecord.findFirst", "historical_records", "PARAMETRO(tx)", "×2"), "Obtém a origem do registro ou confere a custódia aberta, com tenant_id."],
  [k("L1", "src/modules/legacy-archive/historical-attachment-origin.ts", "-.resolveHistoricalAttachmentOrigin", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"), "Recusa sistema divergente para a mesma origem e papel, com tenant_id."],
  [k("L1", "src/modules/legacy-archive/historical-attachment-origin.ts", "-.lockHistoricalAttachmentByOrigin", "tx", "RAW-SQL($executeRaw)", "historical_attachments", "PARAMETRO(tx)", "×2"), "B-LEG-M14-01C F3 (Emenda B, C-49): a reserva por origem virou dois INSERT $executeRaw — ON CONFLICT nas 7 colunas para variant não nula e ON CONFLICT nas 6 colunas + WHERE \"variant\" IS NULL para o legado — porque ON CONFLICT do PostgreSQL alveja um único índice; a chave passa de ×1 a ×2, ambos no tx de withTenantRls."],
  [k("L1", "src/modules/legacy-archive/historical-attachment-origin.ts", "-.lockHistoricalAttachmentByOrigin", "tx", "RAW-SQL($queryRaw)", "historical_attachments", "PARAMETRO(tx)", "×2"), "Trava a origem e só completa campos nulos sob o mesmo tenant."],
  [k("L1", "src/modules/legacy-archive/historical-attachment-origin.ts", "-.markHistoricalAttachmentStored", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"), "Lê manifest_ref da linha tenant+id antes de marcar stored."],
  [k("L1", "src/modules/legacy-archive/historical-attachment-origin.ts", "-.markHistoricalAttachmentStored", "tx.historicalAttachment", "historicalAttachment.updateMany", "historical_attachments", "PARAMETRO(tx)", "×1"), "Marca stored condicionalmente sem reescrever stored."],
  [k("L1", "src/modules/legacy-archive/historical-attachment-origin.ts", "-.recordHistoricalAttachmentNonStored", "tx.historicalAttachment", "historicalAttachment.updateMany", "historical_attachments", "PARAMETRO(tx)", "×1"), "Registra estado não armazenado sem rebaixar stored."],
  [k("L1", "src/modules/legacy-archive/historical-attachment-origin.ts", "-.reservePendingPieceOnTx", "tx.historicalAttachment", "historicalAttachment.updateMany", "historical_attachments", "PARAMETRO(tx)", "×1"), "Reserva chave/hash no registro tenant+id antes do I/O."],
  [k("L1", "src/modules/legacy-archive/historical-attachment-origin.ts", "-.markPieceStoredOnTx", "tx", "RAW-SQL($queryRaw)", "historical_attachments", "PARAMETRO(tx)", "×1"), "Trava a origem tenant-primeiro para conferir chave/hash."],
  [k("L1", "src/modules/legacy-import/importers/m02-media.import.ts", "-.readOriginSnapshot", "tx.historicalAttachment", "historicalAttachment.findFirst", "historical_attachments", "PARAMETRO(tx)", "×1"), "Leitura somente para replay/paridade com tenant e os cinco componentes da origem mais papel."],
]);

const NOVAS_B_FROTA_TRACCAR_KM: ReadonlyMap<string, string> = new Map([
  [
    k("L1", "src/modules/maintenance-orders/maintenance-order.fleet-odometer.ts", "-.listTenantTraccarOdometerSamplesPrisma", "client.vehicleTelemetryEvent", "vehicleTelemetryEvent.findMany", "vehicle_telemetry_events", "PARAMETRO(client)", "×1"),
    "B-FROTA-TRACCAR-KM: alerta tenant-wide lê somente amostras do tenant explícito; o client recebido é o tx aberto por withTenantRls e a consulta repete tenant_id.",
  ],
  [
    k("L1", "src/modules/maintenance-orders/maintenance-order.fleet-odometer.ts", "-.listVehicleTraccarOdometerSamplesPrisma", "client.vehicleTelemetryEvent", "vehicleTelemetryEvent.findMany", "vehicle_telemetry_events", "PARAMETRO(client)", "×1"),
    "B-FROTA-TRACCAR-KM: validação de regressão lê somente a viatura do tenant explícito; o client recebido é o tx aberto por withTenantRls e a consulta repete tenant_id e vehicle_id.",
  ],
]);

const NOVAS_APOS_CONVERSAO: ReadonlyMap<string, string> = new Map([
  [k("L1", "src/modules/auction/auction-date-eligibility.ts", "-.checkAuctionDateTx", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"), "CONS-LEILAO D8: lê o prazo capturado e a placa no cliente da transação de withTenantRls, após a trava do processo. A consulta filtra tenant_id e id por binds; update e venda recusam antes da gravação. Testes: cons-leilao-date.test.ts e auction-return-db.test.ts (GitHub)."],
  [k("L1", "src/modules/auction/auction-date-eligibility.ts", "-.checkAuctionDateTx", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "CONS-LEILAO D8: lê o fuso do pátio do processo no mesmo tx, com vínculo por tenant_id e yard_id. Não abre cliente nem transação adicional. Testes: cons-leilao-date.test.ts e auction-return-db.test.ts (GitHub)."],
  [k("L2", "src/modules/subscription-billing/outbox/channel.runtime.ts", "new PrismaPatioChargeRepository(prisma)", "PARAMETRO(prisma)", "×1"), "STRIBASE: composição autorizada do job, cujo repositório abre withTenantRls para a organização."],
  [k("L1", "src/modules/impound-payments/patio-charge.prisma.ts", "PrismaPatioChargeRepository.#claim", "tx", "RAW-SQL($executeRaw)", "patio_charge_outbox", "PARAMETRO(tx)", "×1"), "STRIBASE: expiração e despacho do pátio com filtro por organização no contexto da transação."],
  [k("L1", "src/modules/impound-payments/patio-charge.prisma.ts", "PrismaPatioChargeRepository.#claim", "tx", "RAW-SQL($queryRaw)", "patio_charge_outbox", "PARAMETRO(tx)", "×1"), "STRIBASE: expiração e despacho do pátio com filtro por organização no contexto da transação."],
  [k("L1", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "-.prismaExpiryScope", "tx.impoundPaymentIntent", "impoundPaymentIntent.findFirst", "impound_payment_intents", "PARAMETRO(tx)", "×1"), "STRIBASE: expiração e despacho do pátio com filtro por organização no contexto da transação."],
  [k("L1", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "-.prismaExpiryScope", "tx", "RAW-SQL($queryRaw)", "patio_charge_outbox", "PARAMETRO(tx)", "×1"), "STRIBASE: expiração e despacho do pátio com filtro por organização no contexto da transação."],
  [k("L1", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "-.prismaExpiryScope", "tx", "RAW-SQL($queryRaw)", "impound_payment_ledgers", "PARAMETRO(tx)", "×1"), "STRIBASE: expiração e despacho do pátio com filtro por organização no contexto da transação."],
  [k("L1", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "-.prismaExpiryScope", "tx.patioChargeOutbox", "patioChargeOutbox.updateMany", "patio_charge_outbox", "PARAMETRO(tx)", "×1"), "STRIBASE: expiração e despacho do pátio com filtro por organização no contexto da transação."],
  [k("L1", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "-.prismaExpiryScope", "tx.patioChargeOutbox", "patioChargeOutbox.updateMany.where.ledger", "impound_payment_ledgers", "PARAMETRO(tx)", "×1"), "STRIBASE: expiração e despacho do pátio com filtro por organização no contexto da transação."],
  [k("L1", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "-.prismaExpiryScope", "tx.impoundPaymentIntent", "impoundPaymentIntent.update", "impound_payment_intents", "PARAMETRO(tx)", "×1"), "STRIBASE: expiração e despacho do pátio com filtro por organização no contexto da transação."],
  [k("L1", "src/modules/impound-payments/impound-payment-prisma.repository.ts", "-.prismaExpiryScope", "tx.impoundPaymentIntent", "impoundPaymentIntent.updateMany", "impound_payment_intents", "PARAMETRO(tx)", "×2"), "STRIBASE: expiração e despacho do pátio com filtro por organização no contexto da transação."],
  [k("L1", "src/database/rls.ts", "-.setProviderDefaultTarget", "tx", "RAW-SQL($executeRaw) OPACO", "?", "PARAMETRO(tx)", "×1"), "PROVF2: o set_config do destino padrão saiu de ProviderStore.setDefault para o lar único do GUC; mesma chamada e mesma transação, sem tabela (acessos-autorizados-2712, trem G)."],
  [k("L1", "src/modules/provider-connections/provider-store.ts", "ProviderStore.retire", "tx", "RAW-SQL($executeRaw)", "provider_connections", "PARAMETRO(tx de callback de run)", "×1"), "PROVF2: ciclo de vida da conexão com filtro por organização na transação do provedor."],
  [k("L2", "src/modules/fuel-logs/fuel-log-unit.ts", "new PrismaFuelLogRepository(tx)", "PARAMETRO(tx de callback de runStockTransaction)", "×1"), "ESTOQESPERA: repositório ligado ao tx de runStockTransaction, com contexto da organização."],
  [k("L2", "src/modules/fuel-logs/fuel-log-unit.ts", "new PrismaInventoryRepository(tx)", "PARAMETRO(tx de callback de runStockTransaction)", "×1"), "ESTOQESPERA: repositório ligado ao tx de runStockTransaction, com contexto da organização."],
  [k("L2", "src/modules/maintenance-orders/maintenance-order-item-unit.ts", "new PrismaInventoryRepository(tx)", "PARAMETRO(tx de callback de runStockTransaction)", "×1"), "ESTOQESPERA: repositório ligado ao tx de runStockTransaction, com contexto da organização."],
  [k("L2", "src/modules/maintenance-orders/maintenance-order-item-unit.ts", "new PrismaMaintenanceOrderItemRepository(tx)", "PARAMETRO(tx de callback de runStockTransaction)", "×1"), "ESTOQESPERA: repositório ligado ao tx de runStockTransaction, com contexto da organização."],
  [k("L2", "src/modules/work-orders/work-order-scope.ts", "new PrismaWorkOrderRepository(tx)", "PARAMETRO(tx)", "×2"), "N8-ORCSERV: confirmação do pátio na transação do orçamento, por organização."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.readAccountReachInTx", "tx.financialAccount", "financialAccount.findMany", "financial_accounts", "PARAMETRO(tx)", "×1"), "Acesso autorizado em acessos-autorizados-2712, voto clcontacorr-2712, limitado ao escopo da operação."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.readAccountReachInTx", "tx", "RAW-SQL($queryRaw)", "financial_account_yards", "PARAMETRO(tx)", "×1"), "Acesso autorizado em acessos-autorizados-2712, voto clcontacorr-2712, limitado ao escopo da operação."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.readAccountReachInTx", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "Acesso autorizado em acessos-autorizados-2712, voto clcontacorr-2712, limitado ao escopo da operação."],
  [k("L1", "src/modules/financial-entries/financial-entry-prisma.repository.ts", "-.readAccountReachInTx", "tx.financialEntry", "financialEntry.groupBy", "financial_entries", "PARAMETRO(tx)", "×1"), "Acesso autorizado em acessos-autorizados-2712, voto clcontacorr-2712, limitado ao escopo da operação."],
  [k("L1", "src/modules/fiscal/fiscal.service.ts", "-.lockFiscalActorScope", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"), "Acesso autorizado em acessos-autorizados-2712, voto n9jnotamao2-2612, limitado ao escopo da operação."],
  [k("L1", "src/modules/fiscal/fiscal.service.ts", "-.lockFiscalActorScope", "tx", "RAW-SQL($queryRaw)", "users", "PARAMETRO(tx)", "×1"), "Acesso autorizado em acessos-autorizados-2712, voto n9jnotamao2-2612, limitado ao escopo da operação."],
  [k("L1", "src/modules/fiscal/fiscal.service.ts", "PrismaFiscalYardAuthorizer.readGroupReach", "client.yard", "yard.findMany", "yards", "PARAMETRO(client)", "×1"), "Acesso autorizado em acessos-autorizados-2712, voto n9jnotamao2-2612, limitado ao escopo da operação."],
  [k("L1", "src/modules/fiscal/fiscal.service.ts", "PrismaFiscalYardAuthorizer.readGroupReach", "client.economicGroupMember", "economicGroupMember.findFirst", "economic_group_members", "PARAMETRO(client)", "×1"), "Acesso autorizado em acessos-autorizados-2712, voto n9jnotamao2-2612, limitado ao escopo da operação."],
  [k("L1", "src/modules/group-panel/group-panel.prisma.ts", "PrismaGroupManagerMarksReader.readMarks", "tx.economicGroupManager", "economicGroupManager.findMany", "economic_group_managers", "PARAMETRO(tx)", "×1"), "Acesso autorizado em acessos-autorizados-2712, voto n9jnotamao2-2612, limitado ao escopo da operação."],
  [
    k("L1", "src/modules/authority/authority-removal-queue.service.ts", "-.resolveCallYardCandidatesInTx", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"),
    "B-LEG-M09-04b-1: resolve o pátio do processo na mesma transação withTenantRls do recebimento, com tenant_id explícito e FOR SHARE; T-41/T-42/T-45 exercitam o recorte sob papel NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/authority/authority-removal-queue.service.ts", "-.resolveCallYardCandidatesInTx", "tx", "RAW-SQL($queryRaw)", "yards", "PARAMETRO(tx)", "×1"),
    "B-LEG-M09-04b-1: trava os pátios candidatos tenant-first na mesma transação withTenantRls antes de reler o escopo e receber; T-41/T-42/T-45 exercitam o recorte sob papel NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/impound-payments/impound-payment-ledger.prisma.ts", "-.writeLedgerInTx", "tx", "RAW-SQL($executeRaw)", "impound_payment_ledgers", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-05 05b-1-R2 (R2.4 item 4): `writeLedgerInTx` é o corpo de `PrismaImpoundPaymentLedgerRepository.createOrReplay` extraído 1:1 (`git diff -w` sem mudança) para o livro gravar no MESMO tx da intenção. Os dois únicos chamadores passam o tx do callback de `withTenantRls` (createOrReplay e `RlsPrismaImpoundPaymentRepository.withProcessLock` → `enqueue`), cujo setter do GUC da organização é a primeira instrução; antes da escrita, `assertRowsBelongToTenant` confere o tenant de cada retrato. As três tabelas têm FORCE ROW LEVEL SECURITY e o teste -db prova a escrita sob papel NOSUPERUSER NOBYPASSRLS. A extração não cria acesso novo sem contexto.",
  ],
  [
    k("L1", "src/modules/impound-payments/impound-payment-ledger.prisma.ts", "-.writeLedgerInTx", "tx.impoundPaymentLedgerPart", "impoundPaymentLedgerPart.create", "impound_payment_ledger_parts", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-05 05b-1-R2 (R2.4 item 4): `writeLedgerInTx` é o corpo de `PrismaImpoundPaymentLedgerRepository.createOrReplay` extraído 1:1 (`git diff -w` sem mudança) para o livro gravar no MESMO tx da intenção. Os dois únicos chamadores passam o tx do callback de `withTenantRls` (createOrReplay e `RlsPrismaImpoundPaymentRepository.withProcessLock` → `enqueue`), cujo setter do GUC da organização é a primeira instrução; antes da escrita, `assertRowsBelongToTenant` confere o tenant de cada retrato. As três tabelas têm FORCE ROW LEVEL SECURITY e o teste -db prova a escrita sob papel NOSUPERUSER NOBYPASSRLS. A extração não cria acesso novo sem contexto.",
  ],
  [
    k("L1", "src/modules/impound-payments/impound-payment-ledger.prisma.ts", "-.writeLedgerInTx", "tx.patioChargeOutbox", "patioChargeOutbox.create", "patio_charge_outbox", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-05 05b-1-R2 (R2.4 item 4): `writeLedgerInTx` é o corpo de `PrismaImpoundPaymentLedgerRepository.createOrReplay` extraído 1:1 (`git diff -w` sem mudança) para o livro gravar no MESMO tx da intenção. Os dois únicos chamadores passam o tx do callback de `withTenantRls` (createOrReplay e `RlsPrismaImpoundPaymentRepository.withProcessLock` → `enqueue`), cujo setter do GUC da organização é a primeira instrução; antes da escrita, `assertRowsBelongToTenant` confere o tenant de cada retrato. As três tabelas têm FORCE ROW LEVEL SECURITY e o teste -db prova a escrita sob papel NOSUPERUSER NOBYPASSRLS. A extração não cria acesso novo sem contexto.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-archive-version-gate.ts", "-.assertNoStaleLegacyArchiveVersion", "tx.historicalRecord", "historicalRecord.findFirst", "historical_records", "PARAMETRO(tx)", "×1"),
    "B-GRV-LEGADO-LEITOR-PROJECOES (CA-04/T-04): antes de gravar uma das cinco tabelas promovidas a payload @2, recusa no mesmo tx qualquer registro @1 do tenant, sistema e tabela. O tx vem de withTenantRls no repositório Prisma e a consulta filtra tenant_id explicitamente; somente leitura. Provado em tests/grv-legado-leitor-versao-db.test.ts.",
  ],
  [
    k("L1", "src/modules/field-dispatch/field-dispatch-prisma.repository.ts", "-.findOperatorsForVehicleAt", "tx", "RAW-SQL($queryRaw)", "field_dispatch_events", "PARAMETRO(tx)", "×1"),
    "fix985 G-985-01: findOperatorsForVehicleAt consulta, no mesmo tx tenant-scoped recebido de withTenantRls, se houve field_dispatch_reassigned posterior ao instante do fix; o SQL usa binds e filtra tenant_id + dispatch_id para mandar o histórico ambíguo à quarentena. Provado pelo caso de reatribuição em tests/traccar-position-ingestion-db.test.ts.",
  ],
  [
    k("L1", "src/modules/auction/auction-prisma.repository.ts", "-.lockProcessesForMassInclusion", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"),
    "B-LEG-M06-02 02a: lockProcessesForMassInclusion recebe o tx do callback de withTenantRls de addLots e trava, em ordem determinística, somente os processos do tenant_id do ator e dos ids solicitados antes de reler/inserir lotes; o SQL usa binds, repete tenant_id no WHERE e não abre cliente raiz. Provado pela barreira causal concorrente T16b em tests/b-leg-m06-02-lots-db.test.ts.",
  ],
  [
    k("L1", "src/modules/release/release-legacy-billed-period.ts", "-.readLegacyBilledPeriodTx", "tx.historicalLink", "historicalLink.count", "historical_links", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04-SERVIDOR: lê somente o vínculo de promoção do tenant e processo explícitos no tx recebido de withTenantRls; T-13 prova promovido pendente e o controle sem origem.",
  ],
  [
    k("L1", "src/modules/release/release-legacy-billed-period.ts", "-.readLatestCheckTx", "tx.legacyBilledPeriodCheck", "legacyBilledPeriodCheck.findFirst", "legacy_billed_period_checks", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04-SERVIDOR: lê o último registro por seq somente no tenant e processo explícitos, dentro do tx tenant-scoped; T-11/T-12 provam a releitura sob o lock. B-LEG-M03-CONFERENCIA-PERIODO F1: a mesma leitura virou função única, usada também pelo motor de diárias e pela trava de saída, sempre com o tx de withTenantRls.",
  ],
  [
    k("L1", "src/modules/release/release-legacy-billed-period.ts", "-.legacyOtherChargesAnsweredTx", "tx.legacyBilledPeriodCheck", "legacyBilledPeriodCheck.count", "legacy_billed_period_checks", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F1: conta os registros com resposta sobre as outras cobranças, com tenant e processo explícitos, no tx de withTenantRls de quem chama; provado em tests/b-leg-m03-conferencia-motor-db.test.ts.",
  ],
  [
    k("L1", "src/modules/release/release-legacy-billed-period.ts", "-.countLegacyMapTx", "tx.legacyRecordMap", "legacyRecordMap.count", "legacy_record_maps", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-04-SERVIDOR: conta somente o mapa veiculos para ImpoundProcess do tenant e processo explícitos no tx de withTenantRls; T-07/T-13 cobrem a falha fechada. B-LEG-M03-CONFERENCIA-PERIODO F1: a mesma contagem virou função única, usada também pelo motor de diárias e pela trava de saída.",
  ],
  [
    k("L2", "src/modules/auth/repositories/account-security.repository.ts", "new AuthSessionRepository(tx)", "PARAMETRO(tx)", "×1"),
    "B-FECHA-M11-05R: `writeRecoveredPasswordToFamily` (o laço de `writePasswordToFamily`) revoga as sessões dos outros pares da família da senha no tx de withTenantRls de consumePasswordRecoveryAndSetPassword, com setTenantRlsContext do par antes de cada escrita e o do token reposto no finally; o repositório repete tenant_id e user_id. T-04/T-05 de tests/b-fecha-m11-05r-recovery-family-db.test.ts provam sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  // B-SENHA-CONVITE-ANTES-DO-EMAIL F1: as 5 chaves novas do repositório dos fluxos de conta, coladas da saída do gerador no head do bloco.
  [
    k("L1", "src/modules/auth/repositories/account-security.repository.ts", "-.lockFamilyCredentials", "tx", "RAW-SQL($queryRaw)", "local_auth_credentials", "PARAMETRO(tx)", "×1"),
    "B-SENHA-CONVITE-ANTES-DO-EMAIL F1: lockFamilyCredentials é o 2º passo da escrita da família (depois de lockPersonPasswordFlow) e trava as credenciais em ordem fixa (tenant_id, user_id) com SELECT ... FOR UPDATE /* pessoa-credenciais */, dentro do tx de withTenantRls de consumeInvitationAndSetPassword/consumePasswordRecoveryAndSetPassword (GUC da organização como 1ª instrução — src/database/rls.ts); o SELECT repete tenant_id e a tabela é FORCE RLS. T-06 de tests/b-senha-convite-pessoa-db.test.ts prova a ordem fixa da família sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  // Trem B/27-12: as duas chaves de revokeOpenLinks em account-security.repository.ts saíram deste mapa.
  // passwordRecoveryChallenge.updateMany e userInvitation.updateMany foram movidas para open-link-revocation.ts.
  // A decisão D-DONO-2612-ACESSOS-BANCO-62-E-DELEGACAO autoriza a baixa e as chaves no novo arquivo.
  [
    k("L1", "src/modules/auth/repositories/account-security.repository.ts", "-.upsertPairPassword", "tx.localAuthCredential", "localAuthCredential.upsert", "local_auth_credentials", "PARAMETRO(tx)", "×1"),
    "B-SENHA-CONVITE-ANTES-DO-EMAIL F1: o upsert da credencial saiu de setPasswordAndRevoke para a função própria upsertPairPassword, usada por applyPersonPassword (aceite do convite) e por writeRecoveredPasswordToFamily (recuperação da família); chave composta tenant_id_user_id e tenant_id repetido nos dados, no tx de withTenantRls do consume*. A chave antiga (setPasswordAndRevoke.localAuthCredential.upsert) saiu do guarda via t13/changes/b-senha-convite-f1-t13.json. T-04/T-23 de tests/b-senha-convite-pessoa-db.test.ts provam a gravação da senha em todos os pátios da pessoa.",
  ],
  [
    k("L1", "src/modules/auction/auction-prisma.repository.ts", "-.appendReplacementAudit", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×1"),
    "B-LEG-M06-05a: a auditoria da troca da autorização de retirada é gravada no MESMO tx do callback de withTenantRls de replacePickupAuthorizationAtomic, junto da revogação e da nova versão; grava tenant_id do ator e metadados só com ids (sem documento, placa ou nome). T-A32 prova o rollback conjunto sob papel NOBYPASSRLS em tests/b-leg-m06-05-auction-pickup-atomic-db.test.ts.",
  ],
  [
    k("L1", "src/modules/impound/impound-prisma.repository.ts", "-.vacateAuctionPickupSpots", "executor", "RAW-SQL($queryRaw)", "yard_spots", "PARAMETRO(executor)", "×1"),
    "B-LEG-M06-05a: helper transacional extraído para liberar a vaga na retirada; os dois chamadores passam o client já vinculado ao tx de withTenantRls (o ato de retirada do leilão e a saída do pátio), o SELECT usa binds e repete tenant_id + current_process_id. T-A09 prova a vaga livre na mesma transação sob papel NOBYPASSRLS.",
  ],
  [
    k("L2", "src/modules/impound/impound-prisma.repository.ts", "new PrismaYardRepository(executor)", "PARAMETRO(executor)", "×1"),
    "B-LEG-M06-05a: o repositório de pátio recebe o mesmo executor transacional do helper vacateAuctionPickupSpots (tx de withTenantRls do chamador) e libera a vaga por tenant_id + spot_id; não abre client raiz nem transação interna.",
  ],
  [
    k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.isReleaseActive", "tx.impoundRelease", "impoundRelease.count", "impound_releases", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F2: conta a liberação padrão aberta, com tenant e processo explícitos; entrada register (l.437, withTenantRlsBudget) e entrada review (l.441, withTenantRls). Teste \"corrige estorna quita e sai\" em tests/b-leg-m03-conferencia-registro-db.test.ts (papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.readProcessForCheck", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F2: lê o processo por tenant_id e id (FOR UPDATE no registro); entrada register (l.437, withTenantRlsBudget) e entrada review (l.441, withTenantRls). Outra organização dá 404: teste \"isolamento por organizacao e patio\" em tests/b-leg-m03-conferencia-registro-db.test.ts (papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.readQueueTx", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F2: a consulta da fila sobre queueBaseSql filtra ip.tenant_id do ator e casa todo JOIN por tenant_id (fragmentos Prisma.sql, por isso OPACO); entrada queue (withTenantRls). Testes \"isolamento por organizacao e patio\" e \"fila e revisao\" em tests/b-leg-m03-conferencia-registro-db.test.ts (papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.readReviewTx", "tx.legacyBilledPeriodCheck", "legacyBilledPeriodCheck.findMany", "legacy_billed_period_checks", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F2: histórico da conferência, com tenant e processo explícitos; entrada review (l.441, withTenantRls). Teste \"fila e revisao\" em tests/b-leg-m03-conferencia-registro-db.test.ts (papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.readReviewTx", "tx.user", "user.findMany", "users", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F2: só id e nome de quem conferiu, com tenant explícito; entrada review (l.441, withTenantRls). Teste \"fila e revisao\" em tests/b-leg-m03-conferencia-registro-db.test.ts (papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.registerLegacyCheckInTx", "tx.auditLog", "auditLog.create", "audit_logs", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F2: auditoria do registro, com tenant_id do ator, na mesma transação; entrada register (l.437, withTenantRlsBudget). Teste \"auditoria na mesma transacao e motivo\" em tests/b-leg-m03-conferencia-registro-db.test.ts (papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.registerLegacyCheckInTx", "tx.legacyBilledPeriodCheck", "legacyBilledPeriodCheck.create", "legacy_billed_period_checks", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F2: grava a conferência com tenant_id do ator, sob a trava do processo; entrada register (l.437, withTenantRlsBudget). Testes \"isolamento por organizacao e patio\" e \"dois registros simultaneos gravam um\" em tests/b-leg-m03-conferencia-registro-db.test.ts (papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.registerLegacyCheckInTx", "tx.legacyBilledPeriodCheck", "legacyBilledPeriodCheck.findFirst", "legacy_billed_period_checks", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F2: relê o último registro sob a trava, com tenant e processo explícitos; entrada register (l.437, withTenantRlsBudget). Teste \"dois registros simultaneos gravam um\" em tests/b-leg-m03-conferencia-registro-db.test.ts (papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/release/legacy-billed-period-check-prisma.repository.ts", "-.settleOtherCharges", "tx.legacyBilledPeriodCheck", "legacyBilledPeriodCheck.findMany", "legacy_billed_period_checks", "PARAMETRO(tx)", "×1"),
    "B-LEG-M03-CONFERENCIA-PERIODO F2: cobranças já lançadas por conferências anteriores, com tenant e processo explícitos; entrada register (l.437, withTenantRlsBudget). Teste \"outras cobrancas do antigo\" em tests/b-leg-m03-conferencia-registro-db.test.ts (papel NOSUPERUSER NOBYPASSRLS).",
  ],
  [
    k("L1", "src/modules/impound/impound-renajud.ts", "-.assertPhysicalExitAllowedTx", "client", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(client)", "×1"),
    "B-FECHA-PATIO-RENAJUD: chama public.renajud_bloqueia (SECURITY INVOKER) com tenant_id e process_id em binds, no client do tx de withTenantRls recebido do chamador; decide se a saída do pátio é recusada. Sem o contexto da organização a função dá erro, nunca responde livre. RENAJUD-19 e RENAJUD-24 em tests/b-fecha-patio-renajud-db.test.ts, papel NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/impound/impound-renajud.ts", "-.hasActiveRenajudTx", "client", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(client)", "×1"),
    "B-FECHA-PATIO-RENAJUD: chama public.renajud_ativo (SECURITY INVOKER) com tenant_id e process_id em binds, no client do tx de withTenantRls recebido do chamador; recusa abrir a liberação e montar o dossiê de reparo. Sem o contexto da organização a função dá erro, nunca responde livre. RENAJUD-05 e RENAJUD-24 em tests/b-fecha-patio-renajud-db.test.ts, papel NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/core-saas/store/prisma-core-saas.store.ts", "PrismaCoreSaasStore.createUser", "tx", "RAW-SQL($queryRaw) OPACO", "?", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-SEG-ADMIN-ESCOPO, D-DONO-2212-QUATRO-RESPOSTAS, item 2 (autorização do dono, 2026-12-22, só para estas 4 chaves): roda no tx de withTenantRlsBudget(input.tenantId) de createUser, cuja 1ª instrução fixa a organização alvo; SELECT id … FOR NO KEY UPDATE só da linha da própria organização em `tenants` (que não tem RLS), com bind de input.tenantId; não escreve e só enfileira duas criações do primeiro administrador. Provado por T-02. Testes em tests/b-seg-admin-escopo-db.test.ts, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/core-saas/store/prisma-core-saas.store.ts", "PrismaCoreSaasStore.createUser", "tx.userAccessScope", "userAccessScope.count", "user_access_scopes", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×2"),
    "B-SEG-ADMIN-ESCOPO, D-DONO-2212-QUATRO-RESPOSTAS, item 2 (autorização do dono, 2026-12-22, só para estas 4 chaves): roda no tx de withTenantRlsBudget(input.tenantId) de createUser, cuja 1ª instrução fixa a organização alvo; conta, com tenant_id explícito, quem já tem alcance ORGANIZATION nesta organização, depois da trava (×1, provado por T-02 e T-03 em tests/b-seg-admin-escopo-db.test.ts). B-USUARIOS-POR-PATIO F2 (D-DONO-2312-ADMINISTRADOR-SO-NASCE-COM-CRITERIO): a 2ª ocorrência é a conferência do alcance gravado na criação, pela LINHA GRAVADA em user_access_scopes, na mesma transação; a chave passa de ×1 a ×2. Provado em tests/b-usuarios-criar-com-patio-db.test.ts (T-15), sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/core-saas/store/prisma-core-saas.store.ts", "PrismaCoreSaasStore.createUser", "tx.userAccessScope", "userAccessScope.count.where.user", "users", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-SEG-ADMIN-ESCOPO, D-DONO-2212-QUATRO-RESPOSTAS, item 2 (autorização do dono, 2026-12-22, só para estas 4 chaves): roda no tx de withTenantRlsBudget(input.tenantId) de createUser, cuja 1ª instrução fixa a organização alvo; filtro da mesma contagem: só usuário ativo da própria organização conta, pela relação e sob a RLS dela. Provado por T-02 e T-03. Testes em tests/b-seg-admin-escopo-db.test.ts, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/core-saas/store/prisma-core-saas.store.ts", "PrismaCoreSaasStore.createUser", "tx.userAccessScope", "userAccessScope.create", "user_access_scopes", "PARAMETRO(tx de callback de withTenantRlsBudget)", "×1"),
    "B-SEG-ADMIN-ESCOPO, D-DONO-2212-QUATRO-RESPOSTAS, item 2 (autorização do dono, 2026-12-22, só para estas 4 chaves): roda no tx de withTenantRlsBudget(input.tenantId) de createUser, cuja 1ª instrução fixa a organização alvo; grava uma única linha ORGANIZATION, do próprio usuário recém-criado e com tenant_id da organização, só quando a contagem deu zero. Provado por T-01, T-02 e T-03. Testes em tests/b-seg-admin-escopo-db.test.ts, sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/core-saas/store/prisma-core-saas.store.ts", "-.prepareInitialAccessScopeRows", "tx.branch", "branch.count", "branches", "PARAMETRO(tx)", "×1"),
    "B-USUARIOS-POR-PATIO F2 (D-DONO-2312-ADMINISTRADOR-SO-NASCE-COM-CRITERIO): prepareInitialAccessScopeRows confere, dentro do callback de withTenantRlsBudget de createUser/grantAccess (o GUC da organização é posto na 1ª instrução), que a filial do alcance pedido existe nesta organização — filial de outra ou inexistente dá 422 scope_not_available. A consulta filtra tenant_id e id. Provado em tests/b-usuarios-criar-com-patio-db.test.ts (T-17), sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/core-saas/store/prisma-core-saas.store.ts", "-.prepareInitialAccessScopeRows", "tx.yard", "yard.count", "yards", "PARAMETRO(tx)", "×1"),
    "B-USUARIOS-POR-PATIO F2 (D-DONO-2312-ADMINISTRADOR-SO-NASCE-COM-CRITERIO): idem à filial para o pátio — pátio de outra organização/inexistente dá 422 scope_not_available. A consulta filtra tenant_id e id. Provado em tests/b-usuarios-criar-com-patio-db.test.ts (T-17), sob papel NOSUPERUSER NOBYPASSRLS.",
  ],
  [
    k("L1", "src/modules/legacy-import/legacy-import-prisma.repository.ts", "-.holdMissingCriteria", "tx.legacyImportIssue", "legacyImportIssue.upsert", "legacy_import_issues", "PARAMETRO(tx)", "×1"),
    "B-CADASTROS-COMPLETOS F12 (D-DONO-2512-RESPOSTAS-1842, item 1): registra a espera hold_missing_criteria no mesmo tx tenant-scoped da carga, com tenant_id na chave única; o incompleto nunca some calado. Exercitado por b-cad-carga-espera-db.",
  ],
  // D12COM2 (autorização do orquestrador em EXEC/acessos-autorizados-2712.md, §d12com2 29/12 10:16): as 18 chaves novas
  // do convênio/repasse/comissão, medidas no head 9276e5866 (nenhuma sumida). Todas usam o tx recebido do chamador e
  // filtram por tenant_id; as gravações levam o tenant_id do chamador. Motivos da tabela PEDIDO DE ACESSO.
  [k("L1", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "-.resolve", "tx.platformPayoutShareRate", "platformPayoutShareRate.findMany", "platform_payout_share_rates", "PARAMETRO(tx)", "×1"), "D12COM2: resolve lê a taxa comercial vigente (platform_payout_share_rates) com tenant_id do chamador e status ACTIVE na vigência; substitui a leitura antiga payoutPlatformMarginRule.findMany (ledger-inputs.prisma.ts:41–43)."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "-.resolve", "tx.payoutRecipient", "payoutRecipient.findFirst", "payout_recipients", "PARAMETRO(tx)", "×1"), "D12COM2: resolve lê o recebedor da regra direta, no tx recebido com tenant_id (ledger-inputs.prisma.ts:32,66)."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "-.resolve", "tx.payoutRecipient", "payoutRecipient.findMany", "payout_recipients", "PARAMETRO(tx)", "×1"), "D12COM2: resolve lê a conta da gestora e da plataforma interna, no tx recebido com tenant_id (ledger-inputs.prisma.ts:44)."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "-.resolve", "tx.tenantPayoutSetting", "tenantPayoutSetting.findMany", "tenant_payout_settings", "PARAMETRO(tx)", "×1"), "D12COM2: resolve lê os impostos da organização, no tx recebido com tenant_id (ledger-inputs.prisma.ts:39)."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "-.resolve", "tx.yard", "yard.findFirst", "yards", "PARAMETRO(tx)", "×1"), "D12COM2: resolve lê se o pátio está ativo, no tx recebido com tenant_id (ledger-inputs.prisma.ts:33)."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "-.resolve", "tx.yardPayoutProfile", "yardPayoutProfile.findFirst", "yard_payout_profiles", "PARAMETRO(tx)", "×1"), "D12COM2: resolve lê o perfil dividido da regra, no tx recebido com tenant_id (ledger-inputs.prisma.ts:32,52)."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "-.resolve", "tx.yardPayoutProfile", "yardPayoutProfile.findFirst.include.shares", "yard_payout_profile_shares", "PARAMETRO(tx)", "×1"), "D12COM2: resolve lê as partes do perfil, no tx recebido com tenant_id (ledger-inputs.prisma.ts:53)."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "-.resolve", "tx.yardPayoutProfile", "yardPayoutProfile.findFirst.include.shares.include.recipient", "payout_recipients", "PARAMETRO(tx)", "×1"), "D12COM2: resolve lê o recebedor de cada parte (FK composta tenant,id), no tx recebido (ledger-inputs.prisma.ts:55)."],
  [k("L1", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "-.resolve", "tx.yardPayoutTaxSetting", "yardPayoutTaxSetting.findMany", "yard_payout_tax_settings", "PARAMETRO(tx)", "×1"), "D12COM2: resolve lê o imposto municipal do pátio, no tx recebido com tenant_id (ledger-inputs.prisma.ts:32,40)."],
  [k("L1", "src/modules/legacy-import/legacy-import-issues-prisma.repository.ts", "-.requireTestRecipientArchive", "tx", "RAW-SQL($queryRaw)", "historical_records", "PARAMETRO(tx)", "×1"), "D12COM2: prova de acervo da pendência E02, lê com trava e tenant_id da pendência (legacy-import-issues-prisma.repository.ts:174)."],
  [k("L1", "src/modules/payouts/payout-allocation-prisma.repository.ts", "PrismaPayoutAllocationRepository.reservePlan", "tx", "RAW-SQL($queryRaw)", "impound_payment_intents", "PARAMETRO(tx)", "×1"), "D12COM2: reservePlan lê com trava a intenção a reservar, com tenant_id (payout-allocation-prisma.repository.ts:24)."],
  [k("L1", "src/modules/payouts/payout-allocation-prisma.repository.ts", "PrismaPayoutAllocationRepository.reservePlan", "tx", "RAW-SQL($queryRaw)", "impound_processes", "PARAMETRO(tx)", "×1"), "D12COM2: reservePlan lê com trava o processo e o pátio da intenção, com tenant_id (payout-allocation-prisma.repository.ts:18)."],
  [k("L1", "src/modules/payouts/payout-allocation-prisma.repository.ts", "PrismaPayoutAllocationRepository.reservePlan", "tx", "RAW-SQL($queryRaw)", "payout_recipients", "PARAMETRO(tx)", "×1"), "D12COM2: reservePlan lê com trava os destinos da gestora e da plataforma, com tenant_id (payout-allocation-prisma.repository.ts:41)."],
  [k("L1", "src/modules/payouts/payout-allocation-prisma.repository.ts", "PrismaPayoutAllocationRepository.reservePlan", "tx.payoutAllocation", "payoutAllocation.createMany", "payout_allocations", "PARAMETRO(tx)", "×1"), "D12COM2: reservePlan grava as partes do repasse com tenant_id do chamador (payout-allocation-prisma.repository.ts:74,86)."],
  [k("L1", "src/modules/payouts/payout-allocation-prisma.repository.ts", "PrismaPayoutAllocationRepository.reservePlan", "tx.payoutCharge", "payoutCharge.create", "payout_charges", "PARAMETRO(tx)", "×1"), "D12COM2: reservePlan grava a cabeça do repasse com tenant_id do chamador (payout-allocation-prisma.repository.ts:54)."],
  [k("L1", "src/modules/payouts/payout-allocation-prisma.repository.ts", "PrismaPayoutAllocationRepository.reservePlan", "tx.payoutCharge", "payoutCharge.findUnique", "payout_charges", "PARAMETRO(tx)", "×1"), "D12COM2: reservePlan lê a repetição da reserva, com tenant_id (payout-allocation-prisma.repository.ts:30)."],
  [k("L1", "src/modules/payouts/payout-allocation-prisma.repository.ts", "PrismaPayoutAllocationRepository.reservePlan", "tx.payoutHold", "payoutHold.createMany", "payout_holds", "PARAMETRO(tx)", "×1"), "D12COM2: reservePlan grava os valores retidos com tenant_id do chamador (payout-allocation-prisma.repository.ts:74,106)."],
  [k("L2", "src/modules/impound-payments/impound-payment-ledger-inputs.prisma.ts", "new PrismaPayoutRepository(tx)", "PARAMETRO(tx)", "×1"), "D12COM2: resolve monta o repositório de regras do pátio (payout_rules) sobre o mesmo tx; ledger-inputs.prisma.ts:38 passa tenantId."],
]);

const T13_R2_EVENT_FILE = path.join(
  contractPaths.t13Changes,
  "b-leg-m10-04a-zfix-t13.json",
);
const T13_ORIGINAL_EVENT_FILES = [
  "b-leg-m02-15a-t13.json",
  "b-leg-m02-15b-t13.json",
  "b-leg-m10-04a-reconciliation-t13.json",
] as const;

type GeneratorRun = { readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly keys: string[] };

function runGenerator(extraArgs: readonly string[]): GeneratorRun {
  const result = spawnSync(process.execPath, [GENERATOR, ".", ...extraArgs], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: GENERATOR_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = result.stdout ?? "";

  return {
    status: result.status,
    stdout,
    stderr: `${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}`,
    keys: stdout.split(/\r?\n/).filter((line) => line.startsWith("L1\t") || line.startsWith("L2\t")),
  };
}

function setDiff(left: readonly string[], right: readonly string[]): string[] {
  const other = new Set(right);
  return left.filter((item) => !other.has(item));
}

function l0Census(stdout: string): {
  enable: string[];
  force: string[];
  accessors: Array<{ accessor: string; table: string }>;
  operations: string[];
} {
  const line = stdout.split(/\r?\n/).find((item) => item.startsWith("# L0 CENSO: "));
  assert.ok(line, "gerador precisa emitir o censo L0 estruturado");
  return JSON.parse(line.slice("# L0 CENSO: ".length));
}

function generatedDelegateOperations(): string[] {
  const clientFile = path.join(REPO_ROOT, "node_modules", ".prisma", "client", "index.d.ts");
  const source = ts.createSourceFile(clientFile, readFileSync(clientFile, "utf8"), ts.ScriptTarget.Latest, true);
  const operations = new Set<string>();

  source.forEachChild(function visit(node) {
    if (ts.isInterfaceDeclaration(node) && /Delegate$/.test(node.name.text)) {
      for (const member of node.members) {
        if (ts.isMethodSignature(member) && member.name) operations.add(member.name.getText(source));
      }
    }
    ts.forEachChild(node, visit);
  });

  return [...operations].sort();
}

test("T13 · ratchet semântico: congelado com motivo por chave, 31 formas vermelhas e a 'sumida' vermelha", { timeout: 3 * GENERATOR_TIMEOUT_MS }, async (t) => {
  const fixtures = readdirSync(path.join(REPO_ROOT, FIXTURES_DIR))
    .filter((name) => name.endsWith(".ts"))
    .sort();

  assert.deepEqual(fixtures, REQUIRED_FIXTURES, "fixtures históricas obrigatórias não podem sumir ou ser renomeadas");

  const withMutants = runGenerator(fixtures.flatMap((name) => ["--mutant", path.join(FIXTURES_DIR, name)]));
  assert.equal(withMutants.status, 0, `o gerador (head + 27 fixtures) falhou:\n${withMutants.stderr}`);
  assert.equal(withMutants.stderr, "", `stderr do gerador precisa ser vazio:\n${withMutants.stderr}`);
  const opsMatch = withMutants.stdout.match(/OPS\(derivados\)=(\d+)\b/);
  assert.ok(opsMatch && Number(opsMatch[1]) > 0, "OPS precisa ser derivado do client gerado e não pode ficar vazio");

  await t.test("OPS: operações derivadas são as dos Delegates e a fixture sintética prende updateManyAndReturn", () => {
    const census = l0Census(withMutants.stdout);
    assert.deepEqual(census.operations, generatedDelegateOperations());
    assert.equal(census.operations.length, 17, "o client gerado deste contrato expõe 17 operações Delegate");
    assert.ok(census.operations.includes("updateManyAndReturn"));
    assert.ok(REQUIRED_FIXTURES.includes("Mq_updateManyAndReturn.ts"));
    assert.match(
      readFileSync(path.join(REPO_ROOT, FIXTURES_DIR, "Mq_updateManyAndReturn.ts"), "utf8"),
      /\.updateManyAndReturn\s*\(/,
      "a fixture sintética Mq precisa exercitar updateManyAndReturn",
    );
  });

  const headKeys = withMutants.keys.filter((key) => !key.includes("\tsrc/modules/zz-mut/")).sort();

  await t.test("o inventário do head == congelado (origin/main − sumidas + novas), motivo por chave", () => {
    for (const [key, motivo] of [...SUMIDAS, ...NOVAS, ...REMOVIDAS_POSTERIORES, ...NOVAS_R2, ...NOVAS_B_FROTA_TRACCAR_KM, ...NOVAS_APOS_CONVERSAO]) {
      assert.ok(motivo.trim().length > 0, `chave sem motivo: ${key}`);
    }
    for (const key of SUMIDAS.keys()) {
      assert.ok(ORIGIN_MAIN.includes(key), `"sumida" que não existia no origin/main: ${key}`);
    }
    for (const key of NOVAS.keys()) {
      assert.ok(!ORIGIN_MAIN.includes(key), `"nova" que já existia no origin/main: ${key}`);
    }
    for (const key of REMOVIDAS_POSTERIORES.keys()) {
      assert.ok(NOVAS.has(key), `remoção posterior sem add histórico em NOVAS: ${key}`);
    }
    for (const key of NOVAS_R2.keys()) {
      assert.ok(!ORIGIN_MAIN.includes(key), `"nova R2" que já existia no origin/main: ${key}`);
      assert.ok(!NOVAS.has(key), `"nova R2" já registrada no congelado anterior: ${key}`);
    }
    for (const key of NOVAS_B_FROTA_TRACCAR_KM.keys()) {
      assert.ok(!ORIGIN_MAIN.includes(key), `"nova B-FROTA-TRACCAR-KM" que já existia no origin/main: ${key}`);
      assert.ok(!NOVAS.has(key) && !NOVAS_R2.has(key), `"nova B-FROTA-TRACCAR-KM" já registrada: ${key}`);
    }
    for (const key of NOVAS_APOS_CONVERSAO.keys()) {
      assert.ok(!ORIGIN_MAIN.includes(key), `"nova após conversão" que já existia no origin/main: ${key}`);
      assert.ok(!NOVAS.has(key) && !NOVAS_R2.has(key), `"nova após conversão" já registrada no congelado histórico: ${key}`);
    }

    const r2Event = readJson(T13_R2_EVENT_FILE) as {
      id: string;
      decisionRef: string;
      operations: Array<{ kind: string; key: string; reason: string }>;
    };
    assert.equal(r2Event.id, "B-LEG-M02-15b-zfix-t13");
    assert.equal(r2Event.decisionRef, "EM-M0215-T13-R2");
    assert.equal(r2Event.operations.length, 28, "o evento R2 precisa ter exatamente 18 remove + 10 add");
    assert.ok(r2Event.operations.every((operation) => operation.reason.trim().length > 0));
    assert.deepEqual(
      r2Event.operations.filter(({ kind }) => kind === "remove").map(({ key }) => key).sort(),
      [...REMOVIDAS_POSTERIORES.keys()].sort(),
    );
    assert.deepEqual(
      r2Event.operations.filter(({ kind }) => kind === "add").map(({ key }) => key).sort(),
      [...NOVAS_R2.keys()].sort(),
    );

    const originalEvents = T13_ORIGINAL_EVENT_FILES.map((file) => readJson(path.join(contractPaths.t13Changes, file))) as Array<{
      id: string;
      operations: Array<{ key: string }>;
    }>;
    assert.deepEqual(originalEvents.map(({ id }) => id), ["B-LEG-M02-15a-t13", "B-LEG-M02-15b-t13", "B-LEG-M10-04a-t13"]);
    const originalKeys = new Set(originalEvents.flatMap(({ operations }) => operations.map(({ key }) => key)));
    for (const key of REMOVIDAS_POSTERIORES.keys()) {
      assert.ok(originalKeys.has(key), `o evento R2 não pode apagar o add histórico: ${key}`);
    }

    const congelado = [
      ...ORIGIN_MAIN.filter((key) => !SUMIDAS.has(key)),
      ...NOVAS.keys(),
    ].filter((key) => !REMOVIDAS_POSTERIORES.has(key));
    congelado.push(...NOVAS_R2.keys());
    congelado.sort();
    assert.deepEqual(T13_CONVERSAO, congelado, "a conversão inicial preserva integralmente o ratchet legado");
    for (const file of T13_P01_EVENTOS) {
      const evento = readJson(path.join(contractPaths.t13Changes, file)) as {
        operations: Array<{ kind: "add" | "remove"; key: string; reason: string }>;
      };
      for (const { kind, key, reason } of evento.operations) {
        assert.ok(kind === "add" || kind === "remove", `${file}: operação desconhecida`);
        assert.ok(reason.trim(), `${file}: chave sem motivo: ${key}`);
        const index = congelado.indexOf(key);
        if (kind === "add") {
          assert.equal(index, -1, `${file}: chave já registrada: ${key}`);
          congelado.push(key);
        } else {
          assert.notEqual(index, -1, `${file}: baixa sem chave anterior: ${key}`);
          congelado.splice(index, 1);
        }
      }
    }
    congelado.sort();
    assert.deepEqual(T13_APROVADO, congelado, "a conversão mais os eventos posteriores é o contrato inteiro, sem sobra nem falta");
    // B-LEIDIA-M03-01 B1, emenda 02/01 07:25: extração 1:1, sem alterar o total.
    const leiturasDiaria = new Map([
      [k("L1", "src/modules/charging/charge-prisma.repository.ts", "-.loadAuctionTariffResolver", "tx.priceTable", "priceTable.findMany", "price_tables", "PARAMETRO(tx)", "×1"), {
        key: k("L1", "src/modules/tariffs/daily-tariff-book.ts", "-.loadDailyRows", "client.priceTable", "priceTable.findMany", "price_tables", "PARAMETRO(client)", "×1"),
        reason: "priceTable: mesma leitura de tabelas publicadas e ativas, com tenant_id, movida para loadDailyRows; client recebe a mesma transação do chamador.",
      }],
      [k("L1", "src/modules/charging/charge-prisma.repository.ts", "-.loadAuctionTariffResolver", "tx.tariff", "tariff.findMany", "tariffs", "PARAMETRO(tx)", "×1"), {
        key: k("L1", "src/modules/tariffs/daily-tariff-book.ts", "-.loadDailyRows", "client.tariff", "tariff.findMany", "tariffs", "PARAMETRO(client)", "×1"),
        reason: "tariff: mesma leitura DAILY ativa, sem cliente e com tenant_id, movida para loadDailyRows; client recebe a mesma transação do chamador.",
      }],
    ]);
    for (const [index, key] of congelado.entries()) {
      const leitura = leiturasDiaria.get(key);
      if (leitura?.reason) congelado[index] = leitura.key;
    }
    congelado.push(...NOVAS_B_FROTA_TRACCAR_KM.keys());
    // A marca vigente passou para o helper readMarks no vagão fiscal.
    const leituraAnterior = k("L1", "src/modules/group-panel/group-panel.prisma.ts", "PrismaGroupManagerMarksReader.listMarksForActor", "tx.economicGroupManager", "economicGroupManager.findMany", "economic_group_managers", "$TRANSACTION-SEM-SETTER-PROVADO", "×1");
    assert.ok(NOVAS.has(leituraAnterior));
    const indiceAnterior = congelado.indexOf(leituraAnterior);
    assert.notEqual(indiceAnterior, -1);
    congelado.splice(indiceAnterior, 1);
    const escopoAnterior = k("L2", "src/modules/work-orders/work-order-scope.ts", "new PrismaWorkOrderRepository(tx)", "PARAMETRO(tx)", "×1");
    assert.ok(NOVAS.has(escopoAnterior));
    const indiceEscopo = congelado.indexOf(escopoAnterior);
    assert.notEqual(indiceEscopo, -1);
    congelado.splice(indiceEscopo, 1);
    // PROVF2: rotate passou a ler a conexão pelo helper lockConnection.
    const conexaoAnterior = k("L1", "src/modules/provider-connections/provider-store.ts", "ProviderStore.rotate", "tx", "RAW-SQL($queryRaw)", "provider_connections", "PARAMETRO(tx de callback de run)", "×1");
    assert.ok(NOVAS.has(conexaoAnterior));
    const indiceConexaoAnterior = congelado.indexOf(conexaoAnterior);
    assert.notEqual(indiceConexaoAnterior, -1);
    congelado.splice(indiceConexaoAnterior, 1);
    congelado.push(...NOVAS_APOS_CONVERSAO.keys());
    congelado.sort();
    const semMotivoNovas = setDiff(headKeys, congelado);
    const semMotivoSumidas = setDiff(congelado, headKeys);

    assert.deepEqual(
      { novasSemMotivo: semMotivoNovas, sumidasSemMotivo: semMotivoSumidas },
      { novasSemMotivo: [], sumidasSemMotivo: [] },
      "o inventário do head mudou sem atualização consciente do congelado (motivo por chave em NOVAS/SUMIDAS)",
    );
  });

  for (const fixture of fixtures) {
    await t.test(`forma ${fixture} → o gerador a põe no inventário (+≥1 chave)`, () => {
      const attributed = withMutants.keys.filter((key) => key.includes(`\tsrc/modules/zz-mut/${fixture}\t`));
      assert.ok(attributed.length >= 1, `a forma ${fixture} passou VERDE pelo gerador (0 chaves) — defeito do gerador`);
    });
  }

  await t.test("L0 exato: tabela qualificada e model sem @@map entram por nome", () => {
    const base = runGenerator([]);
    const f2 = runGenerator([
      "--schema-extra", path.join(FIXTURES_DIR, "c2-f2-schema.prisma"),
      "--migration-extra", path.join(FIXTURES_DIR, "c2-f2-migration.sql"),
      "--mutant", path.join(FIXTURES_DIR, "c2-f2-reader.fixture.tsx"),
    ]);
    assert.equal(f2.status, 0, `o gerador das grafias C3-F2 falhou:\n${f2.stderr}`);
    assert.equal(f2.stderr, "");
    // B-ASS-08 (M5): 120 → 123 — exatamente as 3 tabelas FORCE novas (billing_outbox, subscription_statement_invoices,
    // subscription_statement_charges) e os 3 models delas; as 3 globais da M5 (webhook_events, statement_refs,
    // invoice_sequences) não têm RLS e não entram no L0.
    // B-ASS-09 (M6): 123 → 124 — exatamente a 1 tabela FORCE nova (economic_group_members) e o model dela; as 2 globais da M6
    // (economic_groups, platform_fx_rates) não têm RLS e não entram no L0.
    // B-APROVACOES-DURAVEIS (item 67): 124 → 125 — exatamente a 1 tabela FORCE nova (operational_approvals) e o model dela.
    // B-APP-ORG-2S (S1) 125 → 126 — exatamente a tabela FORCE nova user_creation_log.
    // B-GRUPO-GESTOR (1a, migração autorizada pelo dono, Emenda 2 §2.3): 126 → 128 — exatamente as 2 tabelas FORCE novas
    // (economic_group_managers e user_deactivation_requests) e os 2 models delas.
    // B-EVIDENCIA-INDICE (F1, migração 20261127000000_add_mobile_evidences autorizada pelo dono): 129 → 130 —
    // exatamente a 1 tabela FORCE nova (mobile_evidences) e o model dela (MobileEvidence).
    // B-LEG-M12-06 (D-MIG-TIPOS-VEICULO-A-E-B): 130 → 131 — exatamente a 1 tabela FORCE nova (vehicle_types) e o model dela (VehicleType).
    // B-LEG-M01-07: 131 → 132 — exatamente a tabela FORCE nova impound_process_documents e o model
    // ImpoundProcessDocument, que guarda atos versionados e imutáveis por organização.
    // B-LEG-M01-08: 132 → 133 — exatamente a tabela FORCE nova impound_received_documents e o model
    // ImpoundReceivedDocument (ofícios recebidos pelo processo; anular nunca apaga).
    // B-LEG-M01-10 (migração 20261130000000_b_leg_m01_10_yard_fiscal_and_price_sheet): 133 → 135 —
    // exatamente as 2 tabelas FORCE novas (yard_price_sheets e yard_price_sheet_items) e os 2 models delas.
    // B-LEG-M14-02 (migração 20261201000000_add_legacy_archive): 135 → 138 — exatamente as 3 tabelas FORCE novas
    // (historical_records, historical_attachments, historical_links) e os 3 models delas.
    // B-LEG-M14-04 (migração 20261201170000_add_legacy_import_map): 138 → 140 — exatamente as 2 tabelas FORCE novas
    // (legacy_import_batches, legacy_record_maps) e os 2 models delas.
    // B-LEG-M11-02 (migração 20261201180000_add_legacy_user_reconciliation): 140 → 141 — exatamente a tabela
    // FORCE nova legacy_user_reconciliations e o model LegacyUserReconciliation.
    // B-LEG-M12-01 (migração 20261202000000_add_geographic_codes): 141 → 142 — exatamente a tabela FORCE nova
    // geographic_codes e o model GeographicCode.
    // B-LEG-M14-06 (migração 20261201190000_add_legacy_import_issue): 142 → 143 — exatamente a tabela
    // FORCE nova legacy_import_issues e o model LegacyImportIssue.
    // B-LEG-M11-03 (migração 20261201190000_add_user_permission_grants): 143 → 144 — exatamente a tabela
    // FORCE nova user_permission_grants e o model UserPermissionGrant.
    const baseCensus = l0Census(base.stdout);
    const fixtureCensus = l0Census(f2.stdout);
    const fixtureTables = ["C2ForceDefault", "c2_force_control", "c2_force_qualified"];
    assert.deepEqual(setDiff(fixtureCensus.enable, baseCensus.enable).sort(), [...fixtureTables].sort());
    assert.deepEqual(setDiff(fixtureCensus.force, baseCensus.force).sort(), [...fixtureTables].sort());
    assert.deepEqual(
      setDiff(
        fixtureCensus.accessors.map(({ table }) => table),
        baseCensus.accessors.map(({ table }) => table),
      ).sort(),
      [...fixtureTables].sort(),
    );
    // B-LEG-M11-04 acrescenta user_access_scopes; a comparação nominal derivada acima a incorpora
    // sem voltar a congelar a cardinalidade total.
    // B-LEG-M12-02 acrescenta holiday_dates; a mesma comparação nominal derivada incorpora a tabela
    // FORCE nova sem reintroduzir o total congelado.
    // B-LEG-M12-07 acrescenta financial_institutions; a mesma comparação nominal incorpora a tabela
    // FORCE com tenant opcional sem reintroduzir o total congelado da main.
    // B-LEG-M12-10 acrescenta faq_items e reference_documents; a comparação nominal derivada incorpora
    // as duas tabelas FORCE e os models FaqItem e ReferenceDocument sem congelar cardinalidade.
    // B-LEG-M14-12 acrescenta legacy_retention_orders; a comparação nominal derivada acima a incorpora.
    for (const accessor of ["c2ForceQualified.findMany", "c2ForceDefault.findMany", "c2ForceControl.findMany"]) {
      assert.ok(f2.keys.some((key) => key.includes(`\t${accessor}\t`)), `${accessor} precisa entrar no inventário`);
    }
  });

  await t.test("'sumida': a fábrica do sítio 7 trocada por fora → novas=1 sumidas=1", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "san3-05-sumida-"));

    try {
      const original = readFileSync(path.join(REPO_ROOT, SITE_7), "utf8");
      const mutated = original.replace(
        "new PrismaCloudCostAllocationRepository(prisma)",
        "new PrismaCloudCostAllocationRepository(prisma as never)",
      );
      assert.notEqual(mutated, original, "a âncora da fábrica do sítio 7 não casou — o override seria vacuamente igual");

      const overrideFile = path.join(dir, "site7.ts");
      writeFileSync(overrideFile, mutated);

      const overridden = runGenerator(["--override", `${SITE_7}=${overrideFile}`]);
      assert.equal(overridden.status, 0, `o gerador (head + override) falhou:\n${overridden.stderr}`);

      const novas = setDiff(overridden.keys, headKeys);
      const sumidas = setDiff(headKeys, overridden.keys);

      assert.equal(novas.length, 1, `novas: ${JSON.stringify(novas)}`);
      assert.equal(sumidas.length, 1, `sumidas: ${JSON.stringify(sumidas)}`);
      assert.equal(
        sumidas[0],
        k("L2", SITE_7, "new PrismaCloudCostAllocationRepository(prisma)", "CRU", "×1"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("T-A25 nenhuma permissao nova para o carregador M08", () => {
  const catalog = readFileSync(path.join(REPO_ROOT, "src/modules/core-saas/permissions/catalog.ts"), "utf8");
  assert.doesNotMatch(catalog, /["'`]legacy:m08:[^"'`]+["'`]/);
});

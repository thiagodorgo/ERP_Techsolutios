import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { EconomicGroupManager, PrismaClient } from "@prisma/client";

import { openPrismaKit } from "./helpers/ass-08c3-prisma-kit.js";
import { businessDateAtRequest } from "./helpers/business-date.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import { seedPaymentProviderConnection } from "./helpers/referenced-payment-intent-seed.js";

// -----------------------------------------------------------------------------------------------
// B-SAN3-05 — T10, T11a–d e T12 do plano v3 (item 10 do gate vendável): as leituras e escritas de PLATAFORMA
// sobre tabelas FORCE ROW LEVEL SECURITY rodam por organização, sob o contexto dela, e somam.
//
// PAPEL DO BANCO: o efêmero do arnês (`createEphemeralRole`: NOSUPERUSER NOBYPASSRLS, só DML), com a postura
// ASSERIDA por execução. A semeadura e a limpeza usam a conexão administrativa. Sob `postgres` (dev/CI) todo
// teste de política ficaria verde para sempre — é por isso que o diferencial existe.
//
// JANELA HISTÓRICA EXCLUSIVA POR PROCESSO (F2-03): cada execução sorteia um bloco não sobreposto de 32 dias
// entre os anos 1000 e 9760. Assim, processos paralelos não disputam o "run mais recente" dos resumos globais,
// e os valores esperados continuam EXATOS (soma 50), não só "iguais".
//
// T11 — A PROPRIEDADE DO ITEM 10 sobre a superfície FECHADA de plataforma (§2.3 do plano): para cada rota e job
// de plataforma que toca tabela FORCE sem tenant, o corpo devolvido (ou o efeito gravado) sob o papel sem bypass
// é IGUAL ao devolvido sob superusuário, com o mesmo seed. UM app só: o singleton `src/database/prisma.ts`
// recebe (antes de qualquer import do app) um client ROTEADO que delega ao client da vez — o administrativo ou
// o efêmero —, e o JWT é de `platform_admin` (CE-G2). A superfície é ENUMERADA DO ROUTER EM RUNTIME: toda rota
// registrada sob `/api/v1/platform` tem de estar na lista fechada abaixo, com etiqueta e tabelas — e as tabelas
// declaradas têm o FORCE conferido no catálogo. Rota nova sem etiqueta = vermelho.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

const DIA_MS = 24 * 60 * 60 * 1_000;
const SLOT_JANELA = Number.parseInt(randomUUID().replaceAll("-", "").slice(0, 12), 16) % 100_000;
const JANELA_BASE_MS = Date.UTC(1000, 0, 1) + SLOT_JANELA * 32 * DIA_MS;
const iso = (offsetMs: number): string => new Date(JANELA_BASE_MS + offsetMs).toISOString();
const data = (offsetDias: number): string => iso(offsetDias * DIA_MS).slice(0, 10);
const JANELA_INICIO = iso(0);
const JANELA_FIM = iso(DIA_MS - 1);
const MES_INICIO = JANELA_INICIO;
const MES_FIM = JANELA_FIM;
const DAILY_INICIO = iso(9 * DIA_MS);
const DAILY_FIM = iso(19 * DIA_MS + DIA_MS - 1);
const DAILY_B = data(13);
const DAILY_A = data(14);
// B-ASS-09 — o mês da visão: anterior a qualquer janela sorteada (anos 1000–9760), então nenhuma run nem demonstrativo de
// outra suíte cai nele; o vínculo de A ao grupo S vale nele (desde 0999-01-01).
const PERIODO_VISAO = "0999-03";

type Etiqueta = "FORCE-SEM-TENANT" | "FORCE-POR-TENANT" | "SEM-FORCE";
type Superficie = { readonly etiqueta: Etiqueta; readonly tabelas: readonly string[]; readonly nota: string };

const S = (etiqueta: Etiqueta, tabelas: readonly string[], nota: string): Superficie => ({ etiqueta, tabelas, nota });
const P = "/api/v1/platform";
/** B-ASS-08b — o prefixo da rota de infra do webhook de cobrança (montada em src/app.ts sob /api/v1, antes do parser e de
 * qualquer ator; fora de /api/v1/platform, por isso entra no filtro do T11g pelo próprio prefixo). */
const WEBHOOK = "/api/v1/webhooks/billing";

// A superfície FECHADA (§2.3 do plano), rota a rota — enumerada da fonte e conferida contra o router em runtime.
const SUPERFICIE: ReadonlyMap<string, Superficie> = new Map([
  [`GET ${P}/cloud-usage/summary`, S("FORCE-SEM-TENANT", ["cloud_usage_events"], "S1 — T11a")],
  [`GET ${P}/cloud-usage/tenants/:tenantId/summary`, S("FORCE-POR-TENANT", ["cloud_usage_events"], "withTenantRls (filtro com tenantId)")],
  [`GET ${P}/cloud-usage/tenants/:tenantId/daily`, S("FORCE-POR-TENANT", ["cloud_usage_daily_aggregates"], "S4 — controle do T11d")],
  [`GET ${P}/overview`, S("FORCE-POR-TENANT", ["users"], "S4 — controle do T11d (listUsersForTenant sob withTenantRls)")],
  [`GET ${P}/tenants/:tenantId/provider-change-confirmers`, S("FORCE-POR-TENANT", ["provider_change_confirmers"], "lista confirmadores sob withTenantRls na organização alvo")],
  [`POST ${P}/tenants/:tenantId/provider-change-confirmers`, S("FORCE-POR-TENANT", ["provider_change_confirmers", "users", "audit_logs"], "valida conta ativa, designa e audita sob withTenantRls; tenants e platform_audit_logs são globais")],
  [`POST ${P}/tenants/:tenantId/provider-change-confirmers/:confirmerId/revoke`, S("FORCE-POR-TENANT", ["provider_change_confirmers", "audit_logs"], "revoga e audita sob withTenantRls; tenants e platform_audit_logs são globais")],
  [`GET ${P}/tenants/:tenantId/detail`, S("FORCE-POR-TENANT", ["users", "tenant_subscriptions", "tenant_subscription_addons"], "usuários e assinatura sob withTenantRls")],
  [`GET ${P}/cloud-cost-allocations/runs/:runId/tenant-allocations`, S("FORCE-POR-TENANT", ["tenant_cloud_cost_allocations"], "S4 — controle do T11d (B-O6R-06)")],
  // B-EVIDENCIA-INDICE (F1): `mobile_evidences` entra na base derivada de storage do rateio (5ª posição de
  // STORAGE_INVENTORY_MODELS), então a varredura por organização passa a ler também essa tabela FORCE.
  [`POST ${P}/cloud-cost-allocations/runs`, S("FORCE-POR-TENANT", ["tenant_cloud_cost_allocations", "cloud_usage_events", "audit_logs", "users", "checklist_attachments", "work_order_attachments", "attachments", "damage_attachments", "mobile_evidences"], "forEachTenantRls (B-O6R-06; bases derivadas B-SAN3-03)")],
  [`GET ${P}/cloud-cost-allocations/summary`, S("FORCE-POR-TENANT", ["tenant_cloud_cost_allocations"], "listTenantAllocations por organização (B-O6R-06)")],
  [`GET ${P}/cloud-cost-allocations/runs`, S("SEM-FORCE", ["cloud_cost_allocation_runs"], "excluída")],
  [`GET ${P}/cloud-cost-allocations/runs/:runId`, S("SEM-FORCE", ["cloud_cost_allocation_runs"], "excluída")],
  [`GET ${P}/cloud-costs/imports`, S("SEM-FORCE", ["cloud_cost_imports"], "excluída")],
  [`GET ${P}/cloud-costs/imports/:importId`, S("SEM-FORCE", ["cloud_cost_imports"], "excluída")],
  [`POST ${P}/cloud-costs/imports/manual-csv`, S("SEM-FORCE", ["cloud_cost_imports", "cloud_cost_line_items", "cloud_cost_allocation_runs"], "excluída; a importação cria a run do rateio automático (B-ASS-09a) e enfileira o job, que tem diferencial próprio (P-SAN3-05-LISTA-SEM-ALLOCATION-RUNS, fechada pelo B-ASS-09)")],
  [`GET ${P}/cloud-costs/line-items`, S("SEM-FORCE", ["cloud_cost_line_items"], "excluída")],
  [`GET ${P}/cloud-costs/summary`, S("SEM-FORCE", ["cloud_cost_line_items"], "excluída")],
  // B-LEG-M05-01 F2: taxa versionada por organização. O cadastro da organização é global.
  [`GET ${P}/tenants/:tenantId/payout-share-rate`, S("FORCE-POR-TENANT", ["platform_payout_share_rates"], "findActive sob withTenantRls")],
  [`GET ${P}/tenants/:tenantId/payout-share-rate/versions`, S("FORCE-POR-TENANT", ["platform_payout_share_rates"], "listVersions sob withTenantRls")],
  [`POST ${P}/tenants/:tenantId/payout-share-rate/versions`, S("FORCE-POR-TENANT", ["platform_payout_share_rates", "platform_payout_share_action_receipts", "audit_logs"], "withVersionCreate grava versão, recibo e auditoria sob withTenantRls")],
  [`POST ${P}/tenants/:tenantId/payout-share-rate/versions/:rateId/activate`, S("FORCE-POR-TENANT", ["platform_payout_share_rates", "platform_payout_share_action_receipts", "audit_logs"], "withVersionChange ativa versão e grava recibo e auditoria sob withTenantRls")],
  [`POST ${P}/tenants/:tenantId/payout-share-rate/versions/:rateId/contract-approval`, S("FORCE-POR-TENANT", ["platform_payout_share_rates", "platform_payout_share_action_receipts", "audit_logs"], "withVersionChange grava aprovação contratual, recibo e auditoria sob withTenantRls")],
  [`GET ${P}/billing/additional-services`, S("SEM-FORCE", ["additional_service_catalog_items"], "B-LEG-M13-08e: catálogo global de serviços")],
  [`POST ${P}/billing/additional-services`, S("SEM-FORCE", ["additional_service_catalog_items"], "B-LEG-M13-08e: criação no catálogo global")],
  [`PATCH ${P}/billing/additional-services/:code`, S("SEM-FORCE", ["additional_service_catalog_items"], "B-LEG-M13-08e: atualização no catálogo global")],
  [`GET ${P}/billing/plans`, S("SEM-FORCE", ["subscription_plans", "subscription_plan_versions"], "catálogo global")],
  [`GET ${P}/billing/plans/summary`, S("SEM-FORCE", ["subscription_plans", "subscription_plan_versions"], "catálogo global; a leitura tenant-scoped tem prova própria no B-ASS-02")],
  [`GET ${P}/billing/plans/:planId`, S("SEM-FORCE", ["subscription_plans", "subscription_plan_versions"], "catálogo global")],
  [`GET ${P}/billing/plans/:planId/versions`, S("SEM-FORCE", ["subscription_plan_versions"], "catálogo global")],
  [`POST ${P}/billing/plans`, S("SEM-FORCE", ["subscription_plans"], "catálogo global")],
  [`PATCH ${P}/billing/plans/:planId`, S("SEM-FORCE", ["subscription_plans", "subscription_plan_versions"], "catálogo global")],
  [`POST ${P}/billing/plans/:planId/versions`, S("SEM-FORCE", ["subscription_plans", "subscription_plan_versions"], "catálogo global; a ressincronização condicional tem prova própria no B-ASS-02")],
  [`GET ${P}/tenants/:tenantId/vehicle-connect/:environment`, S("FORCE-POR-TENANT", ["platform_payout_share_rates", "vehicle_connect_binding_versions"], "percentual e vínculo da conta sob withTenantRls")],
  // Modo do mapa do app por grupo econômico: configuração global, só do administrador da plataforma.
  [`GET ${P}/mobile-navigation`, S("SEM-FORCE", ["economic_groups", "economic_group_navigation_settings"], "configuração global por grupo econômico")],
  [`PUT ${P}/mobile-navigation/:groupId`, S("SEM-FORCE", ["economic_groups", "economic_group_navigation_settings", "platform_audit_logs"], "grava o modo do grupo e a auditoria global na mesma transação")],
  [`GET ${P}/vehicle-margins`, S("FORCE-POR-TENANT", ["platform_payout_share_rates", "impound_manual_settlements", "impound_processes"], "recebido por fora de uma organização, sob withTenantRls")],
  [`GET ${P}/billing/tenants/:tenantId/subscription`, S("FORCE-POR-TENANT", ["tenant_subscriptions", "tenant_subscription_addons"], "withTenantRls")],
  [`GET ${P}/billing/tenants/:tenantId/subscription/history`, S("FORCE-POR-TENANT", ["tenant_subscriptions", "tenant_subscription_addons"], "withTenantRls")],
  [`PUT ${P}/billing/tenants/:tenantId/subscription`, S("FORCE-POR-TENANT", ["tenant_subscriptions", "tenant_subscription_addons"], "withTenantRls")],
  [`DELETE ${P}/billing/tenants/:tenantId/subscription`, S("FORCE-POR-TENANT", ["tenant_subscriptions", "tenant_subscription_addons"], "withTenantRls")],
  [`GET ${P}/billing/tenants/:tenantId/usage`, S("FORCE-POR-TENANT", ["tenant_usage_daily"], "withTenantRls (medição diária do B-ASS-03)")],
  [`GET ${P}/billing/statements`, S("FORCE-POR-TENANT", ["subscription_statements"], "listStatements sob withTenantRls (B-ASS-04)")],
  [`GET ${P}/billing/statements/:statementId`, S("FORCE-POR-TENANT", ["subscription_statements", "subscription_statement_payments", "subscription_credits"], "findStatement + pagamentos + créditos sob withTenantRls")],
  [`POST ${P}/billing/statements/close`, S("FORCE-POR-TENANT", ["subscription_statements", "audit_logs"], "fechamento manual: INSERT … ON CONFLICT + FOR UPDATE sob withTenantRls")],
  [`POST ${P}/billing/statements/:statementId/reopen`, S("FORCE-POR-TENANT", ["subscription_statements", "audit_logs"], "FOR UPDATE sob withTenantRls")],
  [`PATCH ${P}/billing/statements/:statementId/adjustment`, S("FORCE-POR-TENANT", ["subscription_statements", "audit_logs"], "FOR UPDATE sob withTenantRls")],
  [`POST ${P}/billing/statements/:statementId/payments`, S("FORCE-POR-TENANT", ["subscription_statements", "subscription_statement_payments", "audit_logs"], "baixa manual sob withTenantRls")],
  [`POST ${P}/billing/statements/:statementId/payments/:paymentId/reverse`, S("FORCE-POR-TENANT", ["subscription_statements", "subscription_statement_payments", "audit_logs"], "estorno manual sob withTenantRls")],
  [`POST ${P}/billing/statements/:statementId/cancel`, S("FORCE-POR-TENANT", ["subscription_statements", "audit_logs"], "FOR UPDATE sob withTenantRls")],
  [`GET ${P}/billing/credits`, S("FORCE-POR-TENANT", ["subscription_credits"], "listCredits sob withTenantRls")],
  [`POST ${P}/billing/credits/:creditId/apply`, S("FORCE-POR-TENANT", ["subscription_credits", "subscription_statements", "audit_logs"], "FOR UPDATE do crédito e do demonstrativo sob withTenantRls")],
  [`POST ${P}/billing/credits/:creditId/write-off`, S("FORCE-POR-TENANT", ["subscription_credits", "audit_logs"], "FOR UPDATE do crédito sob withTenantRls")],
  [`GET ${P}/billing/tenants/:tenantId/billing-profile`, S("FORCE-POR-TENANT", ["tenant_billing_profiles"], "perfil de cobrança sob withTenantRls")],
  [`PUT ${P}/billing/tenants/:tenantId/billing-profile`, S("FORCE-POR-TENANT", ["tenant_billing_profiles", "audit_logs"], "upsert por tenant_id sob withTenantRls")],
  // B-ASS-08c1b (Emenda 2.2 §2): a cobrança do operador e a revisão da fila. A lista leva só as tabelas com FORCE (o T11g as
  // confere no catálogo); as GLOBAIS que a rota também toca vão nomeadas na nota. O inventário, com arquivo:linha, está no diário.
  [`POST ${P}/billing/statements/:statementId/charge`, S("FORCE-POR-TENANT", ["subscription_statements", "subscription_statement_charges", "billing_outbox"], "requestChargeCreate sob withTenantRlsBudget, o demonstrativo travado primeiro; globais: billing_provider_configs (paymentProviderOn) e billing_statement_refs (putRefInTx)")],
  [`POST ${P}/billing/statements/:statementId/charge/cancel`, S("FORCE-POR-TENANT", ["subscription_statements", "billing_outbox", "subscription_statement_charges", "audit_logs"], "requestChargeCancel sob withTenantRlsBudget, o demonstrativo travado primeiro e a trilha no mesmo tx")],
  [`POST ${P}/billing/statements/:statementId/charge/cancel-unknown`, S("FORCE-POR-TENANT", ["subscription_statements", "billing_outbox", "subscription_statement_charges", "audit_logs"], "requestUnknownChargeCancel sob withTenantRlsBudget (F7), o demonstrativo travado primeiro e a trilha no mesmo tx")],
  // B-ASS-08c2 (plano §4.9, §4.17): o /invoice do operador (o demonstrativo travado primeiro; a fila e a nota no mesmo tx) e o
  // backlog da nota (uma leitura). As GLOBAIS que o /invoice também toca vão nomeadas na nota.
  [`POST ${P}/billing/statements/:statementId/invoice`, S("FORCE-POR-TENANT", ["subscription_statements", "billing_outbox", "subscription_statement_invoices"], "requestInvoiceIssue sob withTenantRls, o demonstrativo travado primeiro; globais: billing_provider_configs (invoiceIntentsNow) e billing_statement_refs (putRefInTx)")],
  [`GET ${P}/billing/invoices/backlog`, S("FORCE-POR-TENANT", ["subscription_statements", "billing_outbox", "subscription_statement_invoices"], "listInvoiceBacklog sob withTenantRls, uma leitura sem trava")],
  [`GET ${P}/billing/statements/:statementId/charges`, S("FORCE-POR-TENANT", ["subscription_statements", "subscription_statement_charges"], "findStatement e listByStatement sob withTenantRls; global: billing_provider_configs (createChannelRuntime)")],
  [`GET ${P}/billing/outbox`, S("FORCE-POR-TENANT", ["billing_outbox"], "listForTenant sob withTenantRls, com o tenant_id no predicado; global: billing_provider_configs (createChannelRuntime)")],
  [`POST ${P}/billing/outbox/:id/resolve`, S("FORCE-POR-TENANT", ["subscription_statements", "billing_outbox", "audit_logs"], "resolve sob withTenantRlsBudget (FOR UPDATE OF s) e a trilha no mesmo tx; global: billing_provider_configs (createChannelRuntime)")],
  [`POST ${P}/billing/outbox/:id/retry`, S("FORCE-POR-TENANT", ["subscription_statements", "billing_outbox"], "retryByOperator sob withTenantRlsBudget (FOR UPDATE OF s); global: billing_provider_configs (createChannelRuntime)")],
  [`POST ${P}/billing/outbox/:id/confirm-cancelled`, S("FORCE-POR-TENANT", ["subscription_statements", "billing_outbox", "subscription_statement_charges", "audit_logs"], "R-PLAT-TENANT-CORPO: confirmação do operador sob withTenantRlsBudget, demonstrativo e fila travados; sem rede")],
  // B-ASS-09: a visão de custo × assinatura, o câmbio do mês e os grupos. `platform_fx_rates` e `economic_groups` são GLOBAIS
  // (sem RLS); `economic_group_members` é da organização, sob RLS FORCE, e só se lê e grava por `forEachTenantRls`. A rota
  // FORCE nomeia só as tabelas FORCE que toca; cada uma tem cenário próprio nos dois papéis (T11e).
  [`GET ${P}/billing/overview`, S("FORCE-POR-TENANT", ["economic_group_members", "tenant_subscriptions", "tenant_subscription_addons", "subscription_statements"], "visão: vínculos, assinatura e demonstrativo de cada organização sob forEachTenantRls/withTenantRls (B-ASS-09)")],
  [`GET ${P}/billing/fx-rates`, S("SEM-FORCE", ["platform_fx_rates"], "câmbio do mês: tabela global (M6)")],
  [`PUT ${P}/billing/fx-rates/:month`, S("SEM-FORCE", ["platform_fx_rates", "platform_audit_logs"], "versão nova do câmbio sob LOCK TABLE e trilha de plataforma (M6)")],
  [`GET ${P}/billing/economic-groups`, S("FORCE-POR-TENANT", ["economic_group_members"], "a contagem de membros lê os vínculos de cada organização sob forEachTenantRls (B-ASS-09)")],
  [`POST ${P}/billing/economic-groups`, S("FORCE-POR-TENANT", ["auth_identity_links", "users", "economic_group_managers", "audit_logs"], "F20: valida a conta de origem, registra a trilha da organização e concede a gestão no contexto da plataforma; economic_groups e platform_audit_logs são globais")],
  [`GET ${P}/billing/economic-groups/:groupId`, S("FORCE-POR-TENANT", ["economic_group_members"], "membros vigentes e agendados sob forEachTenantRls (B-ASS-09)")],
  [`PATCH ${P}/billing/economic-groups/:groupId`, S("FORCE-POR-TENANT", ["economic_group_members"], "renomeia o grupo global e relê a contagem de membros sob forEachTenantRls (B-ASS-09)")],
  [`DELETE ${P}/billing/economic-groups/:groupId`, S("FORCE-POR-TENANT", ["economic_group_members"], "a exclusão confere membro vigente ou agendado sob forEachTenantRls (B-ASS-09)")],
  [`PUT ${P}/billing/economic-groups/:groupId/members`, S("FORCE-POR-TENANT", ["economic_group_members", "audit_logs"], "a troca de vínculos e a trilha da organização na mesma transação, por forEachTenantRls (B-ASS-09)")],
  [`GET ${P}/billing/economic-groups/:groupId/history`, S("FORCE-POR-TENANT", ["economic_group_members"], "todas as linhas do grupo sob forEachTenantRls (B-ASS-09)")],
  [`GET ${P}/billing/economic-groups/:groupId/managers`, S("FORCE-POR-TENANT", ["economic_group_managers", "auth_identity_links", "users", "economic_group_members"], "lista a marca e as contas da identidade em cada organização vigente do grupo sob contexto próprio (B-GRUPO-GESTOR, Emenda 3)")],
  [`POST ${P}/billing/economic-groups/:groupId/managers`, S("FORCE-POR-TENANT", ["economic_group_managers", "auth_identity_links", "users", "economic_group_members"], "valida grupo, identidade e conta ativa antes de gravar a marca na organização platform (B-GRUPO-GESTOR, Emenda 3)")],
  [`DELETE ${P}/billing/economic-groups/:groupId/managers/:managerId`, S("FORCE-POR-TENANT", ["economic_group_managers", "auth_identity_links", "users", "economic_group_members"], "resolve a marca pela organização platform e encerra a concessão sob o mesmo contexto (B-GRUPO-GESTOR, Emenda 3)")],
  // B-ASS-05: o cofre e a configuração dos provedores tocam só as 3 tabelas GLOBAIS da M4 (sem tenant_id, sem RLS).
  [`GET ${P}/billing/providers`, S("SEM-FORCE", ["billing_provider_configs", "billing_provider_credentials"], "configuração e resumo das credenciais: tabelas globais da plataforma (M4)")],
  [`GET ${P}/billing/providers/:provider`, S("SEM-FORCE", ["billing_provider_configs", "billing_provider_credentials"], "configuração e resumo das credenciais: tabelas globais da plataforma (M4)")],
  [`PUT ${P}/billing/providers/:provider`, S("SEM-FORCE", ["billing_provider_configs", "platform_audit_logs"], "upsert da configuração global e trilha de plataforma (M4)")],
  [`PUT ${P}/billing/providers/:provider/credentials`, S("SEM-FORCE", ["billing_provider_credentials", "platform_audit_logs"], "cofre global (M4): grava a credencial cifrada e a trilha")],
  [`POST ${P}/billing/providers/:provider/test-connection`, S("SEM-FORCE", ["billing_provider_configs", "billing_provider_credentials", "platform_audit_logs"], "teste de conexão e trilha em tabelas globais; a rede é provada no teste-dono")],
  [`POST ${P}/billing/providers/:provider/register-webhook`, S("SEM-FORCE", ["billing_provider_configs", "billing_provider_credentials", "platform_audit_logs"], "registro do webhook e trilha em tabelas globais")],
  [`POST ${P}/billing/providers/:provider/enable`, S("SEM-FORCE", ["billing_provider_configs", "billing_provider_credentials", "platform_audit_logs"], "enable sob trava da configuração global e trilha de plataforma")],
  [`POST ${P}/billing/providers/:provider/disable`, S("SEM-FORCE", ["billing_provider_configs", "platform_audit_logs"], "disable idempotente da configuração global e trilha de plataforma")],
  [`POST ${P}/billing/vault/rotate`, S("SEM-FORCE", ["billing_provider_credentials", "platform_audit_logs"], "rotação da chave do cofre global (M4)")],
  // B-LEG-M05-11 F2: fila e tarifas são globais; o POST de tarifa também grava a trilha global.
  [`GET ${P}/billing/reconciliations`, S("FORCE-POR-TENANT", ["billing_provider_reconciliations"], "fila por organização de diferenças de tarifa (CA-957-01)")],
  [`GET ${P}/billing/reconciliations/:id`, S("FORCE-POR-TENANT", ["billing_provider_reconciliations"], "detalhe da fila por organização de diferenças de tarifa (CA-957-01)")],
  [`POST ${P}/billing/reconciliations/:id/decision`, S("FORCE-POR-TENANT", ["billing_provider_reconciliations", "billing_provider_reconciliation_decisions"], "decisão imutável da fila por organização, sem efeito monetário automático (CA-957-01)")],
  [`GET ${P}/billing/providers/:provider/tariffs`, S("SEM-FORCE", ["billing_provider_tariffs", "billing_provider_configs"], "tarifas e configuração globais do provedor (B-LEG-M05-11 F2)")],
  [`POST ${P}/billing/providers/:provider/tariffs`, S("SEM-FORCE", ["billing_provider_tariffs", "billing_provider_configs", "platform_audit_logs"], "nova tarifa global e trilha da plataforma (B-LEG-M05-11 F2)")],
  [`POST ${P}/tenants/:tenantId/vehicle-connect/:environment/test-connection`, S("SEM-FORCE", [], "desligada: sem sonda do provedor, recusa com 409 antes de ler o banco (conferido no cenário); ao ligar, vira FORCE com cenário")],
  [`GET ${P}/tenants`, S("SEM-FORCE", [], "PlatformTenantsRepository em memória — não toca o banco")],
  [`POST ${P}/tenants`, S("SEM-FORCE", [], "PlatformTenantsRepository em memória — não toca o banco")],
  [`GET ${P}/tenants/:tenantId`, S("SEM-FORCE", [], "PlatformTenantsRepository em memória — não toca o banco")],
  [`PATCH ${P}/tenants/:tenantId`, S("SEM-FORCE", [], "PlatformTenantsRepository em memória — não toca o banco")],
  [`PATCH ${P}/tenants/:tenantId/status`, S("SEM-FORCE", [], "PlatformTenantsRepository em memória — não toca o banco")],
  [`GET ${P}/tenants/:tenantId/fleet-access`, S("FORCE-POR-TENANT", ["users", "user_role_assignments", "roles", "user_permission_grants"], "F2b: pessoas, papéis e concessões lidos sob withTenantRls")],
  [`PUT ${P}/tenants/:tenantId/fleet-access/:userId`, S("FORCE-POR-TENANT", ["users", "user_permission_grants", "auth_sessions", "audit_logs"], "F2b: concessão, revogação de sessões e trilha sob withTenantRls")],
  [`DELETE ${P}/tenants/:tenantId/fleet-access/:userId`, S("FORCE-POR-TENANT", ["users", "user_permission_grants", "auth_sessions", "audit_logs"], "F2b: revogação, revogação de sessões e trilha sob withTenantRls")],
  [`GET ${P}/tenants/:tenantId/modules`, S("FORCE-POR-TENANT", ["tenant_subscriptions"], "a assinatura em vigor lida sob withTenantRls decide blocked_by_plan (B-PLANOS-MODULOS)")],
  [`PATCH ${P}/tenants/:tenantId/modules`, S("FORCE-POR-TENANT", ["tenant_subscriptions", "audit_logs"], "assinatura lida e trilha da organização gravada sob o GUC dela, 1ª instrução da transação (B-PLANOS-MODULOS)")],
  [`POST ${P}/tenants/:tenantId/admin-user`, S("SEM-FORCE", [], "PlatformTenantsRepository em memória — não toca o banco")],
  [`POST ${P}/tenants/:tenantId/admin-user/:userId/invite`, S("FORCE-POR-TENANT", ["users", "roles", "local_auth_credentials"], "reenvio do convite: o alvo, o perfil e a senha dele lidos sob o GUC da organização (#1240)")],
  // B-ASS-08b — a rota de INFRA do webhook dos provedores (fora de /api/v1, sem módulo, sem ator): também entra na lista
  // fechada, lida do router em runtime pelo prefixo `WEBHOOK` (T11g). Grava só a tabela GLOBAL de eventos; a organização sai
  // do NOSSO statement_id no job, nunca do corpo. Rota nova sob o prefixo sem etiqueta = vermelho.
  [`POST ${WEBHOOK}/:provider`, S("SEM-FORCE", ["billing_webhook_events"], "infra, sem módulo: o webhook dos provedores (B-ASS-08b)")],
]);

type EtiquetaJob = "FORCE-PLATAFORMA" | "FORA-DA-SUPERFICIE";
const JOBS: ReadonlyMap<string, EtiquetaJob> = new Map([
  ["aws-cur.import-cost-file", "FORA-DA-SUPERFICIE"],
  ["cloud-cost-allocation.run", "FORCE-PLATAFORMA"],
  ["checklist-attachment-postprocess", "FORA-DA-SUPERFICIE"],
  ["cloud-usage.aggregate-daily", "FORCE-PLATAFORMA"],
  ["subscription.measure-daily", "FORCE-PLATAFORMA"],
  ["subscription.close-statements", "FORCE-PLATAFORMA"],
  // B-ASS-08b — o canal de cobrança: os 4 tocam tabela FORCE de organização (billing_outbox, subscription_statement_charges,
  // subscription_statements e pagamentos) a partir das tabelas GLOBAIS de ids e eventos; cada um tem cenário executado abaixo.
  ["billing.dispatch-outbox", "FORCE-PLATAFORMA"],
  ["billing.reconcile-webhook", "FORCE-PLATAFORMA"],
  ["billing.poll-pending", "FORCE-PLATAFORMA"],
  ["billing.poll-settled", "FORCE-PLATAFORMA"],
  // O aviso atualiza user_email_changes sob o contexto e o filtro da organização do pedido.
  ["auth.email-change-notice", "FORA-DA-SUPERFICIE"],
  ["notification-dispatch", "FORA-DA-SUPERFICIE"],
  ["notifications.scan-due", "FORA-DA-SUPERFICIE"],
  ["audit-log-fanout", "FORA-DA-SUPERFICIE"],
  ["field-ops-event-fanout", "FORA-DA-SUPERFICIE"],
  ["impound.reconcile-removals", "FORA-DA-SUPERFICIE"],
  ["charging.accrue-daily", "FORA-DA-SUPERFICIE"],
  ["impound.notify-due", "FORA-DA-SUPERFICIE"],
  ["auction.lot-dispatch.prepare", "FORA-DA-SUPERFICIE"],
  ["auction.lot-dispatch.send", "FORA-DA-SUPERFICIE"],
  ["auction.lot-dispatch.consume-outbox", "FORA-DA-SUPERFICIE"],
  ["commissions.reconcile", "FORA-DA-SUPERFICIE"],
  // A limpeza do último ponto do carro apaga organização por organização, sob o contexto dela (b-mapa-carro-parado-db).
  ["vehicle-positions.cleanup", "FORA-DA-SUPERFICIE"],
]);

type Cenario = {
  tenantA: string;
  tenantB: string;
  usageSourceType: string;
  allocationRunId: string;
  allocationRunIds: string[];
  costImportId: string;
  ruleIds: string[];
  calculationRunIds: string[];
  subscriptionPlanId: string;
  subscriptionPlanCode: string;
  subscriptionValidFrom: () => string;
  grupoS: string;
  grupoT: string;
};

if (!connectionString) {
  test("san3-05: leituras de plataforma sob papel sem bypass exigem DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL (banco migrado) para executar T10–T12.",
  });
} else {
  test("B-SAN3-05 · T10–T12 — plataforma sob papel NOSUPERUSER NOBYPASSRLS soma o que o superusuário soma", { timeout: 600_000 }, async (t) => {
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = process.env.JWT_SECRET ?? "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const kit = await openPrismaKit(connectionString, "san305");
    t.after(() => kit.close());
    const admin: PrismaClient = kit.owner;
    const efemera = kit.role;
    const alvo: { atual: PrismaClient } = { atual: admin };
    (globalThis as { prisma?: unknown }).prisma = roteado(alvo);

    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const cenario: Cenario = {
      tenantA: "",
      tenantB: "",
      usageSourceType: `san3_05_${suffix}`,
      allocationRunId: "",
      allocationRunIds: [],
      costImportId: "",
      ruleIds: [],
      calculationRunIds: [],
      subscriptionPlanId: "",
      subscriptionPlanCode: "",
      // A data de negócio é uma leitura tardia: semear e requisitar consultam o relógio no próprio instante. Se a
      // preparação cruza a meia-noite em São Paulo, a PUT não reaproveita o dia anterior e não vira retroativa.
      subscriptionValidFrom: businessDateAtRequest(),
      grupoS: "",
      grupoT: "",
    };
    let server: Server | undefined;
    let identityF20: string | undefined;

    try {
      const postura = await efemera.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(postura, [{ rolsuper: false, rolbypassrls: false }], "o papel efêmero tem de ser NOSUPERUSER NOBYPASSRLS");

      await semear(admin, suffix, cenario);
      const tag = (tenantId: string): string => (tenantId === cenario.tenantA ? "A" : tenantId === cenario.tenantB ? "B" : `alheio:${tenantId}`);

      // ─────────────── T10 — A10 + A11: o repositório de uso, sob o papel sem bypass ───────────────
      await t.test("T10 · listEvents sem tenant soma os 5 eventos de 2 organizações, intercalados, em ordem (A10)", async () => {
        const { RlsPrismaCloudUsageRepository } = await import("../src/modules/cloud-usage/cloud-usage-prisma.repository.js");
        const eventosGlobais = await new RlsPrismaCloudUsageRepository(efemera.client).listEvents({
          periodStart: new Date(JANELA_INICIO),
          periodEnd: new Date(JANELA_FIM),
        });
        const events = eventosGlobais.filter((event) => event.tenantId === cenario.tenantA || event.tenantId === cenario.tenantB);

        assert.deepEqual(
          events.map((event) => `${tag(event.tenantId)}@${event.occurredAt.toISOString().slice(11, 13)}`),
          ["A@01", "B@02", "A@03", "B@04", "A@05"],
          "as duas organizações, na ordem de occurredAt (zero aqui = o defeito do item 10)",
        );
        assert.equal(events.reduce((total, event) => total + event.quantity, 0), 50);
      });

      await t.test("T10 · listDailyAggregates sem tenant devolve os 2 agregados por date asc (A11)", async () => {
        const { RlsPrismaCloudUsageRepository } = await import("../src/modules/cloud-usage/cloud-usage-prisma.repository.js");
        const agregadosGlobais = await new RlsPrismaCloudUsageRepository(efemera.client).listDailyAggregates({
          periodStart: new Date(DAILY_INICIO),
          periodEnd: new Date(DAILY_FIM),
        });
        const aggregates = agregadosGlobais.filter((aggregate) => aggregate.tenantId === cenario.tenantA || aggregate.tenantId === cenario.tenantB);

        assert.deepEqual(
          aggregates.map((aggregate) => `${tag(aggregate.tenantId)}@${aggregate.date}`),
          [`B@${DAILY_B}`, `A@${DAILY_A}`],
        );
      });

      // ─────────────── T11 — A12: a superfície fechada, super × efêmero, no MESMO app ───────────────
      const RouterCtor = createRequire(import.meta.url)("router") as { prototype: Record<string, (...args: unknown[]) => unknown> };
      const registros = new Map<object, { mounts: Array<{ path: string; handle: unknown }>; routes: Array<{ path: string; route: { methods: Record<string, boolean> } }> }>();
      const registro = (router: object) => {
        let entry = registros.get(router);
        if (!entry) {
          entry = { mounts: [], routes: [] };
          registros.set(router, entry);
        }
        return entry;
      };
      const originalUse = RouterCtor.prototype.use!;
      const originalRoute = RouterCtor.prototype.route!;
      RouterCtor.prototype.use = function use(this: object, ...args: unknown[]) {
        const hasPath = typeof args[0] === "string" || args[0] instanceof RegExp || Array.isArray(args[0]);
        const path = hasPath ? String(args[0]) : "/";
        for (const fn of (hasPath ? args.slice(1) : args).flat(Infinity)) registro(this).mounts.push({ path, handle: fn });
        return originalUse.apply(this, args);
      };
      RouterCtor.prototype.route = function route(this: object, ...args: unknown[]) {
        const created = originalRoute.apply(this, args) as { methods: Record<string, boolean> };
        registro(this).routes.push({ path: String(args[0]), route: created });
        return created;
      };

      const [
        { createApp },
        { signAccessToken },
        { PrismaCoreSaasService },
        { PrismaCoreSaasStore },
        { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
        { prisma: singleton },
        { getDefaultJobRegistry, resetDefaultJobRegistryForTests },
      ] = await Promise.all([
        import("../src/app.js"),
        import("../src/modules/auth/index.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
        import("../src/database/prisma.js"),
        import("../src/infra/jobs/job.registry.js"),
      ]);

      const { runSubscriptionMeasureDaily, runSubscriptionCloseStatements, closeStatementsPeriod } = await import(
        "../src/modules/subscription-billing/subscription-billing.jobs.js"
      );
      const { createDefaultStatementRuntime } = await import("../src/modules/subscription-billing/statements/statement.factory.js");

      const appClient = singleton as unknown as PrismaClient;
      let app: ReturnType<typeof createApp>;
      try {
        app = createApp(
          new PrismaCoreSaasService(
            new PrismaCoreSaasStore(
              appClient,
              new TenantRepository(appClient),
              new UserRepository(appClient),
              new RoleRepository(appClient),
              new UserRoleRepository(appClient),
              new AuditLogRepository(appClient),
            ),
          ),
        );
      } finally {
        RouterCtor.prototype.use = originalUse;
        RouterCtor.prototype.route = originalRoute;
      }

      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", () => resolve()));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      // B-USERS-SEG-DESATIVADO (Emenda 1, E1.6): o portão confere, por requisição, que o usuário do token existe e
      // está ativo (token sem `sid`); o ator de plataforma passa a existir no banco, como o do demonstrativo abaixo.
      const atorPlataforma = await admin.user.create({
        data: { tenant_id: cenario.tenantA, name: `Ator de plataforma ${suffix}`, email: `plataforma-${suffix}@san3-05.test` },
      });
      await admin.localAuthCredential.create({
        data: { tenant_id: cenario.tenantA, user_id: atorPlataforma.id, email: atorPlataforma.email, password_hash: "sem-uso", password_algorithm: "teste" },
      });
      identityF20 = randomUUID();
      await admin.authIdentity.create({ data: { id: identityF20 } });
      await admin.authIdentityLink.create({
        data: { identity_id: identityF20, tenant_id: cenario.tenantA, user_id: atorPlataforma.id, attached_via: "backfill" },
      });
      for (const key of ["super_admin", "tenant_admin"]) {
        const role = await ensureSharedGlobalRole(admin, { key });
        await admin.userRoleAssignment.create({ data: { tenant_id: cenario.tenantA, user_id: atorPlataforma.id, role_id: role.id } });
        if (key !== "super_admin") continue;
        // As escritas de grupo, gestor e reconciliação conferem a permissão persistida.
        // A suíte semeia as concessões do mesmo ator para os dois papéis do banco.
        for (const permissionKey of [
          "platform:billing:manage", "platform:billing:settle", "platform:users:create_admin",
          "platform:tenants:read", "platform:modules:manage", "platform:payout-share:manage",
        ]) {
          const permission = await ensurePermission(admin, permissionKey);
          await admin.rolePermission.upsert({
            where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
            update: {},
            create: { role_id: role.id, permission_id: permission.id },
          });
        }
      }
      const token = await signAccessToken({
        user_id: atorPlataforma.id,
        tenant_id: cenario.tenantA,
        email: `plataforma-${suffix}@san3-05.test`,
        roles: ["platform_admin"],
      });
      const http = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
        const response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return {
          status: response.status,
          body: response.status === 204 ? {} : (await response.json()) as Record<string, unknown>,
        };
      };
      resetDefaultJobRegistryForTests();
      const registry = getDefaultJobRegistry();
      const registeredJobs = new Set(
        (registry as unknown as { handlers: Map<string, unknown> }).handlers.keys(),
      );
      assert.deepEqual(
        { semEtiqueta: [...registeredJobs].filter((name) => !JOBS.has(name)), etiquetaSemJob: [...JOBS.keys()].filter((name) => !registeredJobs.has(name)) },
        { semEtiqueta: [], etiquetaSemJob: [] },
        "o registro runtime de jobs precisa coincidir com a lista fechada",
      );
      const usageJob = registry.get("cloud-usage.aggregate-daily");
      const allocationJob = registry.get("cloud-cost-allocation.run");
      assert.ok(usageJob && allocationJob, "os dois jobs FORCE precisam estar registrados");

      type Medida = {
        s1: unknown;
        s1Quantidade: number;
        s2: unknown[];
        s4Alocacoes: unknown;
        s4Overview: unknown;
        s4Daily: unknown;
        rotas: Record<string, unknown>;
        jobs: Record<string, unknown>;
      };
      const medidas = new Map<"super" | "efemero", Medida>();

      const tarifaReconciliacao = await semearTarifaReconciliacao(admin);
      // O kit descarta a base inteira, preservando os gatilhos que impedem apagar os recibos.
      const tenantsRepasse = new Map<"super" | "efemero", string>();
      for (const papel of ["super", "efemero"] as const) {
        const tenant = await admin.tenant.create({
          data: { name: "Repasse SAN3-05", slug: `repasse-san305-${papel}-${suffix}` },
        });
        tenantsRepasse.set(papel, tenant.id);
      }
      for (const papel of ["super", "efemero"] as const) {
        alvo.atual = papel === "super" ? admin : efemera.client;
        await admin.tenantSubscriptionAddon.deleteMany({ where: { tenant_id: cenario.tenantB } });
        await admin.tenantSubscription.deleteMany({ where: { tenant_id: cenario.tenantB } });
        await admin.tenant.update({ where: { id: cenario.tenantB }, data: { modules: [] } });
        const rotas: Record<string, unknown> = {};
        const jobs: Record<string, unknown> = {};
        const registrarRota = (chave: string, body: unknown): void => {
          assert.ok(SUPERFICIE.get(chave)?.etiqueta !== "SEM-FORCE", `cenário registrado para rota fora da superfície FORCE: ${chave}`);
          assertNonEmpty(body, chave);
          rotas[chave] = normalizar(body);
        };
        const registrarJob = (chave: string, efeito: unknown): void => {
          assert.equal(JOBS.get(chave), "FORCE-PLATAFORMA", `cenário registrado para job fora da superfície FORCE: ${chave}`);
          assertNonEmpty(efeito, chave);
          jobs[chave] = normalizar(efeito);
        };
        const identidade = await appClient.$queryRawUnsafe<Array<{ rolsuper: boolean }>>(
          "SELECT rolsuper FROM pg_roles WHERE rolname = current_user",
        );
        assert.equal(identidade[0]?.rolsuper, papel === "super", `o app não está falando como o papel ${papel}`);

        {
          const tenantId = tenantsRepasse.get(papel);
          assert.ok(tenantId);
          const base = `${P}/tenants/${tenantId}/payout-share-rate`;
          const modelo = `${P}/tenants/:tenantId/payout-share-rate`;
          const reason = "Condição comercial sintética";
          const dadosTaxa = (data: unknown) => {
            const { rate_percent, status, version, contract_approval_present } = data as Record<string, unknown>;
            return { rate_percent, status, version, contract_approval_present };
          };
          const rascunho = { rate_percent: "2.500000", status: "DRAFT", version: 1, contract_approval_present: false };
          const aprovada = { ...rascunho, contract_approval_present: true };
          const vigente = { ...aprovada, status: "ACTIVE" };

          const criacao = await http("POST", `${base}/versions`, {
            rate_percent: "2.5", reason, client_action_id: "san305-criacao",
          });
          assert.equal(criacao.status, 201, JSON.stringify(criacao.body));
          assert.deepEqual(dadosTaxa(criacao.body.data), rascunho);
          const { id } = criacao.body.data as { id: string };
          assert.ok(id);
          registrarRota(`POST ${modelo}/versions`, dadosTaxa(criacao.body.data));

          const aprovacao = await http("POST", `${base}/versions/${id}/contract-approval`, {
            approval_reference: "Contrato sintético", reason, client_action_id: "san305-aprovacao",
          });
          assert.equal(aprovacao.status, 200, JSON.stringify(aprovacao.body));
          assert.deepEqual(dadosTaxa(aprovacao.body.data), aprovada);
          registrarRota(`POST ${modelo}/versions/:rateId/contract-approval`, dadosTaxa(aprovacao.body.data));

          const ativacao = await http("POST", `${base}/versions/${id}/activate`, {
            reason, client_action_id: "san305-ativacao",
          });
          assert.equal(ativacao.status, 200, JSON.stringify(ativacao.body));
          assert.deepEqual(dadosTaxa(ativacao.body.data), vigente);
          registrarRota(`POST ${modelo}/versions/:rateId/activate`, dadosTaxa(ativacao.body.data));

          const atual = await http("GET", base);
          assert.equal(atual.status, 200, JSON.stringify(atual.body));
          assert.deepEqual(dadosTaxa(atual.body.data), vigente);
          registrarRota(`GET ${modelo}`, dadosTaxa(atual.body.data));

          const historico = await http("GET", `${base}/versions`);
          assert.equal(historico.status, 200, JSON.stringify(historico.body));
          const versoes = (historico.body.data as unknown[]).map(dadosTaxa);
          assert.deepEqual(versoes, [vigente]);
          registrarRota(`GET ${modelo}/versions`, versoes);

          // Vínculo da conta de recebimento: sem o GUC da organização, o papel efêmero o leria como ausente.
          const conta = { tenant_id: tenantId, environment: "test", account_id: `acct_${papel}${suffix.replace(/[^A-Za-z0-9]/g, "")}0305` };
          await admin.vehicleConnectAccount.create({ data: conta });
          await admin.vehicleConnectBindingVersion.create({
            data: { ...conta, version: 1, status: "confirmed", credential_version: "ensaio-1", capable_methods: ["pix"] },
          });
          const conexaoBase = `${P}/tenants/${tenantId}/vehicle-connect`;
          const conexaoModelo = `${P}/tenants/:tenantId/vehicle-connect/:environment`;
          const conexao = await http("GET", `${conexaoBase}/test`);
          assert.equal(conexao.status, 200, JSON.stringify(conexao.body));
          const { active_rate, rate_versions, ...vinculo } = conexao.body.data as { active_rate: unknown; rate_versions: unknown[] } & Record<string, unknown>;
          assert.deepEqual(dadosTaxa(active_rate), vigente);
          assert.deepEqual(rate_versions.map(dadosTaxa), [vigente]);
          assert.deepEqual(vinculo.binding, {
            status: "confirmed", version: 1, account_mask: "••••0305", verified_with_current_credential: false,
          });
          registrarRota(`GET ${conexaoModelo}`, { taxa: dadosTaxa(active_rate), versoes: rate_versions.map(dadosTaxa), ...vinculo });
          const teste = await http("POST", `${conexaoBase}/test/test-connection`);
          assert.equal(teste.status, 409, JSON.stringify(teste.body));
          assert.match(JSON.stringify(teste.body), /vehicle_connect_held/);
          assert.equal(await admin.vehicleConnectBindingVersion.count({ where: { tenant_id: tenantId } }), 1, "a recusa não grava vínculo");

          await semearRecebidoNoBalcao(admin, tenantId);
          const margens = await http("GET", `${P}/vehicle-margins?tenantId=${tenantId}`);
          assert.equal(margens.status, 200, JSON.stringify(margens.body));
          const relatorio = margens.body.data as { rows: Array<Record<string, unknown>> } & Record<string, unknown>;
          assert.equal(relatorio.rows.length, 1);
          assert.equal(relatorio.rows[0]!.rateId, id, "a estimativa usa a taxa vigente da própria organização");
          // R$ 200,00 a 2,5%: R$ 5,00 estimados e nunca cobrados.
          const { rows: _linhas, ...totais } = relatorio;
          // Os totais por mês e pátio saem das mesmas linhas autorizadas: um recibo só, o mesmo valor nos quatro recortes.
          const { month, yardId } = relatorio.rows[0]!;
          assert.match(String(month), /^\d{4}-\d{2}$/);
          assert.match(String(yardId), /^[0-9a-f-]{36}$/);
          const recorte = { receivedCents: 20_000, estimatedMarginCents: 500 };
          assert.deepEqual(totais, {
            totalCount: 1, totalReceivedCents: 20_000, totalEstimatedMarginCents: 500,
            scopeTotals: [
              { month: null, yardId: null, ...recorte }, { month, yardId: null, ...recorte },
              { month: null, yardId, ...recorte }, { month, yardId, ...recorte },
            ],
            emptyScopeTotal: { receivedCents: 0, estimatedMarginCents: 0 },
          });
          assert.equal(relatorio.rows[0]!.charged, false);
          // Cada papel tem a própria organização: o id do pátio sai da comparação entre os dois, o resto entra inteiro.
          registrarRota(`GET ${P}/vehicle-margins`, JSON.parse(JSON.stringify(totais).replaceAll(String(yardId), "patio")));
        }

        // S1 — GET /cloud-usage/summary (listEvents sem tenant)
        const s1 = await http("GET", `${P}/cloud-usage/summary?periodStart=${JANELA_INICIO}&periodEnd=${JANELA_FIM}`);
        assert.equal(s1.status, 200, JSON.stringify(s1.body));
        const s1Data = recortarResumoUso(s1.body.data, cenario.usageSourceType);
        registrarRota(`GET ${P}/cloud-usage/summary`, s1Data);

        // S4 controles ANTES do job (a janela do daily não inclui o dia que o job grava)
        const s4Alocacoes = await http("GET", `${P}/cloud-cost-allocations/runs/${cenario.allocationRunId}/tenant-allocations`);
        assert.equal(s4Alocacoes.status, 200, JSON.stringify(s4Alocacoes.body));
        registrarRota(`GET ${P}/cloud-cost-allocations/runs/:runId/tenant-allocations`, s4Alocacoes.body.data);
        const s4Overview = await http("GET", `${P}/overview`);
        assert.equal(s4Overview.status, 200, JSON.stringify(s4Overview.body));
        const s4OverviewSeed = recortarOverview(s4Overview.body.data, cenario);
        registrarRota(`GET ${P}/overview`, s4OverviewSeed);
        const s4Daily = await http(
          "GET",
          `${P}/cloud-usage/tenants/${cenario.tenantA}/daily?periodStart=${DAILY_INICIO}&periodEnd=${DAILY_FIM}`,
        );
        assert.equal(s4Daily.status, 200, JSON.stringify(s4Daily.body));
        registrarRota(`GET ${P}/cloud-usage/tenants/:tenantId/daily`, s4Daily.body.data);

        const tenantSummary = await http(
          "GET",
          `${P}/cloud-usage/tenants/${cenario.tenantA}/summary?periodStart=${JANELA_INICIO}&periodEnd=${JANELA_FIM}`,
        );
        assert.equal(tenantSummary.status, 200, JSON.stringify(tenantSummary.body));
        registrarRota(`GET ${P}/cloud-usage/tenants/:tenantId/summary`, tenantSummary.body.data);

        const tenantDetail = await http("GET", `${P}/tenants/${cenario.tenantA}/detail`);
        assert.equal(tenantDetail.status, 200, JSON.stringify(tenantDetail.body));
        registrarRota(`GET ${P}/tenants/:tenantId/detail`, tenantDetail.body.data);

        // B-PLANOS-MODULOS — as 2 rotas de módulos leem a assinatura (FORCE) sob o GUC da organização: A (com assinatura em
        // vigor) sai blocked_by_plan e a porta recusa 409; B (sem assinatura) grava e deixa a trilha em audit_logs (FORCE).
        // Sem o contexto, o efêmero leria "sem assinatura" em A (porta aberta) e não gravaria a trilha de B. B volta ao seed.
        const modulosA = await http("GET", `${P}/tenants/${cenario.tenantA}/modules`);
        assert.equal(modulosA.status, 200, JSON.stringify(modulosA.body));
        registrarRota(`GET ${P}/tenants/:tenantId/modules`, modulosA.body.data);
        const recusaA = await http("PATCH", `${P}/tenants/${cenario.tenantA}/modules`, { enabledModules: ["work_orders"] });
        const gravaB = await http("PATCH", `${P}/tenants/${cenario.tenantB}/modules`, { enabledModules: ["work_orders"] });
        assert.equal(gravaB.status, 200, JSON.stringify(gravaB.body));
        const trilhaB = await admin.auditLog.count({ where: { tenant_id: cenario.tenantB, action: "tenant.modules_changed" } });
        registrarRota(`PATCH ${P}/tenants/:tenantId/modules`, { recusaA: { status: recusaA.status, reason: (recusaA.body.error as { reason?: string } | undefined)?.reason ?? null }, gravaB: gravaB.body.data, trilhaB });
        await admin.tenant.update({ where: { id: cenario.tenantB }, data: { modules: [] } });
        await admin.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'tenant.modules_changed'`, cenario.tenantB);
        await admin.platformAuditLog.deleteMany({ where: { tenant_id: cenario.tenantB, action: "organization.modules_changed" } });

        // #1240 — o reenvio do convite lê a pessoa, o perfil e a senha dela (FORCE) sob o GUC da organização. Quem já tem senha
        // própria sai 409; pela organização errada sai 404. Sem o contexto, o efêmero não acharia a pessoa e daria 404 nos dois.
        const papelExistente = await admin.role.findFirst({ where: { tenant_id: cenario.tenantB, key: "tenant_admin" } });
        const papelAdmin =
          papelExistente ??
          (await admin.role.create({ data: { tenant_id: cenario.tenantB, key: "tenant_admin", name: "Administrador", scope: "tenant" } }));
        const emailAlvo = `convite-${papel}-${suffix}@san3-05.test`;
        const alvoConvite = await admin.user.create({ data: { tenant_id: cenario.tenantB, name: "Administrador com senha", email: emailAlvo, status: "active" } });
        try {
          await admin.userRoleAssignment.create({ data: { tenant_id: cenario.tenantB, user_id: alvoConvite.id, role_id: papelAdmin.id } });
          await admin.localAuthCredential.create({
            data: { tenant_id: cenario.tenantB, user_id: alvoConvite.id, email: emailAlvo, password_hash: "sem-uso", password_algorithm: "teste" },
          });
          const jaTemSenha = await http("POST", `${P}/tenants/${cenario.tenantB}/admin-user/${alvoConvite.id}/invite`, {});
          const outraOrg = await http("POST", `${P}/tenants/${cenario.tenantA}/admin-user/${alvoConvite.id}/invite`, {});
          assert.equal(jaTemSenha.status, 409, JSON.stringify(jaTemSenha.body));
          assert.equal(outraOrg.status, 404, JSON.stringify(outraOrg.body));
          const motivo = (corpo: Record<string, unknown>): unknown => (corpo.error as { reason?: string } | undefined)?.reason ?? null;
          registrarRota(`POST ${P}/tenants/:tenantId/admin-user/:userId/invite`, {
            jaTemSenha: { status: jaTemSenha.status, reason: motivo(jaTemSenha.body) },
            outraOrg: { status: outraOrg.status, reason: motivo(outraOrg.body) },
          });
        } finally {
          await admin.user.delete({ where: { id: alvoConvite.id } });
          if (!papelExistente) await admin.role.delete({ where: { id: papelAdmin.id } });
        }

        // B-ASS-09 — as 7 rotas FORCE da visão e dos grupos. O estado de B e o nome do grupo T voltam ao do seed antes de
        // cada papel; os corpos se recortam às 2 organizações e aos 2 grupos do seed (a base é compartilhada na CI).
        await admin.economicGroupMember.deleteMany({ where: { tenant_id: cenario.tenantB } });
        await admin.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = $1::uuid AND action LIKE 'economic_group.%'`, cenario.tenantB);
        await admin.economicGroup.update({ where: { id: cenario.grupoT }, data: { name: `SAN3-05 Grupo T ${suffix}` } });
        const visao = await http("GET", `${P}/billing/overview?period=${PERIODO_VISAO}&groupBy=tenant`);
        assert.equal(visao.status, 200, JSON.stringify(visao.body));
        registrarRota(`GET ${P}/billing/overview`, recortarVisao(visao.body.data, cenario));
        const grupos = await http("GET", `${P}/billing/economic-groups`);
        assert.equal(grupos.status, 200, JSON.stringify(grupos.body));
        registrarRota(`GET ${P}/billing/economic-groups`, recortarGrupos(grupos.body.data, cenario));
        const grupoS = await http("GET", `${P}/billing/economic-groups/${cenario.grupoS}`);
        assert.equal(grupoS.status, 200, JSON.stringify(grupoS.body));
        registrarRota(`GET ${P}/billing/economic-groups/:groupId`, recortarGrupo(grupoS.body.data, cenario));
        const historico = await http("GET", `${P}/billing/economic-groups/${cenario.grupoS}/history`);
        assert.equal(historico.status, 200, JSON.stringify(historico.body));
        registrarRota(`GET ${P}/billing/economic-groups/:groupId/history`, recortarMembros(historico.body.data, cenario));

        // B-GRUPO-GESTOR — as 3 rotas novas também atravessam o diferencial super × NOBYPASSRLS.
        // IDs e relógio são próprios de cada volta; a projeção compara a conta de negócio que precisa ser igual.
        const platformMarker = `SAN3-05 Platform ${papel} ${suffix}`;
        const platformTenant = await admin.tenant.upsert({
          where: { slug: "platform" },
          create: { name: platformMarker, slug: "platform" },
          update: {},
          select: { id: true, name: true },
        });
        const platformPropria = platformTenant.name === platformMarker;
        const tenantF20 = await admin.tenant.create({ data: { name: "Organização F20", slug: randomUUID() } });
        const userF20 = await admin.user.create({ data: { tenant_id: tenantF20.id, name: "Admin F20", email: `${randomUUID()}@example.invalid` } });
        const roleAdmin = await admin.role.findFirstOrThrow({ where: { key: "tenant_admin", tenant_id: null } });
        await admin.userRoleAssignment.create({ data: { tenant_id: tenantF20.id, user_id: userF20.id, role_id: roleAdmin.id } });
        await admin.authIdentityLink.create({ data: { tenant_id: tenantF20.id, user_id: userF20.id, identity_id: identityF20!, attached_via: "backfill" } });

        const nomeGrupoF20 = `SAN3-05 F20 ${papel} ${suffix}`;
        try {
          const criadoF20 = await http("POST", `${P}/billing/economic-groups`, { name: nomeGrupoF20, tenantIds: [tenantF20.id] });
          assert.equal(criadoF20.status, 201, JSON.stringify(criadoF20.body));
          const grupoF20 = criadoF20.body.data as { id: string; name: string; memberCount: number };
          assert.equal(grupoF20.name, nomeGrupoF20);
          const gestorF20: Pick<EconomicGroupManager, "tenant_id" | "origin_tenant_id" | "origin_user_id"> = await admin.economicGroupManager.findFirstOrThrow({
            where: { group_id: grupoF20.id, identity_id: identityF20 },
            select: { tenant_id: true, origin_tenant_id: true, origin_user_id: true },
          });
          assert.deepEqual([gestorF20.tenant_id, gestorF20.origin_tenant_id, gestorF20.origin_user_id], [platformTenant.id, tenantF20.id, userF20.id]);
          registrarRota(`POST ${P}/billing/economic-groups`, { memberCount: grupoF20.memberCount, originPersisted: true });
        } finally {
          const grupoF20 = await admin.economicGroup.findFirst({ where: { name: nomeGrupoF20 }, select: { id: true } });
          if (grupoF20) {
            const gestoresF20 = await admin.economicGroupManager.findMany({
              where: { group_id: grupoF20.id }, select: { id: true },
            });
            await admin.platformAuditLog.deleteMany({
              where: { entity_id: { in: [grupoF20.id, ...gestoresF20.map(({ id }) => id)] } },
            });
            await admin.auditLog.deleteMany({
              where: { tenant_id: tenantF20.id, entity: "economic_group", entity_id: grupoF20.id },
            });
            await admin.economicGroupManager.deleteMany({ where: { group_id: grupoF20.id } });
            await admin.economicGroupMember.deleteMany({ where: { group_id: grupoF20.id, tenant_id: tenantF20.id } });
            await admin.economicGroup.delete({ where: { id: grupoF20.id } });
          }
        }
          await admin.authIdentityLink.deleteMany({ where: { tenant_id: tenantF20.id, user_id: userF20.id } });
          await admin.user.delete({ where: { id: userF20.id } });
          await admin.tenant.delete({ where: { id: tenantF20.id } });
        const gestorCriado = await http("POST", `${P}/billing/economic-groups/${cenario.grupoS}/managers`, {
          organizationId: cenario.tenantA,
          userId: atorPlataforma.id,
          reason: "Regularização da fixture",
        });
        assert.equal(gestorCriado.status, 201, JSON.stringify(gestorCriado.body));
        const gestorData = gestorCriado.body.data as {
          managerId: string;
          accounts: Array<{ organizationName: string; userName: string }>;
        };
        const projetarGestores = (rows: Array<{ accounts: Array<{ organizationName: string; userName: string }> }>) =>
          rows.map((row) => row.accounts.map(({ organizationName, userName }) => ({ organizationName, userName })));
        registrarRota(`POST ${P}/billing/economic-groups/:groupId/managers`, projetarGestores([gestorData]));

        const gestores = await http("GET", `${P}/billing/economic-groups/${cenario.grupoS}/managers`);
        assert.equal(gestores.status, 200, JSON.stringify(gestores.body));
        registrarRota(
          `GET ${P}/billing/economic-groups/:groupId/managers`,
          projetarGestores(gestores.body.data as Array<{ accounts: Array<{ organizationName: string; userName: string }> }>),
        );

        const identityLegada = (await admin.authIdentity.create({ data: { id: randomUUID() } })).id;
        const legacy = await admin.economicGroupManager.create({ data: {
          tenant_id: platformTenant.id, group_id: cenario.grupoS, identity_id: identityLegada,
          origin_tenant_id: cenario.tenantA, origin_user_id: atorPlataforma.id,
        } });
        const gestorRemovido = await fetch(
          `${baseUrl}${P}/billing/economic-groups/${cenario.grupoS}/managers/${gestorData.managerId}`,
          { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
        );
        assert.equal(gestorRemovido.status, 204);
        registrarRota(`DELETE ${P}/billing/economic-groups/:groupId/managers/:managerId`, { status: gestorRemovido.status });
        await admin.platformAuditLog.deleteMany({
          where: { entity: "economic_group_manager", entity_id: gestorData.managerId },
        });
        await admin.economicGroupManager.deleteMany({ where: { id: { in: [gestorData.managerId, legacy.id] } } });
        await admin.authIdentity.delete({ where: { id: identityLegada } });
        await admin.auditLog.deleteMany({
          where: {
            tenant_id: cenario.tenantA,
            entity: "economic_group",
            entity_id: cenario.grupoS,
            action: { in: ["economic_group.manager_granted", "economic_group.manager_revoked"] },
          },
        });
        if (platformPropria) await admin.tenant.delete({ where: { id: platformTenant.id } });

        const membros = await http("PUT", `${P}/billing/economic-groups/${cenario.grupoT}/members`, { tenantIds: [cenario.tenantB] });
        assert.equal(membros.status, 200, JSON.stringify(membros.body));
        registrarRota(`PUT ${P}/billing/economic-groups/:groupId/members`, recortarGrupo(membros.body.data, cenario));
        const renomeado = await http("PATCH", `${P}/billing/economic-groups/${cenario.grupoT}`, { name: `SAN3-05 Grupo T renomeado ${suffix}` });
        assert.equal(renomeado.status, 200, JSON.stringify(renomeado.body));
        registrarRota(`PATCH ${P}/billing/economic-groups/:groupId`, recortarGrupoResumo(renomeado.body.data, cenario));
        // A exclusão de um grupo com membro vigente é recusada: a recusa só sai igual nos dois papéis se o vínculo de A
        // (tabela FORCE) for lido sob o GUC dele.
        const exclusao = await http("DELETE", `${P}/billing/economic-groups/${cenario.grupoS}`);
        assert.equal(exclusao.status, 422, JSON.stringify(exclusao.body));
        registrarRota(`DELETE ${P}/billing/economic-groups/:groupId`, { status: exclusao.status, reason: (exclusao.body.error as { reason: string }).reason });

        const activeSubscription = await http(
          "GET",
          `${P}/billing/tenants/${cenario.tenantA}/subscription`,
        );
        assert.equal(activeSubscription.status, 200, JSON.stringify(activeSubscription.body));
        registrarRota(
          `GET ${P}/billing/tenants/:tenantId/subscription`,
          activeSubscription.body.data,
        );

        const subscriptionHistory = await http(
          "GET",
          `${P}/billing/tenants/${cenario.tenantA}/subscription/history`,
        );
        assert.equal(subscriptionHistory.status, 200, JSON.stringify(subscriptionHistory.body));
        registrarRota(
          `GET ${P}/billing/tenants/:tenantId/subscription/history`,
          subscriptionHistory.body.data,
        );

        const assigned = await http(
          "PUT",
          `${P}/billing/tenants/${cenario.tenantB}/subscription`,
          { planCode: cenario.subscriptionPlanCode, validFrom: cenario.subscriptionValidFrom() },
        );
        assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
        registrarRota(`PUT ${P}/billing/tenants/:tenantId/subscription`, assigned.body.data);

        const ended = await http(
          "DELETE",
          `${P}/billing/tenants/${cenario.tenantB}/subscription`,
          {},
        );
        assert.equal(ended.status, 200, JSON.stringify(ended.body));
        registrarRota(`DELETE ${P}/billing/tenants/:tenantId/subscription`, { ended: true });

        const allocationSummary = await http(
          "GET",
          `${P}/cloud-cost-allocations/summary?periodStart=${MES_INICIO.slice(0, 10)}&periodEnd=${MES_FIM.slice(0, 10)}`,
        );
        assert.equal(allocationSummary.status, 200, JSON.stringify(allocationSummary.body));
        registrarRota(`GET ${P}/cloud-cost-allocations/summary`, recortarResumoPorTenant(allocationSummary.body.data, cenario));

        const allocationRoute = await http("POST", `${P}/cloud-cost-allocations/runs`, {
          periodStart: MES_INICIO,
          periodEnd: MES_FIM,
        });
        assert.equal(allocationRoute.status, 201, JSON.stringify(allocationRoute.body));
        const allocationRouteId = (allocationRoute.body.data as { id: string }).id;
        cenario.allocationRunIds.push(allocationRouteId);
        const allocationRouteRows = await admin.tenantCloudCostAllocation.findMany({
          where: { allocation_run_id: allocationRouteId },
          orderBy: { tenant_id: "asc" },
        });
        const allocationRouteSeed = recortarLinhasPorTenant(allocationRouteRows, cenario);
        registrarRota(`POST ${P}/cloud-cost-allocations/runs`, {
          allocations: allocationRouteSeed.map((row) => ({
            tenantId: tag(row.tenant_id),
            serviceCode: row.service_code,
            allocationMethod: row.allocation_method,
            allocatedCost: Number(row.allocated_cost),
            currency: row.currency,
          })),
        });

        // S2 — o job cloud-usage.aggregate-daily (aggregateDailyUsage → listEvents sem tenant → grava agregados)
        await admin.cloudUsageDailyAggregate.deleteMany({
          where: { tenant_id: { in: [cenario.tenantA, cenario.tenantB] }, date: new Date(JANELA_INICIO) },
        });
        await usageJob({ date: JANELA_INICIO }, {} as never);
        const gravados = await admin.cloudUsageDailyAggregate.findMany({
          where: { tenant_id: { in: [cenario.tenantA, cenario.tenantB] }, date: new Date(JANELA_INICIO) },
          orderBy: [{ tenant_id: "asc" }, { metric_key: "asc" }],
        });
        registrarJob(
          "cloud-usage.aggregate-daily",
          gravados.map((row) => ({
            tenantId: tag(row.tenant_id),
            date: row.date.toISOString(),
            metricKey: row.metric_key,
            quantity: Number(row.quantity),
            unit: row.unit,
            sourceType: row.source_type,
          })),
        );

        const jobAllocationCreatedBy = `san3-05-${papel}-${suffix}`;
        await allocationJob({ periodStart: MES_INICIO, periodEnd: MES_FIM, createdBy: jobAllocationCreatedBy }, {} as never);
        const jobAllocationRun = await admin.cloudCostAllocationRun.findFirstOrThrow({
          where: { created_by: jobAllocationCreatedBy },
        });
        const jobAllocations = await admin.tenantCloudCostAllocation.findMany({
          where: { allocation_run_id: jobAllocationRun.id },
          orderBy: { tenant_id: "asc" },
        });
        const jobAllocationSeed = recortarLinhasPorTenant(jobAllocations, cenario);
        registrarJob(
          "cloud-cost-allocation.run",
          jobAllocationSeed.map((row) => ({
            tenantId: tag(row.tenant_id),
            serviceCode: row.service_code,
            allocationMethod: row.allocation_method,
            allocatedCost: Number(row.allocated_cost),
            currency: row.currency,
          })),
        );
        await admin.tenantCloudCostAllocation.deleteMany({ where: { allocation_run_id: jobAllocationRun.id } });
        await admin.cloudCostAllocationRun.delete({ where: { id: jobAllocationRun.id } });

        // S3 — job subscription.measure-daily: job de SISTEMA, roda SEMPRE sob o papel de runtime do app
        // (NOSUPERUSER NOBYPASSRLS — o JWT da rota não muda o papel do banco de um job). A medição é per-org
        // por RLS; rodar sob super (BYPASSRLS) é a postura que o canário do medidor recusa por desenho.
        await admin.tenantUsageDaily.deleteMany({
          where: { tenant_id: { in: [cenario.tenantA, cenario.tenantB] } },
        });
        const measureNow = new Date("2026-11-06T15:00:00.000Z"); // 12:00 SP (data fixa p/ determinismo)
        const papelHttp = alvo.atual;
        alvo.atual = efemera.client;
        try {
          // Só as organizações DESTE cenário: o cluster é compartilhado com as outras suítes (achado M-5 do #505).
          await runSubscriptionMeasureDaily(measureNow, { tenantIds: [cenario.tenantA, cenario.tenantB] });
        } finally {
          alvo.atual = papelHttp;
        }
        const usageRows = await admin.tenantUsageDaily.findMany({
          where: { tenant_id: { in: [cenario.tenantA, cenario.tenantB] } },
          orderBy: [{ tenant_id: "asc" }, { date: "asc" }],
        });
        registrarJob(
          "subscription.measure-daily",
          usageRows.map((row) => ({
            tenantId: tag(row.tenant_id),
            date: row.date.toISOString().slice(0, 10),
            activeUsers: row.active_users,
            dbBytesEstimated: row.db_bytes_estimated === null ? null : row.db_bytes_estimated.toString(),
            filesBytes: row.files_bytes === null ? null : row.files_bytes.toString(),
            filesWithoutSize: row.files_without_size,
            trackedVehicles: row.tracked_vehicles,
          })),
        );

        const usageRoute = await http(
          "GET",
          `${P}/billing/tenants/${cenario.tenantA}/usage?from=2026-11-06&to=2026-11-06`,
        );
        assert.equal(usageRoute.status, 200, JSON.stringify(usageRoute.body));
        registrarRota(
          `GET ${P}/billing/tenants/:tenantId/usage`,
          (usageRoute.body.data as Array<Record<string, unknown>>).map((row) => ({
            date: row.date,
            activeUsers: row.activeUsers,
            dbBytesEstimated: row.dbBytesEstimated,
            filesBytes: row.filesBytes,
            filesWithoutSize: row.filesWithoutSize,
            trackedVehicles: row.trackedVehicles,
          })),
        );

        // B-ASS-04 — o demonstrativo: o job de fechamento e as 13 rotas de plataforma, cada uma com cenário próprio e
        // efeito não vazio, projetado em campos estáveis (sem id nem relógio) para comparar os dois papéis.
        {
          const atorDemo = await admin.user.create({
            data: { tenant_id: cenario.tenantA, name: "Ator do demonstrativo", email: `demo-${papel}-${suffix}@san3-05.test` },
          });
          const tokenDemo = await signAccessToken({
            user_id: atorDemo.id,
            tenant_id: cenario.tenantA,
            email: `demo-${papel}-${suffix}@san3-05.test`,
            roles: ["platform_admin"],
          });
          const httpDemo = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
            const response = await fetch(`${baseUrl}${path}`, {
              method,
              headers: { authorization: `Bearer ${tokenDemo}`, "content-type": "application/json" },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            return { status: response.status, body: (await response.json()) as Record<string, unknown> };
          };
          const agora = new Date();
          const periodo = closeStatementsPeriod(agora);
          const [ano, mes] = periodo.split("-").map(Number) as [number, number];
          const seguinte = mes === 12 ? `${ano + 1}-01` : `${ano}-${String(mes + 1).padStart(2, "0")}`;
          const inicioPeriodo = new Date(`${periodo}-01T00:00:00-03:00`);
          const fimPeriodo = new Date(`${seguinte}-01T00:00:00-03:00`);
          const planoDemo = await admin.subscriptionPlan.create({
            data: { code: `san3_05_st_${papel}_${suffix.replaceAll("-", "_")}`, kind: "base", name: "Plano do demonstrativo SAN3-05", description: "" },
          });
          await admin.subscriptionPlanVersion.create({
            data: {
              plan_id: planoDemo.id,
              version: 1,
              valid_from: new Date("2000-01-01T00:00:00.000Z"),
              monthly_price: 100,
              included_users: 0,
              included_storage_gb: 0,
              extra_user_price: 0,
              extra_gb_price: 0,
              pricing_unit: "flat",
              modules: ["dashboard"],
            },
          });
          const assinaturasDemo = await Promise.all(
            [cenario.tenantA, cenario.tenantB].map((tenantId) =>
              admin.tenantSubscription.create({
                data: { tenant_id: tenantId, plan_id: planoDemo.id, valid_from: inicioPeriodo, valid_to: fimPeriodo },
              }),
            ),
          );
          const projetarDemonstrativo = (row: Record<string, unknown>) => ({
            tenantId: tag(String(row.tenantId)),
            period: row.period,
            status: row.status,
            totalAmount: row.totalAmount,
            paidAmount: row.paidAmount,
            balance: row.balance,
            adjustmentsAmount: row.adjustmentsAmount,
          });

          // O job roda sob o papel de runtime do app (job de sistema), como o da medição.
          const papelHttpDemo = alvo.atual;
          alvo.atual = efemera.client;
          try {
            await runSubscriptionCloseStatements(agora, { tenantIds: [cenario.tenantA, cenario.tenantB] });
          } finally {
            alvo.atual = papelHttpDemo;
          }
          const fechados = await admin.subscriptionStatement.findMany({
            where: { tenant_id: { in: [cenario.tenantA, cenario.tenantB] }, period: periodo },
            orderBy: { tenant_id: "asc" },
          });
          registrarJob(
            "subscription.close-statements",
            fechados.map((row) => ({ tenantId: tag(row.tenant_id), period: row.period, status: row.status, total: row.total_amount.toString() })),
          );
          const idDe = (tenantId: string): string => fechados.find((row) => row.tenant_id === tenantId)!.id;
          const stA = idDe(cenario.tenantA);
          const stB = idDe(cenario.tenantB);
          const B = cenario.tenantB;

          const lista = await httpDemo("GET", `${P}/billing/statements?tenantId=${B}`);
          assert.equal(lista.status, 200, JSON.stringify(lista.body));
          registrarRota(`GET ${P}/billing/statements`, (lista.body.data as Array<Record<string, unknown>>).map(projetarDemonstrativo));

          const pago = await httpDemo("POST", `${P}/billing/statements/${stB}/payments`, { tenantId: B, amount: "10.00", method: "pix" });
          assert.equal(pago.status, 201, JSON.stringify(pago.body));
          const pagamento = (pago.body.data as { payment: Record<string, unknown> }).payment;
          registrarRota(`POST ${P}/billing/statements/:statementId/payments`, {
            statement: projetarDemonstrativo((pago.body.data as { statement: Record<string, unknown> }).statement),
            amount: pagamento.amount,
          });

          const detalhe = await httpDemo("GET", `${P}/billing/statements/${stB}?tenantId=${B}`);
          assert.equal(detalhe.status, 200, JSON.stringify(detalhe.body));
          const detalheData = detalhe.body.data as Record<string, unknown> & { payments: Array<Record<string, unknown>> };
          registrarRota(`GET ${P}/billing/statements/:statementId`, {
            ...projetarDemonstrativo(detalheData),
            payments: detalheData.payments.map((row) => ({ amount: row.amount, source: row.source })),
          });

          const estorno = await httpDemo("POST", `${P}/billing/statements/${stB}/payments/${String(pagamento.id)}/reverse`, {
            tenantId: B,
            reason: "lançado em duplicidade",
          });
          assert.equal(estorno.status, 200, JSON.stringify(estorno.body));
          registrarRota(`POST ${P}/billing/statements/:statementId/payments/:paymentId/reverse`, {
            statement: projetarDemonstrativo((estorno.body.data as { statement: Record<string, unknown> }).statement),
            reversedAmount: (estorno.body.data as { payment: Record<string, unknown> }).payment.reversedAmount,
          });

          const reaberto = await httpDemo("POST", `${P}/billing/statements/${stB}/reopen`, { tenantId: B, reason: "desconto combinado com o cliente" });
          assert.equal(reaberto.status, 200, JSON.stringify(reaberto.body));
          registrarRota(`POST ${P}/billing/statements/:statementId/reopen`, projetarDemonstrativo(reaberto.body.data as Record<string, unknown>));

          const ajustado = await httpDemo("PATCH", `${P}/billing/statements/${stB}/adjustment`, {
            tenantId: B,
            adjustmentsAmount: "-1.00",
            adjustmentNote: "desconto combinado",
          });
          assert.equal(ajustado.status, 200, JSON.stringify(ajustado.body));
          registrarRota(`PATCH ${P}/billing/statements/:statementId/adjustment`, projetarDemonstrativo(ajustado.body.data as Record<string, unknown>));

          const refechado = await httpDemo("POST", `${P}/billing/statements/close`, { tenantId: B, period: periodo });
          assert.equal(refechado.status, 200, JSON.stringify(refechado.body));
          registrarRota(
            `POST ${P}/billing/statements/close`,
            ((refechado.body.data as { closed: Array<Record<string, unknown>> }).closed).map(projetarDemonstrativo),
          );

          const cancelado = await httpDemo("POST", `${P}/billing/statements/${stA}/cancel`, { tenantId: cenario.tenantA, reason: "contrato encerrado" });
          assert.equal(cancelado.status, 200, JSON.stringify(cancelado.body));
          registrarRota(`POST ${P}/billing/statements/:statementId/cancel`, projetarDemonstrativo(cancelado.body.data as Record<string, unknown>));

          // Créditos só nascem de pagamento do provedor acima do saldo (sem rota): o excedente e o pagamento em
          // dobro entram pelo serviço, e o demonstrativo aberto do mês corrente recebe a aplicação.
          const { service: servicoDemo, repository: repositorioDemo } = await createDefaultStatementRuntime();
          await servicoDemo.recordProviderPayment({ tenantId: B, statementId: stB, source: "asaas", externalChargeId: `san305-${papel}-1`, amountCents: 10_000, method: null, now: agora });
          await servicoDemo.recordProviderPayment({ tenantId: B, statementId: stB, source: "asaas", externalChargeId: `san305-${papel}-2`, amountCents: 500, method: null, now: agora });
          const aberto = await repositorioDemo.transaction(B, (tx) => tx.insertIfAbsentAndLock({ tenantId: B, period: seguinte }));

          const creditos = await httpDemo("GET", `${P}/billing/credits?tenantId=${B}`);
          assert.equal(creditos.status, 200, JSON.stringify(creditos.body));
          const listaCreditos = creditos.body.data as Array<Record<string, unknown>>;
          registrarRota(`GET ${P}/billing/credits`, listaCreditos.map((row) => ({ amount: row.amount, reason: row.reason, status: row.status })));
          // O excedente do 1º pagamento (1,00) e o 2º pagamento inteiro (5,00), escolhidos pelo valor.
          const creditoDe = (amount: string): string => String(listaCreditos.find((row) => row.amount === amount)!.id);

          const aplicado = await httpDemo("POST", `${P}/billing/credits/${creditoDe("1.00")}/apply`, { tenantId: B, statementId: aberto.statement.id });
          assert.equal(aplicado.status, 200, JSON.stringify(aplicado.body));
          const aplicadoData = aplicado.body.data as { credit: Record<string, unknown>; statement: Record<string, unknown> };
          registrarRota(`POST ${P}/billing/credits/:creditId/apply`, {
            credit: { amount: aplicadoData.credit.amount, status: aplicadoData.credit.status },
            creditsAppliedAmount: aplicadoData.statement.creditsAppliedAmount,
          });

          const baixado = await httpDemo("POST", `${P}/billing/credits/${creditoDe("5.00")}/write-off`, { tenantId: B, reason: "valor irrisório" });
          assert.equal(baixado.status, 200, JSON.stringify(baixado.body));
          const baixadoData = baixado.body.data as Record<string, unknown>;
          registrarRota(`POST ${P}/billing/credits/:creditId/write-off`, { amount: baixadoData.amount, status: baixadoData.status });

          const perfilGravado = await httpDemo("PUT", `${P}/billing/tenants/${B}/billing-profile`, {
            legalName: "Organização B de teste",
            document: "11222333000181",
            email: "financeiro@b.test",
            paymentMethod: "pix",
          });
          assert.equal(perfilGravado.status, 200, JSON.stringify(perfilGravado.body));
          const projetarPerfil = (row: Record<string, unknown>) => ({
            tenantId: tag(String(row.tenantId)),
            document: row.document,
            paymentMethod: row.paymentMethod,
            complete: row.complete,
            missing: row.missing,
          });
          registrarRota(`PUT ${P}/billing/tenants/:tenantId/billing-profile`, projetarPerfil(perfilGravado.body.data as Record<string, unknown>));
          const perfilLido = await httpDemo("GET", `${P}/billing/tenants/${B}/billing-profile`);
          assert.equal(perfilLido.status, 200, JSON.stringify(perfilLido.body));
          registrarRota(`GET ${P}/billing/tenants/:tenantId/billing-profile`, projetarPerfil(perfilLido.body.data as Record<string, unknown>));

          // B-ASS-08c2 (plano §4.9): o demonstrativo de B foi quitado pelo serviço SEM intenção de nota → o /invoice do operador
          // grava a intenção (a nota não está ligada: `provider_disabled`), e o backlog o mostra esperando o provedor.
          const notaPedida = await httpDemo("POST", `${P}/billing/statements/${stB}/invoice`, { tenantId: B });
          assert.equal(notaPedida.status, 200, JSON.stringify(notaPedida.body));
          const notaPedidaData = notaPedida.body.data as Record<string, unknown>;
          registrarRota(`POST ${P}/billing/statements/:statementId/invoice`, { seq: notaPedidaData.seq, providerDisabled: notaPedidaData.providerDisabled });
          const pendenciasNota = await httpDemo("GET", `${P}/billing/invoices/backlog?tenantId=${B}`);
          assert.equal(pendenciasNota.status, 200, JSON.stringify(pendenciasNota.body));
          const linhasPendencia = pendenciasNota.body.data as Array<Record<string, unknown>>;
          assert.ok(linhasPendencia.length > 0, "o backlog da organização B não é vazio");
          registrarRota(
            `GET ${P}/billing/invoices/backlog`,
            linhasPendencia.map((row) => ({ period: row.period, status: row.status, category: row.category, invoiceStatus: row.invoiceStatus, lastLineStatus: row.lastLineStatus, totalAmount: row.totalAmount })),
          );

          // Limpeza do cenário, nesta volta (a próxima volta apaga as assinaturas de B, e a FK do demonstrativo travaria).
          const orgs = [cenario.tenantA, cenario.tenantB];
          await admin.billingOutbox.deleteMany({ where: { tenant_id: { in: orgs } } }); // B-ASS-08c2: a intenção do /invoice
          await admin.billingStatementRef.deleteMany({ where: { tenant_id: { in: orgs } } }); // B-ASS-08c2: o índice do /invoice
          await admin.auditLog.deleteMany({ where: { tenant_id: { in: orgs }, action: { startsWith: "subscription_" } } });
          await admin.subscriptionCredit.deleteMany({ where: { tenant_id: { in: orgs } } });
          await admin.subscriptionStatementPayment.deleteMany({ where: { tenant_id: { in: orgs } } });
          await admin.subscriptionStatement.deleteMany({ where: { tenant_id: { in: orgs } } });
          await admin.tenantBillingProfile.deleteMany({ where: { tenant_id: { in: orgs } } });
          await admin.tenantSubscription.deleteMany({ where: { id: { in: assinaturasDemo.map((row) => row.id) } } });
          await admin.subscriptionPlanVersion.deleteMany({ where: { plan_id: planoDemo.id } });
          await admin.subscriptionPlan.delete({ where: { id: planoDemo.id } });
          await admin.user.delete({ where: { id: atorDemo.id } });
        }

        // B-ASS-08b — o canal de cobrança: os 4 jobs FORCE-PLATAFORMA, cada um com efeito próprio, pelo EXECUTOR real sobre
        // os repositórios Prisma do canal no client ROTEADO (o papel da volta) e uma porta FALSA sem rede no lugar do provedor
        // ligado. O handler registrado é inerte com o canal desligado (tests/ass-08b-channel-handlers.test.ts); aqui se prova
        // que, ligado, a varredura de plataforma — pelas tabelas GLOBAIS de ids e de eventos — chega às linhas FORCE de cada
        // organização sob o contexto dela, com o MESMO efeito nos dois papéis.
        {
          const [
            { runBillingDispatch, runBillingReconcileEvent, runBillingPollPending, runBillingPollSettled },
            { createPersistedDispatchAuditSink },
            { PrismaOutboxRepository },
            { PrismaWebhookEventRepository },
            { PrismaStatementRefRepository },
            { PrismaStatementChargeRepository },
            { StatementSettlementService },
          ] = await Promise.all([
            import("../src/modules/subscription-billing/outbox/channel.jobs.js"),
            import("../src/modules/subscription-billing/outbox/dispatch-audit.js"),
            import("../src/modules/subscription-billing/outbox/outbox.prisma.js"),
            import("../src/modules/subscription-billing/webhooks/webhook-events.prisma.js"),
            import("../src/modules/subscription-billing/webhooks/statement-refs.prisma.js"),
            import("../src/modules/subscription-billing/charges/charges.prisma.js"),
            import("../src/modules/subscription-billing/statements/statement-settlement.service.js"),
          ]);
          const orgs = [cenario.tenantA, cenario.tenantB];
          const porOrganizacao = (a: { tenantId: string }, b: { tenantId: string }) => a.tenantId.localeCompare(b.tenantId);
          const agoraCanal = new Date();
          // 2 h atrás: além dos 30 min a partir dos quais o poll-pending reconsulta a cobrança sem evento.
          const antes = new Date(agoraCanal.getTime() - 2 * 60 * 60 * 1_000);
          const periodoCanal = "2031-07";
          const runtimeCanal = await createDefaultStatementRuntime();
          const st = new Map<string, string>();
          for (const tenantId of orgs) {
            const salvo = await runtimeCanal.repository.transaction(tenantId, async (tx) => {
              const { statement } = await tx.insertIfAbsentAndLock({ tenantId, period: periodoCanal });
              return tx.saveStatement({ ...statement, status: "closed", chargeStatus: "pending", totalCents: 10_000, dueDate: "2031-08-10", closedAt: antes });
            });
            st.set(tenantId, salvo.id);
          }
          const tenantDoDemonstrativo = new Map([...st].map(([tenantId, statementId]) => [statementId, tenantId]));
          const meusDemonstrativos = new Set(st.values());

          // A porta FALSA: a cobrança ganha um id por organização; a reconsulta devolve o estado programado. Sem rede.
          const estado = new Map<string, { status: string; paidCents?: number; raw: Record<string, unknown> }>();
          const cobrancaDe = (tenantId: string): string => `san305-canal-${papel}-${suffix}-${tag(tenantId)}`;
          const porta = {
            ensureCustomer: async () => ({ customerId: "cus_san305" }),
            createCharge: async (input: { externalReference: string }) => ({
              chargeId: cobrancaDe(tenantDoDemonstrativo.get(input.externalReference)!),
              status: "pending",
              payUrl: "https://pay.example/san305",
            }),
            // Conserto da J-530 ([WH-5]): como o provedor, a reconsulta devolve o `externalReference` que NÓS mandamos ao criar a
            // cobrança (o statement_id da organização dona dela).
            getCharge: async (chargeId: string) => {
              const atual = estado.get(chargeId) ?? { status: "pending", raw: {} };
              const dono = [...st.keys()].find((tenantId) => cobrancaDe(tenantId) === chargeId);
              return { ...atual, raw: { ...(dono ? { externalReference: st.get(dono) } : {}), ...atual.raw } };
            },
            listChargesByExternalReference: async () => [],
            cancelCharge: async (id: string) => ({ chargeId: id, status: "cancelled" }),
            refund: async (id: string) => ({ chargeId: id, status: "refunded" }),
            registerWebhook: async () => ({ externalId: "h" }),
            verifyWebhook: async () => ({ ok: false }),
            supportedMethods: () => ["pix"],
            describe: () => ({ provider: "asaas", supportedMethods: ["pix"], pendingHomologation: [], webhookRegistration: "api" }),
          };

          // As tabelas de eventos e de ids são GLOBAIS e o cluster é compartilhado com as outras suítes: as varreduras de
          // plataforma enxergam só as linhas DESTE cenário (o mesmo motivo do `tenantIds` da medição — M-5 do #505).
          const eventosBase = new PrismaWebhookEventRepository(appClient);
          const refsBase = new PrismaStatementRefRepository(appClient);
          const eventos = {
            insertIfAbsent: eventosBase.insertIfAbsent.bind(eventosBase),
            find: eventosBase.find.bind(eventosBase),
            markStatus: eventosBase.markStatus.bind(eventosBase),
            listByProvider: eventosBase.listByProvider.bind(eventosBase),
            listStale: async (olderThanMs: number, now: Date) =>
              (await eventosBase.listStale(olderThanMs, now)).filter((event) => meusDemonstrativos.has(event.externalReference ?? "")),
          };
          const refs = {
            put: refsBase.put.bind(refsBase),
            resolve: refsBase.resolve.bind(refsBase),
            setExternalChargeId: refsBase.setExternalChargeId.bind(refsBase),
            listWithCharge: async (since: Date) => (await refsBase.listWithCharge(since)).filter((ref) => orgs.includes(ref.tenantId)),
          };
          const deps = {
            outbox: new PrismaOutboxRepository(appClient, { tenantIds: orgs }),
            events: eventos,
            refs,
            charges: new PrismaStatementChargeRepository(appClient),
            ports: { asaas: porta } as never,
            // R-PRF-1 (2º conserto do #522): obrigatório; o cenário mede a varredura de plataforma, não o perfil.
            resolveCustomer: async () => ({ ok: true as const, customerId: "cus_san305" }),
            settlement: new StatementSettlementService(runtimeCanal.repository, runtimeCanal.service),
            statements: runtimeCanal.repository,
            listTenantIds: async () => orgs,
            invoiceRecovery: runtimeCanal.service,
            onAudit: createPersistedDispatchAuditSink(appClient, { throttle: new Map() }),
            now: () => agoraCanal,
          };
          const projetarDemonstrativos = async () =>
            (await admin.subscriptionStatement.findMany({ where: { id: { in: [...st.values()] } } }))
              .map((row) => ({
                tenantId: tag(row.tenant_id),
                status: row.status,
                chargeStatus: row.charge_status,
                paid: row.paid_amount.toString(),
                total: row.total_amount.toString(),
              }))
              .sort(porOrganizacao);

          // dispatch-outbox: claim por organização (pelo índice GLOBAL) → cobrança criada → charges + índice.
          for (const tenantId of orgs) {
            await refs.put({ statementId: st.get(tenantId)!, tenantId, provider: "asaas" }, antes);
            await deps.outbox.enqueue(
              {
                tenantId,
                statementId: st.get(tenantId)!,
                kind: "charge_create",
                provider: "asaas",
                seq: 1,
                payload: { customerId: "cus_san305", amountCents: 10_000, dueDate: "2031-08-10", method: "pix" },
              },
              antes,
            );
          }
          const despacho = await runBillingDispatch(deps);
          const linhasOutbox = await admin.billingOutbox.findMany({ where: { tenant_id: { in: orgs } } });
          const linhasCobranca = await admin.subscriptionStatementCharge.findMany({ where: { tenant_id: { in: orgs } } });
          const linhasIndice = await admin.billingStatementRef.findMany({ where: { tenant_id: { in: orgs } } });
          assert.equal(despacho.outcomes.sent, 2, "as duas organizações têm a cobrança criada");
          registrarJob("billing.dispatch-outbox", {
            enviados: despacho.outcomes.sent,
            outbox: linhasOutbox
              .map((row) => ({ tenantId: tag(row.tenant_id), kind: row.kind, status: row.status, idDoProvedor: row.external_id === cobrancaDe(row.tenant_id) }))
              .sort(porOrganizacao),
            cobrancas: linhasCobranca
              .map((row) => ({ tenantId: tag(row.tenant_id), status: row.status, payUrl: row.pay_url, dueDate: row.due_date?.toISOString().slice(0, 10) ?? null }))
              .sort(porOrganizacao),
            indice: linhasIndice.map((row) => ({ tenantId: tag(row.tenant_id), comCobranca: row.external_charge_id === cobrancaDe(row.tenant_id) })).sort(porOrganizacao),
          });

          // reconcile-webhook: o evento de A resolve a organização pelo NOSSO id e a reconsulta paga dá a baixa.
          const eventoA = `evt-san305-${papel}-${suffix}-A`;
          estado.set(cobrancaDe(cenario.tenantA), { status: "paid", paidCents: 10_000, raw: {} });
          await eventos.insertIfAbsent(
            {
              provider: "asaas",
              externalEventId: eventoA,
              bodyDigest: "d".repeat(64),
              signatureOk: true,
              externalResourceId: cobrancaDe(cenario.tenantA),
              externalReference: st.get(cenario.tenantA)!,
            },
            agoraCanal,
          );
          const reconciliado = await runBillingReconcileEvent(deps, { provider: "asaas", externalEventId: eventoA });
          const linhaEvento = await admin.billingWebhookEvent.findFirstOrThrow({ where: { provider: "asaas", external_event_id: eventoA } });
          assert.equal(reconciliado, "settled");
          registrarJob("billing.reconcile-webhook", {
            desfecho: reconciliado,
            evento: { status: linhaEvento.status, organizacao: linhaEvento.resolved_tenant_id ? tag(linhaEvento.resolved_tenant_id) : null },
            demonstrativos: await projetarDemonstrativos(),
          });

          // poll-pending: a cobrança de B, sem evento há > 30 min, é reconsultada (webhook perdido) → baixa.
          estado.set(cobrancaDe(cenario.tenantB), { status: "paid", paidCents: 10_000, raw: {} });
          // B-ASS-08c1c (Emenda 1.2 #5): o registro renova a ref (o marcador REF-FRESH); o poll roda 31 min depois, além do corte de 30 min.
          const pendente = await runBillingPollPending({ ...deps, now: () => new Date(agoraCanal.getTime() + 31 * 60 * 1_000) });
          assert.deepEqual({ eventos: pendente.events, cobrancas: pendente.charges }, { eventos: 0, cobrancas: 1 });
          registrarJob("billing.poll-pending", {
            eventos: pendente.events,
            cobrancas: pendente.charges,
            desfechos: pendente.outcomes,
            demonstrativos: await projetarDemonstrativos(),
          });

          // poll-settled: o chargeback tardio de B (sem evento) reverte; A, ainda paga, não muda (baixa monotônica).
          estado.set(cobrancaDe(cenario.tenantB), { status: "charged_back", raw: {} });
          const liquidado = await runBillingPollSettled(deps);
          const pagamentos = await admin.subscriptionStatementPayment.findMany({ where: { tenant_id: { in: orgs } } });
          const creditos = await admin.subscriptionCredit.count({ where: { tenant_id: { in: orgs } } });
          const demonstrativosFinais = await projetarDemonstrativos();
          assert.deepEqual(
            demonstrativosFinais.map((row) => [row.tenantId, row.status, row.chargeStatus, row.paid]),
            [
              ["A", "paid", "confirmed", "100"],
              ["B", "closed", "charged_back", "0"],
            ],
            "A segue paga; o chargeback de B devolve o demonstrativo a closed com pago 0",
          );
          assert.equal(creditos, 0, "nem a baixa repetida de A nem o chargeback de B criam crédito");
          registrarJob("billing.poll-settled", {
            cobrancas: liquidado.charges,
            desfechos: liquidado.outcomes,
            demonstrativos: demonstrativosFinais,
            pagamentos: pagamentos
              .map((row) => ({ tenantId: tag(row.tenant_id), amount: row.amount.toString(), reversed: row.reversed_amount.toString(), kind: row.reversal_kind }))
              .sort(porOrganizacao),
            creditos,
          });

          // Limpeza do cenário, nesta volta (FK Restrict para o demonstrativo e para a organização).
          await admin.billingWebhookEvent.deleteMany({ where: { provider: "asaas", external_event_id: eventoA } });
          await admin.billingOutbox.deleteMany({ where: { tenant_id: { in: orgs } } });
          await admin.subscriptionStatementCharge.deleteMany({ where: { tenant_id: { in: orgs } } });
          await admin.billingStatementRef.deleteMany({ where: { tenant_id: { in: orgs } } });
          await admin.auditLog.deleteMany({
            where: {
              tenant_id: { in: orgs },
              OR: [{ action: { startsWith: "subscription_" } }, { action: { startsWith: "billing_outbox." } }],
            },
          });
          await admin.subscriptionCredit.deleteMany({ where: { tenant_id: { in: orgs } } });
          await admin.subscriptionStatementPayment.deleteMany({ where: { tenant_id: { in: orgs } } });
          await admin.subscriptionStatement.deleteMany({ where: { id: { in: [...st.values()] } } });
        }

        // B-ASS-08c1b (Emenda 2.2 §2) — as 6 rotas da cobrança do operador e da revisão da fila, na ordem de uso, sobre UM
        // demonstrativo fechado da organização B: pedir a cobrança → o despacho (executor real sobre o repositório Prisma no
        // client ROTEADO e uma porta FALSA sem rede) → ler as cobranças → cancelar → ler a fila → o despacho do cancelamento cai
        // em conferência (a lista do provedor não traz a cobrança: 0 DELETE) → resolver → reabrir. Cada corpo é projetado em
        // campos estáveis (sem id, relógio nem id do provedor), e o efeito tem de ser o MESMO nos dois papéis.
        {
          const [{ env: envCanal }, vaultFactory, { EnvVaultKeyProvider }, { runDispatchOutbox }, { PrismaOutboxRepository: OutboxDoOperador }, { randomBytes }] =
            await Promise.all([
              import("../src/config/env.js"),
              import("../src/modules/subscription-billing/vault/vault.factory.js"),
              import("../src/modules/subscription-billing/vault/vault-keys.js"),
              import("../src/modules/subscription-billing/outbox/outbox.dispatcher.js"),
              import("../src/modules/subscription-billing/outbox/outbox.prisma.js"),
              import("node:crypto"),
            ]);
          const canal = envCanal as unknown as { BILLING_PROVIDERS_ENABLED: boolean };
          const B = cenario.tenantB;
          const runtimeOperador = await createDefaultStatementRuntime();
          const stOp = await runtimeOperador.repository.transaction(B, async (tx) => {
            const { statement } = await tx.insertIfAbsentAndLock({ tenantId: B, period: "2031-09" });
            return tx.saveStatement({ ...statement, status: "closed", chargeStatus: "none", totalCents: 10_000, dueDate: "2031-10-10", closedAt: new Date() });
          });

          // A porta FALSA: a cobrança ganha um id por papel (a tabela de cobranças é UNIQUE pelo id do provedor); a lista do
          // provedor vem vazia, e o DELETE só seria chamado se o veredito mandasse seguir. Sem rede.
          const cobranca = `san305-operador-${papel}-${suffix}`;
          const deletes: string[] = [];
          const porta = {
            ensureCustomer: async () => ({ customerId: "cus_san305" }),
            createCharge: async () => ({ chargeId: cobranca, status: "pending", payUrl: "https://pay.example/san305-operador" }),
            getCharge: async () => ({ status: "pending", raw: { externalReference: stOp.id } }),
            listChargesByExternalReference: async () => [],
            cancelCharge: async (id: string) => {
              deletes.push(id);
              return { chargeId: id, status: "cancelled" };
            },
            refund: async (id: string) => ({ chargeId: id, status: "refunded" }),
            registerWebhook: async () => ({ externalId: "h" }),
            verifyWebhook: async () => ({ ok: false }),
            supportedMethods: () => ["pix"],
            describe: () => ({ provider: "asaas", supportedMethods: ["pix"], pendingHomologation: [], webhookRegistration: "api" }),
          };
          const despachar = () =>
            runDispatchOutbox({
              repo: new OutboxDoOperador(appClient, { tenantIds: [B] }),
              ports: { asaas: porta } as never,
              resolveCustomer: async () => ({ ok: true as const, customerId: "cus_san305" }),
            });
          const projetarLinha = (row: Record<string, unknown>) => ({
            kind: row.kind,
            provider: row.provider,
            status: row.status,
            skipReason: row.skipReason,
            attempts: row.attempts,
            lastError: row.lastError,
            idDoProvedor: row.externalId === null ? null : row.externalId === cobranca,
          });

          // POST /charge: o canal LIGADO só durante o pedido — a flag do processo, uma chave de cofre de teste gerada agora e o
          // Asaas habilitado na tabela GLOBAL de configuração, que volta ao estado de antes no `finally`.
          const configAntes = await admin.$queryRawUnsafe<Array<{ enabled: boolean; environment: string; enabled_environment: string | null }>>(
            "SELECT enabled, environment, enabled_environment FROM billing_provider_configs WHERE provider = 'asaas'",
          );
          const canalAntes = canal.BILLING_PROVIDERS_ENABLED;
          let pedido: { status: number; body: Record<string, unknown> };
          try {
            await admin.$executeRawUnsafe(
              `INSERT INTO billing_provider_configs (provider, kind, environment, enabled, enabled_environment) VALUES ('asaas', 'payment', 'sandbox', true, 'sandbox')
               ON CONFLICT (provider) DO UPDATE SET environment = 'sandbox', enabled = true, enabled_environment = 'sandbox'`,
            );
            canal.BILLING_PROVIDERS_ENABLED = true;
            vaultFactory.resetVaultRuntimeForTests();
            vaultFactory.setVaultKeysForTests(new EnvVaultKeyProvider({ BILLING_VAULT_KEY: randomBytes(32).toString("base64"), BILLING_VAULT_KEY_VERSION: "1" }));
            pedido = await http("POST", `${P}/billing/statements/${stOp.id}/charge`, { tenantId: B, method: "pix" });
          } finally {
            canal.BILLING_PROVIDERS_ENABLED = canalAntes;
            vaultFactory.resetVaultRuntimeForTests();
            const antes = configAntes[0];
            if (antes) {
              await admin.$executeRawUnsafe(
                "UPDATE billing_provider_configs SET enabled = $1, environment = $2, enabled_environment = $3 WHERE provider = 'asaas'",
                antes.enabled,
                antes.environment,
                antes.enabled_environment,
              );
            } else {
              await admin.$executeRawUnsafe("DELETE FROM billing_provider_configs WHERE provider = 'asaas'");
            }
          }
          assert.equal(pedido.status, 201, JSON.stringify(pedido.body));
          registrarRota(`POST ${P}/billing/statements/:statementId/charge`, projetarLinha(pedido.body.data as Record<string, unknown>));

          const criada = await despachar();
          assert.equal(criada.outcomes.sent, 1, "o despacho cria a cobrança pedida pela rota");

          const cobrancas = await http("GET", `${P}/billing/statements/${stOp.id}/charges?tenantId=${B}`);
          assert.equal(cobrancas.status, 200, JSON.stringify(cobrancas.body));
          const cobrancasData = cobrancas.body.data as { charges: Array<Record<string, unknown>>; notice: unknown };
          assert.equal(cobrancasData.charges.length, 1, "a cobrança criada pelo despacho aparece na leitura da organização");
          registrarRota(`GET ${P}/billing/statements/:statementId/charges`, {
            charges: cobrancasData.charges.map((row) => ({
              provider: row.provider,
              status: row.status,
              payUrl: row.payUrl,
              dueDate: row.dueDate,
              daCobranca: row.externalChargeId === cobranca,
            })),
            notice: cobrancasData.notice,
          });

          const cancelado = await http("POST", `${P}/billing/statements/${stOp.id}/charge/cancel`, { tenantId: B, reason: "o cliente pediu o cancelamento" });
          assert.equal(cancelado.status, 200, JSON.stringify(cancelado.body));
          const canceladoData = cancelado.body.data as { result: string; outbox: Record<string, unknown> };
          assert.equal(canceladoData.result, "cancel_enqueued");
          registrarRota(`POST ${P}/billing/statements/:statementId/charge/cancel`, { result: canceladoData.result, outbox: projetarLinha(canceladoData.outbox) });
          const idCancelamento = String(canceladoData.outbox.id);

          const fila = await http("GET", `${P}/billing/outbox?tenantId=${B}`);
          assert.equal(fila.status, 200, JSON.stringify(fila.body));
          const linhasFila = fila.body.data as Array<Record<string, unknown>>;
          assert.deepEqual(linhasFila.map((row) => [row.kind, row.status]), [["charge_create", "SENT"], ["charge_cancel", "PENDING"]]);
          registrarRota(`GET ${P}/billing/outbox`, linhasFila.map(projetarLinha));

          const revisto = await despachar();
          assert.equal(revisto.outcomes.needs_review, 1, "a lista do provedor não traz a cobrança: o cancelamento vai à conferência");
          assert.deepEqual(deletes, [], "nenhum DELETE às cegas");

          const resolvido = await http("POST", `${P}/billing/outbox/${idCancelamento}/resolve`, { tenantId: B, reason: "conferido no painel do provedor" });
          assert.equal(resolvido.status, 200, JSON.stringify(resolvido.body));
          registrarRota(`POST ${P}/billing/outbox/:id/resolve`, projetarLinha(resolvido.body.data as Record<string, unknown>));

          const reaberto = await http("POST", `${P}/billing/outbox/${idCancelamento}/retry`, { tenantId: B });
          assert.equal(reaberto.status, 200, JSON.stringify(reaberto.body));
          const reabertoData = reaberto.body.data as { outbox: Record<string, unknown>; notice: unknown };
          registrarRota(`POST ${P}/billing/outbox/:id/retry`, { outbox: projetarLinha(reabertoData.outbox), notice: reabertoData.notice });

          await admin.$executeRawUnsafe(
            "UPDATE billing_outbox SET status = 'NEEDS_REVIEW', last_error = 'charge_not_listed' WHERE id = $1::uuid",
            idCancelamento,
          );
          const confirmado = await http("POST", `${P}/billing/outbox/${idCancelamento}/confirm-cancelled`, {
            tenantId: B,
            chargeId: cobranca,
            reason: "conferido no painel do provedor",
          });
          assert.equal(confirmado.status, 200, JSON.stringify(confirmado.body));
          registrarRota(`POST ${P}/billing/outbox/:id/confirm-cancelled`, projetarLinha(confirmado.body.data as Record<string, unknown>));

          // F7: o `cancel-unknown` de uma cobrança que o sistema não conhece → enfileira o `charge_cancel` (a rota não fala com o
          // provedor; quem confere a referência é o despacho).
          const desconhecida = await http("POST", `${P}/billing/statements/${stOp.id}/charge/cancel-unknown`, {
            tenantId: B,
            chargeId: `san305-desconhecida-${papel}`,
            reason: "cobrança achada no painel do provedor",
          });
          assert.equal(desconhecida.status, 200, JSON.stringify(desconhecida.body));
          const desconhecidaData = desconhecida.body.data as { result: string; outbox: Record<string, unknown> };
          registrarRota(`POST ${P}/billing/statements/:statementId/charge/cancel-unknown`, { result: desconhecidaData.result, outbox: projetarLinha(desconhecidaData.outbox) });

          // Limpeza do cenário, nesta volta (FK Restrict para o demonstrativo).
          await admin.billingOutbox.deleteMany({ where: { tenant_id: B } });
          await admin.subscriptionStatementCharge.deleteMany({ where: { tenant_id: B } });
          await admin.billingStatementRef.deleteMany({ where: { tenant_id: B } });
          await admin.auditLog.deleteMany({ where: { tenant_id: B, action: { startsWith: "billing_outbox." } } });
          await admin.subscriptionStatement.delete({ where: { id: stOp.id } });
        }

        {
          // A decisão é append-only. Cada volta tem uma organização sintética própria
          // no banco descartável do CI e sua própria pendência OPEN.
          const pendencia = await semearReconciliacao(admin, tarifaReconciliacao);
          const fila = `${P}/billing/reconciliations`;
          const projetar = (row: Record<string, unknown>) => ({
            status: row.status,
            reason: row.reason,
            expectedProviderFeeCents: row.expectedProviderFeeCents,
            actualProviderFeeCents: row.actualProviderFeeCents,
          });
          const aberto = { status: "OPEN", reason: "provider_fee_missing", expectedProviderFeeCents: 1, actualProviderFeeCents: null };

          const lista = await http("GET", `${fila}?status=OPEN`);
          assert.equal(lista.status, 200, JSON.stringify(lista.body));
          const linhas = (lista.body.data as Array<Record<string, unknown>>).filter(({ id }) => id === pendencia.id);
          assert.equal(linhas.length, 1);
          assert.equal(linhas[0]?.tenantId, pendencia.tenant_id);
          assert.deepEqual(linhas.map(projetar), [aberto]);
          registrarRota(`GET ${fila}`, linhas.map(projetar));

          const detalhe = await http("GET", `${fila}/${pendencia.id}`);
          assert.equal(detalhe.status, 200, JSON.stringify(detalhe.body));
          const detalheData = detalhe.body.data as Record<string, unknown>;
          assert.equal(detalheData.id, pendencia.id);
          assert.equal(detalheData.ledgerId, pendencia.ledger_id);
          assert.deepEqual(projetar(detalheData), aberto);
          registrarRota(`GET ${fila}/:id`, projetar(detalheData));

          const note = "Tarifa conferida no fechamento";
          const decisao = await http("POST", `${fila}/${pendencia.id}/decision`, { note });
          assert.equal(decisao.status, 200, JSON.stringify(decisao.body));
          const decisaoData = decisao.body.data as Record<string, unknown>;
          assert.equal(decisaoData.id, pendencia.id);
          assert.deepEqual(projetar(decisaoData), { ...aberto, status: "CLOSED" });
          const gravada = await admin.billingProviderReconciliationDecision.findUniqueOrThrow({
            where: { reconciliation_id: pendencia.id },
            select: { note: true, actor_id: true },
          });
          assert.deepEqual(gravada, { note, actor_id: atorPlataforma.id });
          registrarRota(`POST ${fila}/:id/decision`, { ...projetar(decisaoData), note: gravada.note });
        }

        {
          const tenantId = cenario.tenantA;
          const nome = "Pessoa da Frota SAN3-05";
          const alvoFrota = await admin.user.create({
            data: { tenant_id: tenantId, name: nome, email: `frota-${papel}-${suffix}@san3-05.test`, status: "active" },
          });
          const pessoa = { tenant_id: tenantId, user_id: alvoFrota.id };
          const trilha = { tenant_id: tenantId, entity: "user", entity_id: alvoFrota.id };
          const tela = "screen:fleet.fuel";
          const rota = `${P}/tenants/${tenantId}/fleet-access`;
          const entidade = `${rota}/${alvoFrota.id}`;
          const pedido = { screens: [tela], reason: "Abastecimento no plantão" };
          try {
            const permissao = await ensurePermission(admin, tela);
            const leitura = await http("GET", rota);
            assert.equal(leitura.status, 200, JSON.stringify(leitura.body));
            const pessoas = leitura.body.data as Array<{ userId: string; name: string; grantedScreens: string[] }>;
            const resultado = pessoas.filter(({ userId }) => userId === alvoFrota.id)
              .map(({ name, grantedScreens }) => ({ name, grantedScreens }));
            assert.deepEqual(resultado, [{ name: nome, grantedScreens: [] }]);
            registrarRota(`GET ${P}/tenants/:tenantId/fleet-access`, resultado);

            const novaSessao = () => admin.authSession.create({
              data: { ...pessoa, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) },
            });
            const concessao = () => admin.userPermissionGrant.findFirstOrThrow({
              where: { ...pessoa, permission_id: permissao.id, effect: "allow" },
            });
            const efeito = async (action: string, sessionId: string, revogada: boolean) => {
              const row = await concessao();
              assert.equal(row.created_by_platform, atorPlataforma.id);
              assert.equal(row.updated_by_platform, atorPlataforma.id);
              assert.equal(row.revoked_at !== null, revogada);
              const sessao = await admin.authSession.findUniqueOrThrow({ where: { id: sessionId } });
              assert.ok(sessao.revoked_at);
              const audit = await admin.auditLog.findFirstOrThrow({ where: { ...trilha, action } });
              assert.equal(audit.actor_user_id, atorPlataforma.id);
              const { screens, reason, changed, revoked_sessions } = audit.metadata as {
                screens: string[]; reason: string; changed: number; revoked_sessions: number;
              };
              assert.deepEqual({ screens, reason, changed, revoked_sessions }, { ...pedido, changed: 1, revoked_sessions: 1 });
              return { action, screens, reason, changed, revoked_sessions, revogada };
            };

            const primeira = await novaSessao();
            const concedida = await http("PUT", entidade, pedido);
            assert.equal(concedida.status, 204, JSON.stringify(concedida.body));
            registrarRota(`PUT ${P}/tenants/:tenantId/fleet-access/:userId`, await efeito("fleet_access.granted", primeira.id, false));

            const segunda = await novaSessao();
            const revogada = await http("DELETE", entidade, pedido);
            assert.equal(revogada.status, 204, JSON.stringify(revogada.body));
            registrarRota(`DELETE ${P}/tenants/:tenantId/fleet-access/:userId`, await efeito("fleet_access.revoked", segunda.id, true));
          } finally {
            await admin.auditLog.deleteMany({ where: trilha });
            await admin.authSession.deleteMany({ where: pessoa });
            await admin.userPermissionGrant.deleteMany({ where: pessoa });
            await admin.user.delete({ where: { id: alvoFrota.id } });
          }
        }

        // Quem confirma a troca de provedor: designar, listar e revogar leem e gravam (FORCE) sob o GUC da organização.
        // Sem o contexto, o papel efêmero não acharia a pessoa (404) nem gravaria o registro e a trilha.
        {
          const tenantId = cenario.tenantA;
          const alvo = await admin.user.create({
            data: { tenant_id: tenantId, name: "Pessoa que confirma SAN3-05", email: `confirma-${papel}-${suffix}@san3-05.test`, status: "active" },
          });
          const trilha = { tenant_id: tenantId, entity: "provider_change_confirmer" };
          const rota = `${P}/tenants/${tenantId}/provider-change-confirmers`;
          const modelo = `${P}/tenants/:tenantId/provider-change-confirmers`;
          const motivo = "Designação sintética de ensaio";
          const motivoRevogacao = "Revogação sintética de ensaio";
          const doAlvo = (corpo: unknown) => {
            assert.ok(Array.isArray(corpo), JSON.stringify(corpo));
            return (corpo as Array<Record<string, unknown>>).filter(({ userId }) => userId === alvo.id);
          };
          const projetar = (corpo: Record<string, unknown>) => {
            assert.equal(corpo.userId, alvo.id);
            assert.ok(corpo.designatedAt);
            const { designatedBasis, designatedBy, reason, revokedAt, revokedBasis, revokedBy, revokeReason } = corpo;
            return { designatedBasis, designatedBy, reason, revogada: revokedAt !== null, revokedBasis, revokedBy, revokeReason };
          };
          const auditadas = async (id: string, action: string) => ({
            organizacao: await admin.auditLog.count({ where: { ...trilha, entity_id: id, action } }),
            plataforma: await admin.platformAuditLog.count({ where: { ...trilha, entity_id: id, action, actor_user_id: atorPlataforma.id } }),
          });
          const viva = {
            designatedBasis: "platform", designatedBy: null, reason: motivo,
            revogada: false, revokedBasis: null, revokedBy: null, revokeReason: null,
          };
          const encerrada = { ...viva, revogada: true, revokedBasis: "platform", revokeReason: motivoRevogacao };
          try {
            const designada = await http("POST", rota, { userId: alvo.id, reason: motivo });
            assert.equal(designada.status, 201, JSON.stringify(designada.body));
            assert.deepEqual(projetar(designada.body), viva);
            const id = String(designada.body.id);
            const trilhaDesignada = await auditadas(id, "provider_change_confirmer.designated");
            assert.deepEqual(trilhaDesignada, { organizacao: 1, plataforma: 1 });
            registrarRota(`POST ${modelo}`, { ...projetar(designada.body), trilha: trilhaDesignada });

            const lista = await http("GET", rota);
            assert.equal(lista.status, 200, JSON.stringify(lista.body));
            const vivas = doAlvo(lista.body).map(projetar);
            assert.deepEqual(vivas, [viva]);
            registrarRota(`GET ${modelo}`, vivas);

            const revogada = await http("POST", `${rota}/${id}/revoke`, { reason: motivoRevogacao });
            assert.equal(revogada.status, 200, JSON.stringify(revogada.body));
            assert.deepEqual(projetar(revogada.body), encerrada);
            const trilhaRevogada = await auditadas(id, "provider_change_confirmer.revoked");
            assert.deepEqual(trilhaRevogada, { organizacao: 1, plataforma: 1 });
            const depois = await http("GET", rota);
            assert.equal(depois.status, 200, JSON.stringify(depois.body));
            assert.deepEqual(doAlvo(depois.body), [], "a revogada sai da lista das vivas");
            registrarRota(`POST ${modelo}/:confirmerId/revoke`, { ...projetar(revogada.body), trilha: trilhaRevogada });
          } finally {
            const ids = (await admin.providerChangeConfirmer.findMany({
              where: { tenant_id: tenantId, user_id: alvo.id }, select: { id: true },
            })).map((row) => row.id);
            await admin.auditLog.deleteMany({ where: { ...trilha, entity_id: { in: ids } } });
            await admin.platformAuditLog.deleteMany({ where: { ...trilha, entity_id: { in: ids } } });
            await admin.providerChangeConfirmer.deleteMany({ where: { tenant_id: tenantId, user_id: alvo.id } });
            await admin.user.delete({ where: { id: alvo.id } });
          }
        }

        medidas.set(papel, {
          s1: normalizar(s1Data),
          s1Quantidade: s1Data.metrics.reduce((total, metric) => total + Number(metric.quantity), 0),
          s2: gravados.map((row) => `${tag(row.tenant_id)}|${row.metric_key}|${Number(row.quantity)}|${row.unit}|${row.source_type}`),
          s4Alocacoes: normalizar(s4Alocacoes.body.data),
          s4Overview: s4OverviewSeed.orgs.map((org) => normalizar(org)),
          s4Daily: normalizar(s4Daily.body.data),
          rotas,
          jobs,
        });

        await admin.tenantCloudCostAllocation.deleteMany({ where: { allocation_run_id: allocationRouteId } });
        await admin.cloudCostAllocationRun.delete({ where: { id: allocationRouteId } });
      }

      const sup = medidas.get("super")!;
      const efe = medidas.get("efemero")!;

      await t.test("T11a · GET /platform/cloud-usage/summary: efêmero == super, e a soma é 50", () => {
        assert.equal(sup.s1Quantidade, 50, "o seed (5 × 10) sob superusuário");
        assert.equal(efe.s1Quantidade, 50, "sob o papel sem bypass a soma tem de ser a mesma (hoje: metrics [] — 50 × vazio)");
        assert.deepEqual(efe.s1, sup.s1);
      });

      await t.test("T11b · job cloud-usage.aggregate-daily: efêmero grava os mesmos 2 agregados que o super", () => {
        assert.equal(sup.s2.length, 2, JSON.stringify(sup.s2));
        assert.deepEqual(sup.s2.map((row) => String(row).split("|").slice(0, 3).join("|")).sort(), [
          "A|storage_bytes_current|30",
          "B|storage_bytes_current|20",
        ]);
        assert.deepEqual(efe.s2, sup.s2, "sob o papel sem bypass o job agrega 0 (H7-a) se a leitura não for por organização");
      });

      await t.test("T11d · controles (já por organização): iguais nos dois papéis", () => {
        assert.equal((sup.s4Alocacoes as unknown[]).length, 2);
        assert.deepEqual(canonico(efe.s4Alocacoes), canonico(sup.s4Alocacoes));
        assert.equal((sup.s4Overview as unknown[]).length, 2, "as duas organizações do seed aparecem no overview");
        assert.deepEqual(canonico(efe.s4Overview), canonico(sup.s4Overview));
        assert.equal((sup.s4Daily as { daily: unknown[] }).daily.length, 1);
        assert.deepEqual(canonico(efe.s4Daily), canonico(sup.s4Daily));
      });

      await t.test("T11e · cada rota FORCE tem cenário próprio, não vazio e igual nos dois papéis", () => {
        const forceEnumeradas = [...SUPERFICIE]
          .filter(([, item]) => item.etiqueta !== "SEM-FORCE")
          .map(([chave]) => chave)
          .sort();
        assert.deepEqual(Object.keys(sup.rotas).sort(), forceEnumeradas, "FORCE enumerado != diferenciais executados sob super");
        assert.deepEqual(Object.keys(efe.rotas).sort(), forceEnumeradas, "FORCE enumerado != diferenciais executados sob efêmero");
        for (const chave of forceEnumeradas) assert.deepEqual(canonico(efe.rotas[chave]), canonico(sup.rotas[chave]), chave);
      });

      await t.test("T11f · job.registry fecha 8 jobs FORCE com efeito próprio e etiqueta os outros 14 como B-ARNES-2", () => {
        const forceEnumerados = [...JOBS]
          .filter(([, etiqueta]) => etiqueta === "FORCE-PLATAFORMA")
          .map(([chave]) => chave)
          .sort();
        const foraDaSuperficie = [...JOBS].filter(([, etiqueta]) => etiqueta === "FORA-DA-SUPERFICIE");
        // 4 → 8 no B-ASS-08b: os 4 jobs do canal de cobrança (billing.*), cada um com cenário executado nos dois papéis.
        assert.equal(forceEnumerados.length, 8);
        assert.equal(foraDaSuperficie.length, 15, "os demais jobs pertencem à pendência B-ARNES-2");
        assert.deepEqual(Object.keys(sup.jobs).sort(), forceEnumerados, "jobs FORCE enumerados != diferenciais executados sob super");
        assert.deepEqual(Object.keys(efe.jobs).sort(), forceEnumerados, "jobs FORCE enumerados != diferenciais executados sob efêmero");
        for (const chave of forceEnumerados) assert.deepEqual(canonico(efe.jobs[chave]), canonico(sup.jobs[chave]), chave);
      });

      await t.test("T11g · a superfície de /api/v1/platform lida do router em runtime == a lista fechada, com o FORCE de cada tabela conferido", async () => {
        const rotas = new Set<string>();
        const juntar = (prefixo: string, path: string): string => (path === "/" ? prefixo : `${prefixo}${path}`);
        const visitar = (router: object, prefixo: string): void => {
          const entry = registros.get(router);
          if (!entry) return;
          for (const { path, route } of entry.routes) {
            for (const [method, on] of Object.entries(route.methods)) {
              if (on && method !== "_all") rotas.add(`${method.toUpperCase()} ${juntar(prefixo, path)}`);
            }
          }
          for (const { path, handle } of entry.mounts) {
            if (typeof handle === "function" && registros.has(handle)) visitar(handle, juntar(prefixo, path));
          }
        };
        visitar((app as unknown as { router: object }).router, "");

        const plataforma = [...rotas]
          .filter((rota) => rota.split(" ")[1]!.startsWith(`${P}/`) || rota.endsWith(` ${P}`) || rota.split(" ")[1]!.startsWith(`${WEBHOOK}/`))
          .sort();
        assert.ok(plataforma.length >= 10, `a leitura do router veio rasa: ${JSON.stringify(plataforma)}`);
        assert.deepEqual(
          { semEtiqueta: plataforma.filter((rota) => !SUPERFICIE.has(rota)), etiquetaSemRota: [...SUPERFICIE.keys()].filter((rota) => !plataforma.includes(rota)) },
          { semEtiqueta: [], etiquetaSemRota: [] },
          "rota de plataforma nova (ou sumida) sem atualização da lista fechada do §2.3",
        );

        const tabelas = [...new Set([...SUPERFICIE.values()].flatMap((item) => item.tabelas))];
        const force = await admin.$queryRawUnsafe<Array<{ relname: string; force: boolean }>>(
          "SELECT c.relname, c.relforcerowsecurity AS force FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname = ANY($1::text[])",
          tabelas,
        );
        const forcePorTabela = new Map(force.map((row) => [row.relname, row.force]));
        for (const [rota, item] of SUPERFICIE) {
          for (const tabela of item.tabelas) {
            assert.ok(forcePorTabela.has(tabela), `${rota}: a tabela ${tabela} não existe no banco`);
            assert.equal(forcePorTabela.get(tabela), item.etiqueta !== "SEM-FORCE", `${rota}: ${tabela} tem FORCE=${forcePorTabela.get(tabela)} e a etiqueta é ${item.etiqueta}`);
          }
          if (item.etiqueta === "FORCE-SEM-TENANT") assert.match(item.nota, /T11[ac]/, `${rota}: rota FORCE sem tenant sem diferencial`);
          if (item.etiqueta !== "SEM-FORCE") assert.ok(item.tabelas.length > 0, `${rota}: etiqueta FORCE sem tabela nomeada`);
        }
      });

      alvo.atual = efemera.client;

      // ─────────────── T12 — A13 + A14: o repositório de cobrança pela FÁBRICA, sob o papel sem bypass ───────────────
      await t.test("T12 · via createPrismaCloudChargeRepository(): alocações, cobranças, replace (B7) sob o papel sem bypass (A13)", async () => {
        const { createPrismaCloudChargeRepository } = await import("../src/modules/cloud-charges/cloud-charge-prisma.repository.js");
        const repo = await createPrismaCloudChargeRepository();

        const alocacoes = await repo.listAllocationTenantAllocations(cenario.allocationRunId);
        assert.deepEqual(alocacoes.map((item) => tag(item.tenantId)).sort(), ["A", "B"]);

        const run = await repo.createCalculationRun({
          periodStart: new Date("2002-01-01T00:00:00.000Z"),
          periodEnd: new Date("2002-01-31T23:59:59.999Z"),
          sourceAllocationRunId: cenario.allocationRunId,
        });
        cenario.calculationRunIds.push(run.id);

        const gravadas = await repo.replaceTenantCharges(run.id, [cobranca(cenario, run.id, cenario.tenantA, 33), cobranca(cenario, run.id, cenario.tenantB, 11)]);
        assert.deepEqual(gravadas.map((charge) => tag(charge.tenantId)), ["A", "B"], "devolve na ordem de entrada");
        assert.equal((await repo.listTenantCharges(run.id)).length, 2);
        assert.deepEqual((await repo.listTenantCharges(run.id, { tenantId: cenario.tenantA })).map((charge) => tag(charge.tenantId)), ["A"]);

        await repo.replaceTenantCharges(run.id, [cobranca(cenario, run.id, cenario.tenantA, 44)]);
        const depois = await repo.listTenantCharges(run.id);
        assert.deepEqual(depois.map((charge) => `${tag(charge.tenantId)}:${charge.finalChargeAmount}`), ["A:44"], "B7: a cobrança de quem saiu do cálculo é APAGADA sob o contexto dela");
        assert.equal(await admin.tenantCloudCharge.count({ where: { calculation_run_id: run.id } }), 1, "conferido pela conexão administrativa");
      });

      await t.test("T12 · B8: falha injetada na 2ª organização não deixa NENHUMA linha da 1ª (uma transação só)", async () => {
        const { RlsPrismaCloudChargeRepository } = await import("../src/modules/cloud-charges/cloud-charge-prisma.repository.js");
        const run = await new RlsPrismaCloudChargeRepository(efemera.client).createCalculationRun({
          periodStart: new Date("2002-02-01T00:00:00.000Z"),
          periodEnd: new Date("2002-02-28T23:59:59.999Z"),
          sourceAllocationRunId: cenario.allocationRunId,
        });
        cenario.calculationRunIds.push(run.id);
        const repo = new RlsPrismaCloudChargeRepository(efemera.client);
        await repo.replaceTenantCharges(run.id, [cobranca(cenario, run.id, cenario.tenantA, 1), cobranca(cenario, run.id, cenario.tenantB, 2)]);

        const quebrado = new RlsPrismaCloudChargeRepository(comCreateQueFalha(efemera.client, 2));
        await assert.rejects(
          () => quebrado.replaceTenantCharges(run.id, [cobranca(cenario, run.id, cenario.tenantA, 7), cobranca(cenario, run.id, cenario.tenantB, 8)]),
          /falha injetada/,
        );
        const restantes = await admin.tenantCloudCharge.findMany({ where: { calculation_run_id: run.id }, orderBy: { final_charge_amount: "asc" } });
        assert.deepEqual(restantes.map((row) => `${tag(row.tenant_id)}:${Number(row.final_charge_amount)}`), ["A:1", "B:2"], "o conjunto anterior sobrevive inteiro");
      });

      await t.test("T12 · A14: o canário — linha de outra organização numa volta lança rows_from_another_tenant", async () => {
        const [{ RlsPrismaCloudChargeRepository }, { RlsPrismaCloudUsageRepository }] = await Promise.all([
          import("../src/modules/cloud-charges/cloud-charge-prisma.repository.js"),
          import("../src/modules/cloud-usage/cloud-usage-prisma.repository.js"),
        ]);
        const vazaCobranca = new RlsPrismaCloudChargeRepository(comFindManyQueVaza(efemera.client, "tenantCloudCharge", cenario.tenantB));
        const vazaAlocacao = new RlsPrismaCloudChargeRepository(comFindManyQueVaza(efemera.client, "tenantCloudCostAllocation", cenario.tenantB));
        const vazaUso = new RlsPrismaCloudUsageRepository(comFindManyQueVaza(efemera.client, "cloudUsageEvent", cenario.tenantB));
        const canario = (error: unknown): boolean => (error as { code?: string }).code === "rows_from_another_tenant";

        await assert.rejects(() => vazaCobranca.listTenantCharges(cenario.calculationRunIds[0]!), canario);
        await assert.rejects(() => vazaAlocacao.listAllocationTenantAllocations(cenario.allocationRunId), canario);
        await assert.rejects(
          () => vazaUso.listEvents({ periodStart: new Date(JANELA_INICIO), periodEnd: new Date(JANELA_FIM) }),
          canario,
        );
      });
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      // B-USERS-SEG-DESATIVADO (E1.6) — o ator de plataforma criado para o portão sai antes da organização.
      if (identityF20) {
        const managerIds = (await admin.economicGroupManager.findMany({
          where: { identity_id: identityF20 },
          select: { id: true },
        })).map(({ id }) => id);
        if (managerIds.length > 0) {
          await admin.platformAuditLog.deleteMany({ where: { entity: "economic_group_manager", entity_id: { in: managerIds } } });
        }
        await admin.$executeRawUnsafe(`DELETE FROM economic_group_managers WHERE identity_id = $1::uuid`, identityF20);
        await admin.authIdentityLink.deleteMany({ where: { identity_id: identityF20 } });
      }
      await admin.user.deleteMany({ where: { tenant_id: cenario.tenantA, email: `plataforma-${suffix}@san3-05.test` } });
      if (identityF20) await admin.authIdentity.deleteMany({ where: { id: identityF20 } });
      await limpar(admin, cenario);
    }
  });
}

/** Client que delega, a cada acesso, ao client da vez — o singleton do app troca de papel sem novo import. */
function roteado(alvo: { atual: PrismaClient }): PrismaClient {
  return new Proxy({} as PrismaClient, {
    get(_target, property) {
      const client = alvo.atual as unknown as Record<PropertyKey, unknown>;
      const value = client[property];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(alvo.atual) : value;
    },
    // `"$transaction" in client` (o assert do executor do rateio, B-O6R-06) pergunta ao client da vez.
    has(_target, property) {
      return property in (alvo.atual as object);
    },
  });
}

/** Igualdade de CONJUNTO: a ordem das listas que o app devolve não é estável entre as duas voltas (no CI do #523, run
 * 42734958946, T11d/T11e falharam só com os dois tenants trocados de posição — `allocatedCost 10/30`). Ordena cada lista,
 * recursivamente, pela forma serializada dos itens; a propriedade real é "o mesmo conjunto", não "a mesma ordem". */
function canonico(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonico).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, inner]) => [key, canonico(inner)]));
  return value;
}

/** Ids, tempos e carimbos de geração variam entre execuções; o resto do corpo tem de ser idêntico. */
function normalizar(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizar);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (/^(id|runId|calculationRunId|createdAt|updatedAt|startedAt|completedAt|generatedAt|createdBy)$/.test(key)) continue;
      if (key === "metadata" && inner && typeof inner === "object") {
        const { executionStartedAt: _a, executionCompletedAt: _b, ...rest } = inner as Record<string, unknown>;
        out[key] = normalizar(rest);
        continue;
      }
      out[key] = normalizar(inner);
    }
    return out;
  }
  return value;
}

function assertNonEmpty(value: unknown, chave: string): void {
  assert.notEqual(value, null, `${chave}: resultado nulo`);
  assert.notEqual(value, undefined, `${chave}: resultado ausente`);
  if (Array.isArray(value)) {
    assert.ok(value.length > 0, `${chave}: resultado vazio`);
    return;
  }
  if (typeof value === "string") {
    assert.ok(value.length > 0, `${chave}: resultado vazio`);
    return;
  }
  if (typeof value === "object") {
    assert.ok(Object.keys(value as Record<string, unknown>).length > 0, `${chave}: resultado vazio`);
  }
}

type TenantRow = { readonly tenantId: string };

/**
 * Respostas de plataforma agregam o banco inteiro. O diferencial compara somente as linhas criadas
 * por este cenário; contagens globais mudam legitimamente quando outra suíte grava entre as leituras.
 */
/** B-ASS-09 — as linhas da visão das 2 organizações do seed, com o grupo nomeado pelo papel no seed (S, T ou nenhum). */
function recortarVisao(value: unknown, cenario: Cenario) {
  const data = value as { period: string; groupBy: string; cost: { status: string }; lines: Array<Record<string, unknown>> };
  const linhas = data.lines.filter((line) => line.tenantId === cenario.tenantA || line.tenantId === cenario.tenantB);
  assert.equal(linhas.length, 2, "a visão precisa conter as duas organizações do seed");
  const grupo = (id: unknown): string => (id === cenario.grupoS ? "S" : id === cenario.grupoT ? "T" : id === null ? "nenhum" : `alheio:${String(id)}`);
  return {
    period: data.period,
    groupBy: data.groupBy,
    costStatus: data.cost.status,
    lines: linhas
      .map((line) => ({
        tenant: line.tenantId === cenario.tenantA ? "A" : "B",
        group: grupo(line.groupId),
        subscriptionSource: line.subscriptionSource,
        allocatedCost: line.allocatedCost,
        alert: line.alert,
      }))
      .sort((a, b) => a.tenant.localeCompare(b.tenant)),
  };
}

/** B-ASS-09 — os 2 grupos do seed na lista, com a contagem de membros vigentes hoje. */
function recortarGrupos(value: unknown, cenario: Cenario) {
  const grupos = (value as Array<Record<string, unknown>>).filter((group) => group.id === cenario.grupoS || group.id === cenario.grupoT);
  assert.equal(grupos.length, 2, "a lista precisa conter os dois grupos do seed");
  return grupos.map((group) => recortarGrupoResumo(group, cenario)).sort((a, b) => a.group.localeCompare(b.group));
}

function recortarGrupoResumo(value: unknown, cenario: Cenario) {
  const group = value as { id: string; memberCount: number };
  return { group: group.id === cenario.grupoS ? "S" : group.id === cenario.grupoT ? "T" : `alheio:${group.id}`, memberCount: group.memberCount };
}

function recortarMembros(value: unknown, cenario: Cenario) {
  return (value as Array<{ tenantId: string; validFrom: string; validTo: string | null; scheduled: boolean }>).map((member) => ({
    tenant: member.tenantId === cenario.tenantA ? "A" : member.tenantId === cenario.tenantB ? "B" : `alheio:${member.tenantId}`,
    validFrom: member.validFrom,
    validTo: member.validTo,
    scheduled: member.scheduled,
  }));
}

function recortarGrupo(value: unknown, cenario: Cenario) {
  const detail = value as { members: unknown };
  return { ...recortarGrupoResumo(value, cenario), members: recortarMembros(detail.members, cenario) };
}

function recortarOverview(value: unknown, cenario: Cenario) {
  const orgs = ((value as { orgs?: Array<Record<string, unknown> & { id: string }> }).orgs ?? [])
    .filter((org) => org.id === cenario.tenantA || org.id === cenario.tenantB);
  assert.deepEqual(orgs.map((org) => org.id).sort(), [cenario.tenantA, cenario.tenantB].sort(), "overview precisa conter as duas organizações do seed");
  return {
    activeOrgs: orgs.filter((org) => org.status === "active").length,
    totalOrgs: orgs.length,
    totalUsers: orgs.reduce((total, org) => total + Number(org.userCount), 0),
    orgs,
  };
}

function recortarResumoUso(value: unknown, sourceType: string) {
  const metrics = ((value as { metrics?: Array<{ quantity: number; sourceType: string }> }).metrics ?? [])
    .filter((metric) => metric.sourceType === sourceType);
  assert.ok(metrics.length > 0, `summary precisa conter o sourceType do seed: ${sourceType}`);
  return { metrics };
}

function recortarResumoPorTenant(value: unknown, cenario: Cenario) {
  const tenants = ((value as { tenants?: TenantRow[] }).tenants ?? [])
    .filter((tenant) => tenant.tenantId === cenario.tenantA || tenant.tenantId === cenario.tenantB);
  assert.deepEqual(tenants.map((tenant) => tenant.tenantId).sort(), [cenario.tenantA, cenario.tenantB].sort(), "summary precisa conter as duas organizações do seed");
  return { tenants };
}

function recortarLinhasPorTenant<T extends { readonly tenant_id: string }>(rows: readonly T[], cenario: Cenario): T[] {
  const seed = rows.filter((row) => row.tenant_id === cenario.tenantA || row.tenant_id === cenario.tenantB);
  assert.deepEqual(seed.map((row) => row.tenant_id).sort(), [cenario.tenantA, cenario.tenantB].sort(), "efeito global precisa conter as duas organizações do seed");
  return seed;
}

function cobranca(cenario: Cenario, runId: string, tenantId: string, valor: number) {
  return {
    calculationRunId: runId,
    tenantId,
    sourceAllocationRunId: cenario.allocationRunId,
    periodStart: new Date("2002-01-01T00:00:00.000Z"),
    periodEnd: new Date("2002-01-31T23:59:59.999Z"),
    allocatedCost: valor,
    includedCloudCost: 0,
    billableCost: valor,
    markupType: "percentage" as const,
    markupValue: 0,
    minimumMonthlyCharge: 0,
    grossChargeAmount: valor,
    discountAmount: 0,
    finalChargeAmount: valor,
    marginAmount: 0,
    currency: "BRL",
    status: "draft" as const,
    metadata: {},
  };
}

async function semearTarifaReconciliacao(admin: PrismaClient) {
  await admin.$executeRaw`
    INSERT INTO billing_provider_configs (provider, kind, environment)
    VALUES ('stripe', 'payment', 'sandbox') ON CONFLICT (provider) DO NOTHING
  `;
  const effectiveFrom = new Date(Date.UTC(9900, 0, 1) + SLOT_JANELA * 1_000);
  const dimensions = {
    provider: "stripe", currency: "BRL", payment_method: "pix", card_region: "not_applicable",
    installment_count: 0, effective_from: effectiveFrom,
  };
  return admin.billingProviderTariff.upsert({
    where: { provider_currency_payment_method_card_region_installment_count_effective_from: dimensions },
    create: { ...dimensions, fixed_fee_cents: 1, percentage_rate_micros: 0n, calculation_rule: "gross_up_minimum_net_v1" },
    update: {},
  });
}

/** Um recebimento de R$ 200,00 no balcão, pago agora: já dentro da taxa que o cenário acabou de ativar. */
async function semearRecebidoNoBalcao(admin: PrismaClient, tenant_id: string): Promise<void> {
  await admin.$transaction(async (tx) => {
    const paidAt = new Date();
    const branch = await tx.branch.create({ data: { tenant_id, name: "Filial sintética", code: "MARG" } });
    const yard = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "Pátio sintético", address: "Rua de teste" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT" } });
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_unidentified, unidentified_reason,
         status, entered_at, frozen_at)
      VALUES (${tenant_id}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, ${branch.id}::uuid, 'Autoridade sintética',
              true, 'Placa ilegível', 'RELEASE_IN_PROGRESS', ${paidAt}, ${paidAt})
      RETURNING id
    `;
    assert.ok(process);
    const account = await tx.financialAccount.create({ data: { tenant_id, name: "Caixa sintético" } });
    const competencia = paidAt.toISOString().slice(0, 7);
    const title = await tx.financialTitle.create({ data: {
      tenant_id, direction: "receivable", party_type: "other", party_name: "Pagador sintético", amount: "200.00", currency: "BRL",
      issue_date: paidAt, due_date: paidAt, status: "paid", competencia, yard_id: yard.id,
    } });
    const entry = await tx.financialEntry.create({ data: {
      tenant_id, account_id: account.id, title_id: title.id, yard_id: yard.id, direction: "in", amount: "200.00", currency: "BRL",
      payment_method: "pix", occurred_at: paidAt, competencia,
    } });
    const receivedBy = randomUUID();
    await tx.impoundManualSettlement.create({ data: {
      tenant_id, process_id: process.id, actor_user_id: receivedBy, created_by: receivedBy, client_action_id: `counter:${randomUUID()}`,
      request_fingerprint: "f".repeat(64), title_id: title.id, entry_id: entry.id, account_id: account.id, payment_method: "pix",
      amount: "200.00", paid_at: paidAt, receipt_snapshot: {}, origin: "counter",
    } });
  });
}

async function semearReconciliacao(admin: PrismaClient, tariff: Awaited<ReturnType<typeof semearTarifaReconciliacao>>) {
  return admin.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({ data: {
      name: "Reconciliação T11e", slug: `san3-recon-${randomUUID()}`, status: "inactive",
    } });
    const tenant_id = tenant.id;
    const branch = await tx.branch.create({ data: { tenant_id, name: "Filial sintética", code: "T11E" } });
    const yard = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "Pátio sintético", address: "Rua de teste" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT" } });
    const stamp = new Date(tariff.effective_from.getTime() + 1_000);
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_unidentified, unidentified_reason,
         status, entered_at, frozen_at)
      VALUES (${tenant_id}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, ${branch.id}::uuid, 'Autoridade sintética',
              true, 'Placa ilegível', 'RELEASE_IN_PROGRESS', ${stamp}, ${stamp})
      RETURNING id
    `;
    assert.ok(process);
    const connection = await tx.paymentConnection.create({ data: { tenant_id, provider: "stripe", scope: "organization", methods: ["pix"] } });
    await seedPaymentProviderConnection(tx, tenant_id, "stripe", connection.id);
    const intent = await tx.impoundPaymentIntent.create({ data: {
      tenant_id, process_id: process.id, amount: "1.01", methods: ["pix"], payer_name: "Pagador sintético",
      payer_document: "00000000000", provider: "stripe", payment_connection_id: connection.id,
      expires_at: new Date(stamp.getTime() + DIA_MS), settled_charge_ids: [],
    } });
    const ledger = await tx.impoundPaymentLedger.create({ data: {
      tenant_id, yard_id: yard.id, intent_id: intent.id, operation: "charge", provider: "stripe", external_reference: randomUUID(),
      service_due_cents: 100, platform_margin_rate_micros: 0n, platform_margin_cents: 0, provider_fee_cents: 1, amount_cents: 101,
      tariff_id: tariff.id, tariff_effective_from: tariff.effective_from, tariff_payment_method: tariff.payment_method,
      tariff_card_region: tariff.card_region, tariff_installment_count: tariff.installment_count,
      tariff_fixed_fee_cents: tariff.fixed_fee_cents, tariff_percentage_rate_micros: tariff.percentage_rate_micros,
      tariff_calculation_rule: tariff.calculation_rule, charge_business_at: stamp, request_fingerprint: "a".repeat(64),
    } });
    return tx.billingProviderReconciliation.create({ data: {
      tenant_id, yard_id: yard.id, intent_id: intent.id, ledger_id: ledger.id, provider: "stripe",
      expected_provider_fee_cents: 1, reason: "provider_fee_missing",
    } });
  });
}

async function semear(admin: PrismaClient, suffix: string, cenario: Cenario): Promise<void> {
  const tenantA = await admin.tenant.create({ data: { name: `SAN3-05 A ${suffix}`, slug: `san3-05-a-${suffix}` } });
  const tenantB = await admin.tenant.create({ data: { name: `SAN3-05 B ${suffix}`, slug: `san3-05-b-${suffix}` } });
  cenario.tenantA = tenantA.id;
  cenario.tenantB = tenantB.id;
  // B-ASS-09 — dois grupos do seed: S, com A vinculada desde 0999-01-01 (anterior a qualquer janela do arnês), e T, vazio.
  cenario.grupoS = (await admin.economicGroup.create({ data: { name: `SAN3-05 Grupo S ${suffix}` } })).id;
  cenario.grupoT = (await admin.economicGroup.create({ data: { name: `SAN3-05 Grupo T ${suffix}` } })).id;
  await admin.economicGroupMember.create({
    data: { tenant_id: tenantA.id, group_id: cenario.grupoS, valid_from: new Date("0999-01-01T00:00:00.000Z") },
  });

  const plan = await admin.subscriptionPlan.create({
    data: {
      code: `san3_05_plan_${suffix.replaceAll("-", "_")}`,
      kind: "base",
      name: "Plano de teste SAN3-05",
      description: "Catálogo efêmero da prova de RLS.",
    },
  });
  cenario.subscriptionPlanId = plan.id;
  cenario.subscriptionPlanCode = plan.code;
  await admin.subscriptionPlanVersion.create({
    data: {
      plan_id: plan.id,
      version: 1,
      valid_from: new Date("2000-01-01T00:00:00.000Z"),
      monthly_price: 0,
      included_users: 0,
      included_storage_gb: 0,
      extra_user_price: 0,
      extra_gb_price: 0,
      pricing_unit: "flat",
      modules: ["dashboard"],
    },
  });
  await admin.tenantSubscription.create({
    data: {
      tenant_id: tenantA.id,
      plan_id: plan.id,
      valid_from: new Date(cenario.subscriptionValidFrom()),
    },
  });

  // Intercalado (F12): A 01h, 03h, 05h; B 02h, 04h — a concatenação por organização só sai ordenada se reordenar.
  const eventos = [
    [tenantA.id, 1],
    [tenantB.id, 2],
    [tenantA.id, 3],
    [tenantB.id, 4],
    [tenantA.id, 5],
  ] as const;
  await admin.cloudUsageEvent.createMany({
    data: eventos.map(([tenantId, hora]) => ({
      tenant_id: tenantId,
      source_type: cenario.usageSourceType,
      metric_key: "storage_bytes_current",
      quantity: 10,
      unit: "bytes",
      occurred_at: new Date(JANELA_BASE_MS + hora * 60 * 60 * 1_000),
      metadata: {},
    })),
  });
  await admin.cloudUsageDailyAggregate.createMany({
    data: [
      { tenant_id: tenantA.id, date: new Date(`${DAILY_A}T00:00:00.000Z`), metric_key: "storage_bytes_current", quantity: 7, unit: "bytes", source_type: cenario.usageSourceType, metadata: {} },
      { tenant_id: tenantB.id, date: new Date(`${DAILY_B}T00:00:00.000Z`), metric_key: "storage_bytes_current", quantity: 3, unit: "bytes", source_type: cenario.usageSourceType, metadata: {} },
    ],
  });

  const importado = await admin.cloudCostImport.create({
    data: {
      provider: "aws",
      source_type: "mock_fixture",
      status: "completed",
      period_start: new Date(MES_INICIO),
      period_end: new Date(MES_FIM),
      imported_at: new Date(MES_FIM),
      row_count: 1,
      total_unblended_cost: 40,
      currency: "BRL",
      metadata: {},
    },
  });
  cenario.costImportId = importado.id;
  await admin.cloudCostLineItem.create({
    data: {
      import_id: importado.id,
      provider: "aws",
      billing_period_start: new Date(MES_INICIO),
      billing_period_end: new Date(MES_FIM),
      service_code: "AmazonS3",
      usage_type: "TimedStorage-ByteHrs",
      usage_amount: 40,
      usage_unit: "bytes",
      unblended_cost: 40,
      currency: "BRL",
      raw_line_hash: `san3-05-${suffix}`,
      metadata: {},
    },
  });

  const run = await admin.cloudCostAllocationRun.create({
    data: {
      provider: "aws",
      status: "completed",
      period_start: new Date(MES_INICIO),
      period_end: new Date(MES_FIM),
      strategy: "usage_weighted_v1",
      total_imported_cost: 40,
      total_allocated_cost: 40,
      currency: "BRL",
      completed_at: new Date(MES_FIM),
      metadata: { origem: "san3-05-teste" },
    },
  });
  cenario.allocationRunId = run.id;
  for (const [tenantId, custo] of [[tenantA.id, 30], [tenantB.id, 10]] as const) {
    await admin.tenantCloudCostAllocation.create({
      data: {
        allocation_run_id: run.id,
        tenant_id: tenantId,
        provider: "aws",
        period_start: new Date(MES_INICIO),
        period_end: new Date(MES_FIM),
        service_code: "AmazonS3",
        allocation_method: "storage_usage_weight",
        allocated_cost: custo,
        currency: "BRL",
        source_cost_line_item_ids: [],
        metadata: {},
      },
    });
    // Regra POR ORGANIZAÇÃO, vigente só em 2001: prevalece sobre regra default que outra suíte do lote crie.
    const rule = await admin.cloudChargeRule.create({
      data: {
        tenant_id: tenantId,
        name: `SAN3-05 ${suffix}`,
        priority: 1000,
        effective_from: new Date(MES_INICIO),
        effective_until: new Date(MES_FIM),
        currency: "BRL",
        markup_type: "percentage",
        markup_value: 10,
        metadata: {},
      },
    });
    cenario.ruleIds.push(rule.id);
  }
}

async function limpar(admin: PrismaClient, cenario: Cenario): Promise<void> {
  const tenantIds = [cenario.tenantA, cenario.tenantB].filter(Boolean);
  if (tenantIds.length === 0) return;
  await admin.tenantCloudCharge.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  if (cenario.calculationRunIds.length > 0) {
    await admin.cloudChargeCalculationRun.deleteMany({ where: { id: { in: cenario.calculationRunIds } } });
  }
  if (cenario.allocationRunId) {
    await admin.cloudChargeCalculationRun.deleteMany({ where: { source_allocation_run_id: cenario.allocationRunId } });
  }
  await admin.cloudChargeRule.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.tenantCloudCostAllocation.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  if (cenario.allocationRunIds.length > 0) {
    await admin.cloudCostAllocationRun.deleteMany({ where: { id: { in: cenario.allocationRunIds } } });
  }
  if (cenario.allocationRunId) await admin.cloudCostAllocationRun.deleteMany({ where: { id: cenario.allocationRunId } });
  if (cenario.costImportId) await admin.cloudCostImport.deleteMany({ where: { id: cenario.costImportId } });
  await admin.cloudUsageDailyAggregate.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.cloudUsageEvent.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.tenantSubscriptionAddon.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.tenantUsageDaily.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  // B-ASS-08b — se o cenário do canal falhar no meio, as linhas dele (FK Restrict para tenants) não podem travar a limpeza.
  await admin.billingOutbox.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.subscriptionStatementCharge.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.billingStatementRef.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.subscriptionCredit.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.subscriptionStatementPayment.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.subscriptionStatement.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.tenantSubscription.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  // B-ASS-09 — os vínculos (FK RESTRICT para tenants), a trilha deles e os 2 grupos do seed.
  await admin.economicGroupMember.deleteMany({ where: { tenant_id: { in: tenantIds } } });
  await admin.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = ANY($1::uuid[]) AND action LIKE 'economic_group.%'`, tenantIds);
  const grupos = [cenario.grupoS, cenario.grupoT].filter(Boolean);
  if (grupos.length > 0) await admin.economicGroup.deleteMany({ where: { id: { in: grupos } } });
  await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  if (cenario.subscriptionPlanId) {
    await admin.subscriptionPlanVersion.deleteMany({ where: { plan_id: cenario.subscriptionPlanId } });
    await admin.subscriptionPlan.deleteMany({ where: { id: cenario.subscriptionPlanId } });
  }
}

/**
 * O proxy TEM de atravessar o `$transaction`: o envoltório opera sobre o `tx` que o `forEachTenantRls` recebe.
 * Um proxy só no client de fora ficaria verde por nunca ser chamado.
 */
function comModelo<T extends object>(client: T, modelo: string, sobrescrever: (delegate: object) => Record<string, unknown>): T {
  const envolver = (alvo: object): object =>
    new Proxy(alvo, {
      get(inner, property, receiver) {
        if (property === "$transaction") {
          const original = Reflect.get(inner, property, receiver) as (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => Promise<unknown>;
          return (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => original.call(inner, (tx: unknown) => fn(envolver(tx as object)), options);
        }
        const value = Reflect.get(inner, property, receiver);
        if (property === modelo && value && typeof value === "object") {
          const extra = sobrescrever(value as object);
          return new Proxy(value as object, {
            get(delegate, key, delegateReceiver) {
              if (typeof key === "string" && key in extra) return extra[key];
              const inner2 = Reflect.get(delegate, key, delegateReceiver);
              return typeof inner2 === "function" ? (inner2 as (...args: unknown[]) => unknown).bind(delegate) : inner2;
            },
          });
        }
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(inner) : value;
      },
    });
  return envolver(client) as T;
}

function comFindManyQueVaza<T extends object>(client: T, modelo: string, tenantAlheio: string): T {
  return comModelo(client, modelo, (delegate) => ({
    async findMany(args: unknown) {
      const rows = (await (delegate as Record<string, (input: unknown) => Promise<unknown[]>>).findMany!(args)) as Array<Record<string, unknown>>;
      return rows.map((row) => ({ ...row, tenant_id: tenantAlheio }));
    },
  }));
}

function comCreateQueFalha<T extends object>(client: T, falharNaChamada: number): T {
  let chamadas = 0;
  return comModelo(client, "tenantCloudCharge", (delegate) => ({
    async create(args: unknown) {
      chamadas += 1;
      if (chamadas >= falharNaChamada) throw new Error("falha injetada na gravação da cobrança");
      return (delegate as Record<string, (input: unknown) => Promise<unknown>>).create!(args);
    },
  }));
}

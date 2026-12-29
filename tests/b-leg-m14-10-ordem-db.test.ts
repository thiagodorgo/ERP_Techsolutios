import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { RlsYardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { planM01Projection } from "../src/modules/legacy-import/importers/m01-projection.js";
import { cpfDeTeste } from "./helpers/cpf-de-teste.js";
import { withTenantRls } from "../src/database/rls.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { LegacyImportLeaseIdentity, LegacyM01LinkPlan, ProjectLegacyM01ProcessesInput, ProjectLegacyM08PeopleInput } from "../src/modules/legacy-import/legacy-import.types.js";
import { LegacyImportIssuesService, legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { createWorld, prepareLoad, readLoad, sourceSystem, type Organization } from "./fixtures/legacy-m01/world.js";
import { m08Input } from "./helpers/legacy-m08-input.js";
import { additional, inspections } from "./fixtures/legacy-m01/rows.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LEGACY_M08_KEY_COLUMNS, LEGACY_VE_PROC_CIDADE_REMEDIADA, planLegacyEntryParties, type LegacyM08Table } from "../src/modules/legacy-import/importers/m08.js";
import { LEGACY_M05_KEY_COLUMNS, LEGACY_M05_TABLES, type LegacyM05Table } from "../src/modules/legacy-import/importers/m05.js";
import { planLegacyGeography } from "../src/modules/legacy-import/importers/geographic.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { applyLegacyM08People } from "../src/modules/legacy-import/importers/m08.import.js";
import { createPrismaM08PeopleTarget } from "../src/modules/legacy-import/importers/m08-prisma.target.js";
import { cleanupIdentityFixture, createOrgWithUser } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

function csvColumns(table: string): string[] {
  return readFileSync(new URL("../docs/migracao-legado/esquema-esperado.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => line.split(";")).filter(([name]) => name === table).map(([, column]) => column!);
}

const FOTO_NAMES = Array.from({ length: 11 }, (_, index) => `ve_nome_foto_adicional${index + 1}`);

// Linhas completas como em tests/leg-m08-08-import.test.ts: todas as colunas do esquema esperado com
// valor sintético; *_empresa vazia (sem de-para de organização nesta fixture), contadores de foto
// limpos e *_uf válido (o CHECK party_contacts_payload_chk exige state '^[A-Z]{2}$' no contato ADDRESS).
function syntheticRow(table: LegacyM08Table, overrides: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const key = LEGACY_M08_KEY_COLUMNS[table];
  const row: Record<string, unknown> = {};
  for (const column of csvColumns(table)) {
    if (column === key) row[column] = "1";
    else if (/^(?:at|au|mt|pa|pe|ve|vea|va|vd)_empresa$/.test(column)) row[column] = "";
    else if (/_uf$/.test(column)) row[column] = "SP";
    else if (FOTO_NAMES.includes(column)) row[column] = "";
    else if (column === "ve_qnt_foto_reparo") row[column] = "7";
    else if (column === "ve_qnt_foto_docto") row[column] = "3";
    else row[column] = `sintetico-${column}`;
  }
  return { ...row, ...overrides };
}

test("T-46 ordem: razões por classe, travas financeiras e retomada do mesmo lote", async (t) => {
  const world = await createWorld(t);
  const { h, a } = world;
  const fixture = await prepareOrderFixture(world);
  const sourceSnapshot = `t46-${randomUUID()}`;
  const bankSentinel = "89764521";
  const citySentinel = "764913";
  const namesSentinel = "Nome Sintético T46";
  const ownerAndDriver = {
    ...fixture.vehicle, ve_prop_nome: namesSentinel, ve_prop_cpfcnpj: "",
    ve_condutor_nome: "Condutor Sintético T46", ve_condutor_cpf: "",
    ve_tem_procurador: "S", ve_proc_nome: "Procurador Sintético T46", ve_proc_cpfcnpj: cpfDeTeste(),
    ve_proc_cidade: citySentinel, ve_proc_end: "Rua Sintética", ve_proc_end_num: "45",
    ve_proc_cep: "01001000", ve_proc_uf: "SP", ve_obs_entrada: "Observação sintética",
  };
  const vehicleRows = fixture.rows.map((row) => row.ve_id === fixture.vehicle.ve_id ? ownerAndDriver
    : row.ve_id === "6" ? { ...row, ve_leilao_num: "10" } : row);
  const buyerRows = ["5", "6", "8", "999"].map((key, index) => ({
    ...additional[0], vea_id: String(201 + index), vea_id_veic: key,
    vea_comprador_nome: "", vea_comprador_cpfcnpj: "", vea_bloqueio: "",
  }));
  const bankYard = { ...fixture.localPatios[0]!, pa_conta_num: bankSentinel };
  const payoutYardKey = "P2";
  const payoutYardId = a.yards.get(payoutYardKey)!;
  const m05Fields = (table: LegacyM05Table) => [
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields, ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].redactedFields,
  ];
  const m05Row = (table: LegacyM05Table, key: string, fields: Readonly<Record<string, unknown>>) => ({
    ...Object.fromEntries(m05Fields(table).map((field) => [field, null])),
    [LEGACY_M05_KEY_COLUMNS[table]]: key, ...fields,
  });
  const accessScopes = new RlsUserAccessScopeRepository(h.client);
  const issuesService = new LegacyImportIssuesService(new PrismaLegacyImportIssueRepository(h.client), accessScopes, new RlsYardBranchReader(h.client));
  const reconciliation = new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(h.client), accessScopes);
  const actor: AuthenticatedActor = { ...fixture.actor, permissions: [
    ...fixture.actor.permissions, "legacy_import:read", "legacy_import:read_holds",
    "legacy_import:hold_resolve", "legacy_import:read_reconciliation", "payouts:reconcile",
  ] };
  const approvedAt = new Date("2026-01-01T00:00:00Z");
  const repository = new PrismaLegacyImportRepository(h.client, () => new Date("2026-11-18T12:00:00Z"), {
    businessDay: (today) => today,
    async readTaxRules() {
      const common = { yardId: payoutYardId, scopeType: "YARD", status: "ACTIVE", approvedBy: a.userId, approvedAt };
      return [{ ...common, taxLevel: "MUNICIPAL", ratePercent: "5" }, { ...common, taxLevel: "STATE", ratePercent: "12" }];
    },
  });
  const service = new LegacyImportService(new LegacyImportBatchRunner(repository, () => fixture.cutover));
  const input = {
    ...fixture.input, sourceSnapshot,
    tables: fixture.input.tables.map((table) => table.name === "teste" ? {
      ...table, keyColumns: ["te_id"], businessDateColumn: "te_inicio",
      cleanup: { stateColumn: "te_fim", ambiguousStates: ["?"] },
      rows: [{ te_id: "1", te_inicio: "2026-02-30", te_fim: "?" }],
    } : table),
    manifest: { ...fixture.input.manifest, teste: 1 },
    m08People: m08Input({ patios: [bankYard], veiculos: vehicleRows, veiculos_adicional: buyerRows }),
    m02Projection: { snapshotDate: fixture.cutover, tables: [{ name: "vistoria", rows: [
      { ...inspections[0]!, vev_data_vistoria: "2026-02-30", vev_es: "X", vev_km: "texto" },
      { ...inspections[0]!, vev_id: "3", vev_id_veiculo: "" },
    ] }] },
    geographicProjection: planLegacyGeography({
      sourceSystem, version: sourceSnapshot,
      cidades: [
        { cid_id: "1", cid_cod: "", cid_nome: "Cidade Alfa", cid_uf: "SP", cid_apagado: "N" },
        { cid_id: "2", cid_cod: "1234567", cid_nome: "Cidade Beta", cid_uf: "SP", cid_apagado: "N" },
      ],
      cidadesIbge: [], ufAtendida: [{ uf_id: "1", uf_sigla: "XX", uf_apagado: "N" }], unidFed: [], tabelaServicos: [],
    }),
    m05Projection: {
      inventory: LEGACY_M05_TABLES.flatMap((table) => m05Fields(table).map((column) =>
        ({ itemId: `${table}.${column}`, description: "historico → HistoricalRecord", usage: "" }))),
      rows: {
        patios: [m05Row("patios", payoutYardKey, { pa_perc: "20", pa_apagado: "N", pa_empresa: "E1" })],
        patio_split: [m05Row("patio_split", "91", { ps_patio: "991", ps_id_pessoa: "992", ps_nome_pessoa: "Teste" })],
        pessoas: [m05Row("pessoas", "92", { pe_percentual: "25" })],
      },
    },
    m10Projection: { payments: [{
      pag_id: "1", pag_processo: "PRC-SINTETICO", pag_conta: "teste", pag_mes: "2026-05",
      pag_beneficiario: "52998224725", pag_calculado: "150.00", pag_cobrado: "150.00",
      pag_pago: "150.00", pag_liquido: "150.00", pag_estornado: "0.00", pag_saldo: "0.00",
      pag_data: "2026-05-10", pag_gateway_token: "token-sintetico-t46",
    }] },
  };
  // A marca vigente mantém o valor suspeito fora do endereço; a evidência da coluna fica na trilha.
  assert.equal(LEGACY_VE_PROC_CIDADE_REMEDIADA, false);
  const attorney = planLegacyEntryParties([ownerAndDriver]).parties.find(({ roles }) => roles.some(({ role }) => role === "ATTORNEY"));
  assert.ok(attorney);
  assert.doesNotMatch(JSON.stringify(attorney.snapshots), new RegExp(citySentinel));
  await assert.rejects(service.run(actor, input), /legacy_import_blocking_issues_open/);
  const batch = await h.admin.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: a.tenantId, source_snapshot: sourceSnapshot } });
  const readIssues = (code?: string) => h.admin.legacyImportIssue.findMany({
    where: { tenant_id: a.tenantId, import_batch_id: batch.id, issue_code: code }, orderBy: { id: "asc" },
  });
  const blocked = await reconciliation.get(actor, batch.id);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.issueSummary?.openBlocking, 2);
  const allIssues = await readIssues();
  assert.deepEqual(allIssues.filter(({ severity }) => severity === "blocking").map(({ issue_code }) => issue_code).sort(),
    ["CONTA_BANCARIA_A_CONFIRMAR", "M05_E07"]);
  const town = allIssues.find(({ issue_code }) => issue_code === "MEDICAO_MISTURADA");
  assert.match(town?.reason ?? "", /cidade_suspeita_no_legado \(ve_proc_cidade\)/);
  const documents = allIssues.find(({ issue_code, source_key_ref }) => issue_code === "DOCUMENTO_INVALIDO" &&
    source_key_ref === legacyIssueKeyRef(sourceSystem, "veiculos", fixture.vehicle.ve_id));
  assert.match(documents?.reason ?? "", /documento_vazio_no_legado \(ve_prop_cpfcnpj\)/);
  assert.match(documents?.reason ?? "", /documento_vazio_no_legado \(ve_condutor_cpf\)/);
  assert.ok(!allIssues.some(({ source_key_ref }) => source_key_ref === legacyIssueKeyRef(sourceSystem, "veiculos_adicional", "201")));
  assert.ok(!allIssues.some(({ source_key_ref }) => source_key_ref === legacyIssueKeyRef(sourceSystem, "veiculos_adicional", "202")));
  const reasonCounts = new Map(blocked.issueSummary?.reasons.map(({ reason, severity, count }) => [reason, [severity, count]]));
  for (const [reason, severity, count] of [
    ["documento_vazio_no_legado", "review", 2], ["cidade_suspeita_no_legado", "review", 1],
    ["comprador_em_branco_leilao_com_saida_no_legado", "info", 1],
    ["comprador_em_branco_leilao_sem_saida_no_legado", "review", 1],
    ["ficha_adicional_sem_veiculo_no_legado", "review", 1],
    ["patio_nao_mapeado", "review", 1],
    ["data_vistoria_invalida", "review", 1], ["sentido_vistoria_invalido", "review", 1],
    ["quilometragem_invalida", "review", 1], ["veiculo_ausente", "review", 1],
    ["Correspondência de pátio ausente.", "review", 1], ["Correspondência de pessoa ausente.", "review", 2],
    ["Percentual de pessoa é apenas histórico.", "review", 1],
    ["Linha de teste preservada no acervo e fora dos totais financeiros.", "info", 1],
    ["Credencial de pagamento antigo removida do acervo; o valor original não é preservado no arquivo.", "info", 1],
    ["Linha de teste preservada e excluída dos totais.", "info", 1],
    ["Data inválida preservada para decisão humana.", "review", 1],
    ["Situação de abertura ambígua preservada para revisão.", "review", 1],
    ["conta_bancaria_legado_a_confirmar", "blocking", 1],
    ["Falta definir recebedor: regra de repasse do pátio não cadastrada.", "blocking", 1],
  ] as const) assert.deepEqual(reasonCounts.get(reason), [severity, count], reason);
  for (const code of ["GEOGRAPHIC_EMPTY_CODE", "GEOGRAPHIC_NAME_MISMATCH", "GEOGRAPHIC_EXTRA_UF"]) {
    assert.ok(blocked.issueSummary?.reasons.some((reason) => reason.code === code && reason.severity === "review" && reason.count === 1), code);
  }
  for (const privateValue of [bankSentinel, citySentinel, namesSentinel, "ve_proc_cidade", "ve_prop_cpfcnpj", "\"XX\"", "token-sintetico-t46"]) {
    assert.ok(!JSON.stringify(blocked).includes(privateValue), privateValue);
  }
  const bank = allIssues.find(({ issue_code }) => issue_code === "CONTA_BANCARIA_A_CONFIRMAR")!;
  const payout = allIssues.find(({ issue_code }) => issue_code === "M05_E07")!;
  const decision = { state: "resolved", resolutionNote: "Conferência sintética do financeiro" } as const;
  await assert.rejects(issuesService.resolve(actor, payout.id, decision), { reason: "payout_profile_missing" });
  await issuesService.resolve(actor, bank.id, decision);
  await assert.rejects(service.run(actor, { ...input, existingBatchId: batch.id }), /legacy_import_blocking_issues_open/);
  assert.equal((await reconciliation.get(actor, batch.id)).issueSummary?.openBlocking, 1);

  const payouts = new PayoutService(new RlsPrismaPayoutRepository(h.client), () => approvedAt, accessScopes);
  const recipient = await payouts.createRecipient(actor, {
    effectiveFrom: approvedAt.toISOString(), yardId: payoutYardId, displayName: "Recebedor Sintético", paymentAccountRef: "conta-ficticia",
  });
  await payouts.confirmRecipientAccount(actor, recipient.id);
  await payouts.publishYardPayoutProfile(actor, { yardId: payoutYardId, receiptMode: "PLATFORM_ACCOUNT", shares: [
    { recipientId: recipient.id, percentage: "100" },
  ] });
  await issuesService.resolve(actor, payout.id, decision);
  const closed = await service.run(actor, { ...input, existingBatchId: batch.id });
  assert.equal(closed.id, batch.id);
  assert.equal(closed.state, "done");
  assert.equal(closed.rows_read, closed.rows_written + closed.rows_held + closed.rows_skipped_structure_only);
  const finalReport = await reconciliation.get(actor, batch.id);
  assert.equal(finalReport.status, "ready");
  assert.equal(finalReport.issueSummary?.openBlocking, 0);
  assert.deepEqual((closed.checkpoint as { issueSummary: unknown }).issueSummary, finalReport.issueSummary);
  const finalIssuesById = new Map((await readIssues()).map(({ id, reason }) => [id, new Set(reason.split(";"))]));
  for (const { id, reason } of allIssues) {
    for (const part of reason.split(";")) assert.ok(finalIssuesById.get(id)?.has(part));
  }
});

test("T-49 ordem: pessoa ligada ao veiculo da propria ficha e replay", async () => {
  assert.ok(connectionString, "DATABASE_URL obrigatório");
  const admin = createPrismaClient(connectionString);
  const suffix = `t49-${randomUUID()}`;
  const org = await createOrgWithUser(admin, { name: suffix, slug: suffix, email: `${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
  const where = { tenant_id: org.tenantId };
  try {
    await admin.userAccessScope.create({ data: { ...where, user_id: org.userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId } });
    const profile = await admin.jurisdictionProfile.create({ data: { ...where, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" } });
    const batch = await admin.legacyImportBatch.create({ data: { ...where, source_snapshot: suffix, extractor_version: "test", transformer_version: "test", dictionary_version: "test", scope: "people", operator_id: org.userId, created_by: org.userId, updated_by: org.userId } });
    const processes = [];
    for (const key of ["10", "20", "30"]) {
      const process = await admin.impoundProcess.create({ data: { ...where, profile_id: profile.id, vehicle_unidentified: true, unidentified_reason: "fixture", status: "ACTIVE_CUSTODY", entered_at: new Date(0), origin_authority: "fixture", regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [] } });
      processes.push(process);
      await admin.legacyRecordMap.create({ data: { ...where, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key, target_model: "ImpoundProcess", target_id: process.id, relation_type: "1:1", import_batch_id: batch.id, created_by: org.userId, updated_by: org.userId } });
    }
    const actor = { tenantId: org.tenantId, userId: org.userId, email: `${suffix}@example.invalid`, roles: ["tenant_admin"], authType: "jwt" as const };
    const accessScopeReader = { async listByUserForTenant(userId: string, tenantId: string) { return admin.userAccessScope.findMany({ where: { user_id: userId, tenant_id: tenantId } }); } };
    const target = await createPrismaM08PeopleTarget(admin, { actor, importBatchId: batch.id, accessScopeReader });
    const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1).map((line) => { const fields = line.split(";"); return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! }; });
    // Campos de ficha/veículo/pessoa sobrescritos na linha completa; o resto fica sintético.
    const veiculosComum = { ve_data_entrada: "2024-03-10", ve_data_saida: "", ve_pagador_nome: "", ve_condutor_nome: "", ve_tem_procurador: "N", ve_proc_nome: "" };
    const rows = {
      veiculos: [
        syntheticRow("veiculos", { ...veiculosComum, ve_id: "10", ve_prop_nome: "Proprietario Um", ve_prop_cpfcnpj: "52998224725" }),
        syntheticRow("veiculos", { ...veiculosComum, ve_id: "20", ve_prop_nome: "Proprietario Dois", ve_prop_cpfcnpj: "52998224725" }),
        syntheticRow("veiculos", { ...veiculosComum, ve_id: "30", ve_prop_nome: "", ve_prop_cpfcnpj: "52998224725", ve_condutor_nome: "Condutor Tres", ve_condutor_cpf: "52998224725" }),
      ],
      veiculos_documentos: [
        syntheticRow("veiculos_documentos", { vd_id: "10", vd_id_veiculo: "20", vd_data: "2024-03-10", vd_tipo_documento: "Liberacao", vd_lib_nome: "Recebedor", vd_lib_cpfcnpj: "52998224725" }),
        syntheticRow("veiculos_documentos", { vd_id: "11", vd_id_veiculo: "20", vd_data: "2024-04-10", vd_tipo_documento: "Liberacao", vd_lib_nome: "Recebedor", vd_lib_cpfcnpj: "52998224725" }),
      ],
      veiculos_apresentar: [syntheticRow("veiculos_apresentar", { ve_id: "10", ve_data_apresentacao: "2024-03-10", ve_prop_nome: "Apresentacao", ve_prop_cpfcnpj: "52998224725" })],
      veiculos_autorizados: [syntheticRow("veiculos_autorizados", { va_id: "10", va_data: "2024-03-10", va_prop_nome: "Autorizado", va_prop_cpfcnpj: "52998224725" })],
      veiculos_adicional: [
        syntheticRow("veiculos_adicional", { vea_id: "10", vea_id_veic: "20", vea_comprador_nome: "Pessoa Um", vea_comprador_cpfcnpj: "52998224725" }),
        syntheticRow("veiculos_adicional", { vea_id: "20", vea_id_veic: "30", vea_comprador_nome: "Pessoa Dois", vea_comprador_cpfcnpj: "52998224725" }),
      ],
    };
    for (let replay = 0; replay < 2; replay++) await applyLegacyM08People({ sourceSystem: "patio_legacy", importBatchId: batch.id, inventory, rows, target });
    const roles = await admin.processPartyRole.findMany({ where, orderBy: { process_id: "asc" } });
    assert.equal(roles.length, 7);
    assert.equal(new Set(roles.map((role) => role.party_id)).size, 1);
    assert.deepEqual(roles.filter(({ role }) => role === "RECIPIENT")
      .map(({ effective_at, snapshot }) => [effective_at.toISOString(), (snapshot as { legacyFicheRef: string }).legacyFicheRef]).sort(), [
      ["2024-03-10T12:00:00.000Z", legacyIssueKeyRef("patio_legacy", "veiculos_documentos", "10")],
      ["2024-04-10T12:00:00.000Z", legacyIssueKeyRef("patio_legacy", "veiculos_documentos", "11")],
    ]);
    assert.deepEqual(roles.map((role) => [role.process_id, role.role, (role.snapshot as { displayName: string }).displayName]).sort(), [
      [processes[0]!.id, "OWNER", "Proprietario Um"],
      [processes[1]!.id, "OWNER", "Proprietario Dois"],
      [processes[2]!.id, "DRIVER", "Condutor Tres"],
      [processes[1]!.id, "BUYER", "Pessoa Um"],
      [processes[2]!.id, "BUYER", "Pessoa Dois"],
      [processes[1]!.id, "RECIPIENT", "Recebedor"],
      [processes[1]!.id, "RECIPIENT", "Recebedor"],
    ].sort());
  } finally {
    await admin.processPartyRole.deleteMany({ where });
    await admin.partyDocument.deleteMany({ where });
    await admin.partyContact.deleteMany({ where });
    await admin.partyKind.deleteMany({ where });
    await admin.legacyImportIssue.deleteMany({ where });
    await admin.legacyRecordMap.deleteMany({ where });
    await admin.historicalRecord.deleteMany({ where });
    await admin.legacyImportBatch.deleteMany({ where });
    await admin.party.deleteMany({ where });
    await admin.impoundProcess.deleteMany({ where });
    await admin.jurisdictionProfile.deleteMany({ where });
    await admin.userAccessScope.deleteMany({ where });
    await cleanupIdentityFixture(admin, [org.tenantId]);
    await admin.$disconnect();
  }
});

type World = Awaited<ReturnType<typeof createWorld>>;

function readOrderState(h: World["h"], org: Organization) {
  const where = { tenant_id: org.tenantId };
  const orderBy = { id: "asc" } as const;
  return withTenantRls(h.client, org.tenantId, async (tx) => ({
    batches: await tx.legacyImportBatch.findMany({ where, orderBy }),
    leases: await tx.legacyImportTenantLease.findMany({ where }),
    parties: await tx.party.findMany({ where, orderBy }),
    contacts: await tx.partyContact.findMany({ where, orderBy }),
    documents: await tx.partyDocument.findMany({ where, orderBy }),
    kinds: await tx.partyKind.findMany({ where, orderBy }),
    roles: await tx.processPartyRole.findMany({ where, orderBy }),
    binding: await tx.legacyImportTenantBranchBinding.findMany({ where }),
  }));
}

async function prepareOrderFixture({ h, a, b }: World) {
  const fixture = await prepareLoad(h, a, b);
  const vehicle = fixture.rows.find(({ ve_id }) => ve_id === "5")!;
  const m01Projection = fixture.input.m01Projection!;
  const m08People = m08Input({
    veiculos: [vehicle],
    veiculos_adicional: [{
      ...additional[0]!,
      vea_id: "81", vea_id_veic: "5", vea_empresa: "E1",
      vea_comprador_nome: "", vea_comprador_cpfcnpj: "",
      vea_bloqueio: "", vea_tem_renajud: "", vea_financiado: "", vea_roubo: "",
    }],
  });
  return {
    ...fixture, vehicle,
    input: {
      ...fixture.input, existingBatchId: undefined, sourceSnapshot: "ordem-novo-lote",
      m01Projection, m08People, m02Projection: undefined,
    },
  };
}

test("ordem: pessoas, processos e vinculos num lote so", async (t) => {
  const world = await createWorld(t);
  const { h, a } = world;
  const fixture = await prepareOrderFixture(world);
  const calls: string[] = [];
  let peopleLease: LegacyImportLeaseIdentity | undefined;
  class ObservedRepository extends PrismaLegacyImportRepository {
    override async projectM08People(tenantId: string, input: ProjectLegacyM08PeopleInput, lease: LegacyImportLeaseIdentity) {
      calls.push("pessoas");
      peopleLease = lease;
      const result = await super.projectM08People(tenantId, input, lease);
      assert.equal(result.roles, 0);
      return result;
    }
    override async projectM01Processes(
      tenantId: string, input: ProjectLegacyM01ProcessesInput, lease: LegacyImportLeaseIdentity,
      onLinkPlan?: (plan: LegacyM01LinkPlan) => void,
    ) {
      calls.push("processos");
      assert.strictEqual(lease, peopleLease);
      assert.equal(lease.batchId, input.importBatchId);
      const state = await readLoad(h, a);
      assert.equal(state.records.filter((record) => record.import_batch_id === input.importBatchId).length, 2);
      assert.equal(state.parties.length, 1);
      assert.equal(state.processes.length, 0);
      assert.equal((await readOrderState(h, a)).roles.length, 0);
      return super.projectM01Processes(tenantId, input, lease, onLinkPlan);
    }
    override async linkM08ProcessRoles(
      tenantId: string, input: ProjectLegacyM08PeopleInput & { plan: LegacyM01LinkPlan }, lease: LegacyImportLeaseIdentity,
    ) {
      calls.push("vínculos");
      assert.strictEqual(lease, peopleLease);
      assert.equal(lease.batchId, input.importBatchId);
      assert.equal((await readLoad(h, a)).processes.length, 1);
      assert.equal((await readOrderState(h, a)).roles.length, 0);
      return super.linkM08ProcessRoles(tenantId, input, lease);
    }
  }
  const service = new LegacyImportService(new LegacyImportBatchRunner(new ObservedRepository(h.client), () => fixture.cutover));
  const before = await readOrderState(h, a);
  const { m08People, ...withoutPeople } = fixture.input;
  await assert.rejects(async () => service.run(fixture.actor, withoutPeople), /legacy_m08_required_for_m01/);
  assert.deepEqual(await readOrderState(h, a), before);
  assert.deepEqual(calls, []);

  const batch = await service.run(fixture.actor, { ...withoutPeople, m08People });
  assert.deepEqual(calls, ["pessoas", "processos", "vínculos"]);
  assert.equal(batch.state, "done");
  assert.equal(batch.operator_id, fixture.actor.userId);
  const state = await readLoad(h, a);
  const after = await readOrderState(h, a);
  assert.equal(after.batches.length, before.batches.length + 1);
  assert.equal(after.leases.length, 0);
  const party = state.parties[0]!;
  const process = state.processes[0]!;
  assert.deepEqual(state.maps.filter(({ source_table, target_model }) =>
    source_table === "veiculos" && ["Party", "HistoricalRecord", "ImpoundProcess"].includes(target_model))
    .map(({ import_batch_id, target_model }) => [target_model, import_batch_id]).sort(),
  [["HistoricalRecord", batch.id], ["ImpoundProcess", batch.id], ["Party", batch.id]]);
  assert.deepEqual(after.roles.map(({ process_id, party_id, role }) => [process_id, party_id, role]), [[process.id, party.id, "OWNER"]]);
});

test("ordem: executor de outra organizacao e recusado", async (t) => {
  const world = await createWorld(t);
  const { h, a, b } = world;
  const fixture = await prepareOrderFixture(world);
  const service = new LegacyImportService(new LegacyImportBatchRunner(new PrismaLegacyImportRepository(h.client), () => fixture.cutover));
  const snapshot = () => Promise.all([readOrderState(h, a), readLoad(h, a), readOrderState(h, b), readLoad(h, b)]);
  const before = await snapshot();
  const platformActor = {
    ...fixture.actor, tenantId: b.tenantId, userId: b.userId,
    roles: ["platform_admin"], permissions: ["platform:legacy-import:run"],
  } as const;
  await assert.rejects(async () => service.run(platformActor, fixture.input), /legacy_m08_actor_tenant_mismatch/);
  assert.deepEqual(await snapshot(), before);
});

test("T-42/T-46 ordem: ficha adicional reaproveitada sem veículo gera uma pendência nominal", async (t) => {
  const world = await createWorld(t);
  const { h, a } = world;
  const { actor, cutover, input } = await prepareOrderFixture(world);
  const sourceTable = "veiculos_adicional";
  const sourceKey = "91";
  const sourceKeyRef = legacyIssueKeyRef(sourceSystem, sourceTable, sourceKey);
  const previous = await withTenantRls(h.client, a.tenantId, async (tx) => {
    const batch = await tx.legacyImportBatch.create({ data: {
      tenant_id: a.tenantId, source_snapshot: input.sourceSnapshot, state: "done",
      extractor_version: input.extractorVersion, transformer_version: input.transformerVersion,
      dictionary_version: input.dictionaryVersion, scope: input.scope, operator_id: actor.userId,
    } });
    await tx.historicalRecord.create({ data: {
      tenant_id: a.tenantId, source_system: sourceSystem, source_table: sourceTable, source_key: sourceKey,
      import_batch_id: batch.id, record_class: "historical", period_state: "open",
      payload_schema_version: "veiculos_adicional@1",
      payload: { vea_id: sourceKey, vea_id_veic: "", vea_empresa: "E1" },
    } });
    return batch;
  });

  const reads = () => withTenantRls(h.client, a.tenantId, async (tx) => ({
    fiche: await tx.historicalRecord.findFirstOrThrow({ where: {
      tenant_id: a.tenantId, source_system: sourceSystem, source_table: sourceTable, source_key: sourceKey,
    } }),
    issues: await tx.legacyImportIssue.findMany({ where: {
      tenant_id: a.tenantId, source_table: sourceTable, source_key_ref: sourceKeyRef,
    } }),
  }));
  assert.deepEqual((await reads()).issues, []);

  const service = new LegacyImportService(new LegacyImportBatchRunner(new PrismaLegacyImportRepository(h.client), () => cutover));
  const batch = await service.run(actor, input);
  assert.equal(batch.state, "done");
  const closed = await reads();
  assert.equal(closed.fiche.import_batch_id, previous.id);
  assert.deepEqual(closed.issues.map(({ import_batch_id, source_key_ref, issue_code, severity, state, reason }) => ({
    import_batch_id, source_key_ref, issue_code, severity, state, reason,
  })), [{
    import_batch_id: batch.id, source_key_ref: sourceKeyRef, issue_code: "ORPHAN_PARENT",
    severity: "review", state: "open", reason: "ficha_adicional_sem_veiculo_no_legado (vea_id_veic)",
  }]);

  const replay = await service.run(actor, { ...input, m08People: m08Input() });
  assert.equal(replay.state, "done");
  assert.notEqual(replay.id, batch.id);
  assert.deepEqual(await reads(), closed);
});

test("ordem: toda pessoa de aberto e ligada ou contada", async (t) => {
  const world = await createWorld(t);
  const { h, a } = world;
  const fixture = await prepareOrderFixture(world);
  const { vehicle, input } = fixture;
  const yardWithoutProfile = [...a.yards.keys()].find((key) => key !== vehicle.ve_patio)!;
  const profileByYardMap = new Map(input.m01Projection.profileByYardMap);
  profileByYardMap.delete(yardWithoutProfile);
  // O plano conhece o de-para, mas o perfil indicado não existe. A segunda passada só
  // pode contar esta ficha com a pendência aberta produzida pelo M01.
  profileByYardMap.set("PERFIL-AUSENTE", randomUUID());
  const yardMap = new Map(input.m01Projection.yardMap).set("PERFIL-AUSENTE", a.yards.get(vehicle.ve_patio!)!);
  let result: Awaited<ReturnType<PrismaLegacyImportRepository["linkM08ProcessRoles"]>> | undefined;
  class CountingRepository extends PrismaLegacyImportRepository {
    override async linkM08ProcessRoles(
      tenantId: string, linkInput: ProjectLegacyM08PeopleInput & { plan: LegacyM01LinkPlan }, lease: LegacyImportLeaseIdentity,
    ) {
      result = await super.linkM08ProcessRoles(tenantId, linkInput, lease);
      return result;
    }
  }
  const service = new LegacyImportService(new LegacyImportBatchRunner(new CountingRepository(h.client), () => fixture.cutover));
  const batch = await service.run(fixture.actor, {
    ...input,
    m01Projection: { ...input.m01Projection, yardMap, profileByYardMap },
    m08People: m08Input({
      ...input.m08People.rows,
      veiculos: [
        vehicle,
        { ...vehicle, ve_id: "51", ve_patio: yardWithoutProfile },
        { ...vehicle, ve_id: "52", ve_origem: "SEM-PAR" },
        { ...vehicle, ve_id: "53", ve_patio: "PERFIL-AUSENTE" },
      ],
    }),
  });
  assert.equal(batch.state, "done");
  assert.deepEqual(result, { linked: 1, countedByReason: { perfil_nao_mapeado: 2, origem_nao_mapeada: 1 } });
  const state = await readLoad(h, a);
  assert.equal(state.processes.length, 1);
  assert.equal((await readOrderState(h, a)).roles.length, 1);
  for (const [key, reason] of [["51", "perfil_nao_mapeado"], ["52", "origem_nao_mapeada"], ["53", "perfil_nao_mapeado"]] as const) {
    assert.ok(state.issues.some((issue) =>
      issue.import_batch_id === batch.id && issue.state === "open" &&
      issue.source_key_ref === legacyIssueKeyRef(sourceSystem, "veiculos", key) &&
      issue.reason.split(";").includes(reason)));
  }

  const second = await prepareOrderFixture({ ...world, a: world.c });
  class RemovedProcessRepository extends PrismaLegacyImportRepository {
    override async projectM01Processes(
      tenantId: string, projectionInput: ProjectLegacyM01ProcessesInput, lease: LegacyImportLeaseIdentity,
      onLinkPlan?: (plan: LegacyM01LinkPlan) => void,
    ) {
      const counters = await super.projectM01Processes(tenantId, projectionInput, lease, onLinkPlan);
      await withTenantRls(h.client, tenantId, async (tx) => {
        const map = await tx.legacyRecordMap.findFirstOrThrow({ where: {
          tenant_id: tenantId, import_batch_id: lease.batchId, source_table: "veiculos", target_model: "ImpoundProcess",
        } });
        const removed = await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId, id: map.target_id } });
        assert.equal(removed.count, 1);
      });
      return counters;
    }
  }
  const removed = new LegacyImportService(new LegacyImportBatchRunner(new RemovedProcessRepository(h.client), () => second.cutover));
  await assert.rejects(() => removed.run(second.actor, second.input), /legacy_m08_process_missing/);
  const after = await readOrderState(h, world.c);
  assert.equal(after.roles.length, 0);
  assert.equal(after.batches.find((entry) => entry.source_snapshot === second.input.sourceSnapshot)?.state, "failed");
});

test("ordem: fatias e retomada dao o mesmo resultado", async (t) => {
  const { h, a, b } = await createWorld(t);
  const { admin } = h;
  const documents = Array.from({ length: 100 }, cpfDeTeste);
  async function runLoad(org: Organization, other: Organization, resume: boolean) {
    const { tenantId, userId, batchId } = org;
    const where = { tenant_id: tenantId };
    const fixture = await prepareLoad(h, org, other);
    const yardKey = [...org.yards.keys()][0]!;
    const vehicle = { ...fixture.rows[0]!, ve_patio: "P1" };
    const rows = Array.from({ length: 5_000 }, (_, index) => ({
      ...vehicle, ve_id: String(index + 1), ve_prop_nome: `Titular sintético ${index % documents.length}`,
      ve_prop_cpfcnpj: documents[index % documents.length]!,
    }));
    const m08People = m08Input({ veiculos: rows });
    const initialCheckpoint = { nextTableIndex: fixture.input.tables.length, m02: { total: 0, projected: 0, held: 0 } };
    await admin.legacyImportBatch.update({ where: { id: batchId }, data: { checkpoint: initialCheckpoint } });
    // A projeção M01 tem ensaio próprio. Semeie seu resultado para medir as duas passadas M08 de verdade.
    const processKeys = new Map<string, string>(rows.map(({ ve_id }) => [randomUUID(), ve_id]));
    await admin.impoundProcess.createMany({ data: [...processKeys.keys()].map((id) => ({
      ...where, id, profile_id: org.profiles.get(yardKey)!, vehicle_unidentified: true, unidentified_reason: "fixture",
      status: "ACTIVE_CUSTODY", entered_at: new Date("2024-03-10T17:30:00Z"), origin_authority: "fixture",
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    })) });
    await admin.legacyRecordMap.createMany({ data: [...processKeys].map(([id, key]) => ({
      ...where, import_batch_id: batchId, source_system: sourceSystem, source_table: "veiculos",
      source_key: key, source_key_normalized: key, target_model: "ImpoundProcess", target_id: id,
      relation_type: "1:1", created_by: userId, updated_by: userId,
    })) });

    type Phase = "archive" | "people" | "links";
    const interruption = new Error("interrupção dentro da fatia M08");
    let stopIn: Phase | undefined;
    let writes = 0;
    function interrupt(phase: Phase) {
      if (phase === stopIn && ++writes === 76) throw interruption;
    }
    const observed = h.client.$extends({ query: {
      historicalRecord: { async create({ args, query }) { const row = await query(args); interrupt("archive"); return row; } },
      party: { async create({ args, query }) { const row = await query(args); interrupt("people"); return row; } },
      processPartyRole: { async create({ args, query }) { const row = await query(args); interrupt("links"); return row; } },
    } });
    const repository = new PrismaLegacyImportRepository(observed as unknown as PrismaClient);
    const m01Projection = { ...fixture.input.m01Projection!, excludedSignals: new Map(),
      yardMap: new Map([["P1", org.yards.get(yardKey)!]]), profileByYardMap: new Map([["P1", org.profiles.get(yardKey)!]]) };
    const steps = planM01Projection(rows.map((row) => ({ ...row, sourceKey: row.ve_id })), {
      ...m01Projection, actorTenantId: tenantId, cutoverDate: fixture.cutover,
    });
    assert.equal(steps.filter((step) => step.kind === "process").length, rows.length);
    repository.projectM01Processes = async (_tenant, _input, _lease, onPlan) => {
      onPlan?.({ steps, holds: new Map() });
      return { total: rows.length, projected: rows.length, held: 0, alreadyLoaded: 0, excluded: 0,
        pendingByReason: {}, excludedByReason: {}, noticesByReason: {} };
    };
    const runner = new LegacyImportBatchRunner(repository, () => fixture.cutover);
    const run = (phase?: Phase) => {
      stopIn = phase;
      writes = 0;
      return runner.run({ ...fixture.input, m02Projection: undefined, m08People, m01Projection }, fixture.actor);
    };
    const checkpoint = async () => (await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: batchId } })).checkpoint;
    if (resume) {
      await assert.rejects(run("archive"), interruption);
      assert.equal(await admin.historicalRecord.count({ where }), 50);
      assert.equal(await admin.party.count({ where }), 0);
      assert.deepEqual(await checkpoint(), initialCheckpoint);

      await assert.rejects(run("people"), interruption);
      assert.equal(await admin.historicalRecord.count({ where }), rows.length);
      assert.equal(await admin.party.count({ where }), 50);
      assert.deepEqual(await checkpoint(), initialCheckpoint);

      await assert.rejects(run("links"), interruption);
      assert.equal(await admin.party.count({ where }), documents.length);
      assert.equal(await admin.processPartyRole.count({ where }), 50);
      const confirmed = await checkpoint();
      assert.ok(confirmed && typeof confirmed === "object" && "m08" in confirmed);
      assert.deepEqual(confirmed.m08, { total: rows.length, written: rows.length, held: 0, skipped: 0, links: 0 });
    }
    const started = performance.now();
    const result = await run();
    t.diagnostic(`${resume ? "Retomada final" : "Execução limpa"}: ${Math.round(performance.now() - started)} ms para ${rows.length} linhas`);
    const parties = await admin.party.findMany({ where, select: { id: true, display_name: true, document_key: true }, orderBy: { document_key: "asc" } });
    const partyKeys = new Map(parties.map(({ id, document_key }) => [id, document_key]));
    const historical = await admin.historicalRecord.findMany({ where, orderBy: { source_key: "asc" },
      select: { id: true, source_key: true, payload: true, integrity_sha256: true, payload_schema_version: true } });
    const archiveKeys = new Map(historical.map(({ id, source_key }) => [id, source_key]));
    const resolveTarget = { Party: partyKeys, ImpoundProcess: processKeys, HistoricalRecord: archiveKeys };
    const maps = await admin.legacyRecordMap.findMany({ where: { ...where, target_model: { not: "Yard" } },
      orderBy: [{ source_table: "asc" }, { source_key: "asc" }, { target_model: "asc" }] });
    const fiches = await admin.processPartyRole.findMany({ where });
    assert.equal(fiches.length, rows.length);
    assert.equal(historical.length, rows.length);
    assert.equal(parties.length, documents.length);
    assert.equal(result.rows_read, BigInt(rows.length * 2));
    assert.deepEqual(result.checkpoint && (result.checkpoint as { m08?: unknown }).m08,
      { total: rows.length, written: rows.length, held: 0, skipped: 0, links: rows.length });
    return {
      checkpoint: result.checkpoint, counters: [result.rows_read, result.rows_written, result.rows_held, result.rows_skipped_structure_only],
      parties: parties.map(({ document_key, display_name }) => [document_key, display_name]),
      historical: historical.map(({ id: _id, ...record }) => record),
      maps: maps.map((map) => {
        const key = resolveTarget[map.target_model as keyof typeof resolveTarget]?.get(map.target_id);
        assert.ok(key, `mapa ${map.target_model} sem destino`);
        return [map.source_table, map.source_key, map.target_model, key, map.relation_type];
      }),
      fiches: fiches.map((row) => ({ vehicle: processKeys.get(row.process_id), party: partyKeys.get(row.party_id),
        role: row.role, snapshot: row.snapshot })).sort((a, b) => a.vehicle!.localeCompare(b.vehicle!)),
    };
  }

  const clean = await runLoad(a, b, false);
  const resumed = await runLoad(b, a, true);
  assert.deepEqual(resumed, clean);
});

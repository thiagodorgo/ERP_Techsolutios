import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_M08_KEY_COLUMNS, type LegacyM08Table } from "../src/modules/legacy-import/importers/m08.js";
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
      veiculos_documentos: [syntheticRow("veiculos_documentos", { vd_id: "10", vd_id_veiculo: "20", vd_data: "2024-03-10", vd_tipo_documento: "Liberacao", vd_lib_nome: "Recebedor", vd_lib_cpfcnpj: "52998224725" })],
      veiculos_apresentar: [syntheticRow("veiculos_apresentar", { ve_id: "10", ve_data_apresentacao: "2024-03-10", ve_prop_nome: "Apresentacao", ve_prop_cpfcnpj: "52998224725" })],
      veiculos_autorizados: [syntheticRow("veiculos_autorizados", { va_id: "10", va_data: "2024-03-10", va_prop_nome: "Autorizado", va_prop_cpfcnpj: "52998224725" })],
      veiculos_adicional: [
        syntheticRow("veiculos_adicional", { vea_id: "10", vea_id_veic: "20", vea_comprador_nome: "Pessoa Um", vea_comprador_cpfcnpj: "52998224725" }),
        syntheticRow("veiculos_adicional", { vea_id: "20", vea_id_veic: "30", vea_comprador_nome: "Pessoa Dois", vea_comprador_cpfcnpj: "52998224725" }),
      ],
    };
    for (let replay = 0; replay < 2; replay++) await applyLegacyM08People({ sourceSystem: "patio_legacy", importBatchId: batch.id, inventory, rows, target });
    const roles = await admin.processPartyRole.findMany({ where, orderBy: { process_id: "asc" } });
    assert.equal(roles.length, 6);
    assert.equal(new Set(roles.map((role) => role.party_id)).size, 1);
    assert.deepEqual(roles.map((role) => [role.process_id, role.role, (role.snapshot as { displayName: string }).displayName]).sort(), [
      [processes[0]!.id, "OWNER", "Proprietario Um"],
      [processes[1]!.id, "OWNER", "Proprietario Dois"],
      [processes[2]!.id, "DRIVER", "Condutor Tres"],
      [processes[1]!.id, "BUYER", "Pessoa Um"],
      [processes[2]!.id, "BUYER", "Pessoa Dois"],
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

import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/auth/types/auth.types.js";
import { applyLegacyM08People } from "../src/modules/legacy-import/importers/m08.import.js";
import { createPrismaM08PeopleTarget, createPrismaM08ProjectionTarget } from "../src/modules/legacy-import/importers/m08-prisma.target.js";
import { compileLegacyM08ArchivePlan, LEGACY_M08_ARCHIVED_TABLES, LEGACY_M08_KEY_COLUMNS, type LegacyM08Table } from "../src/modules/legacy-import/importers/m08.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M08-08 F2 exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  test("T-G1 alvo Prisma nao funde homonimos sem documento", async () => {
    const world = await createWorld("g1");
    try {
      const target = await world.target();
      const ids = await target.runTable({}, async (writer) => {
        const first = await writer.ensureParty(provisional("Mesmo Nome"));
        const second = await writer.ensureParty(provisional("Mesmo Nome"));
        return [first.id, second.id];
      });
      assert.notEqual(ids[0], ids[1]);
      const rows = await world.admin.party.findMany({
        where: { tenant_id: world.tenantId, display_name: "Mesmo Nome", document_key: null },
        select: { id: true },
      });
      assert.equal(rows.length, 2);
    } finally {
      await world.close();
    }
  });

  test("T-D2 contato preserva vigencia da entrada", async () => {
    const world = await createWorld("d2");
    try {
      const target = await world.peopleTarget();
      const validFrom = new Date("2024-03-10T12:00:00.000Z");
      const party = await world.admin.party.create({ data: {
        tenant_id: world.tenantId,
        kind: "PERSON",
        display_name: "Pessoa Vigencia",
        document_type: "NONE",
        identity_confidence: "PROVISIONAL",
        created_by: world.userId,
        updated_by: world.userId,
      } });
      const contactId = await target.runTable("motoristas", { branchId: null }, async (writer) => {
        const contact = await writer.ensurePartyContact({
          partyId: party.id,
          kind: "PHONE",
          source: "legacy_import",
          phone: "1133334444",
          validFrom,
          normalizedKey: "1133334444",
        });
        return contact.id;
      });
      const stored = await world.admin.partyContact.findUniqueOrThrow({ where: { id: contactId } });
      assert.equal(stored.valid_from.toISOString(), validFrom.toISOString());
    } finally {
      await world.close();
    }
  });

  test("T-D9 erro apos cada destino reverte oito tabelas checkpoint e contadores", async () => {
    for (let failAfter = 1; failAfter <= 9; failAfter += 1) {
      const world = await createWorld(`d9-${failAfter}`);
      try {
        const existing = await world.admin.party.create({
          data: {
            tenant_id: world.tenantId,
            kind: "PERSON",
            display_name: "Nome anterior",
            document_type: "CPF",
            document_key: "12345678909",
            identity_confidence: "CONFIRMED",
            created_by: world.userId,
            updated_by: world.userId,
          },
        });
        const oldContact = await world.admin.partyContact.create({
          data: {
            tenant_id: world.tenantId,
            party_id: existing.id,
            kind: "EMAIL",
            source: "legacy_import",
            email: "old@example.invalid",
            valid_from: new Date("2020-01-01T00:00:00Z"),
            is_current: true,
            created_by: world.userId,
          },
        });
        const before = await snapshot(world);
        const target = await world.target();
        const source = `d9-${failAfter}-${randomUUID()}`;
        await assert.rejects(
          target.runTable({}, async (writer) => {
            let step = 0;
            const fail = () => {
              step += 1;
              if (step === failAfter) throw new Error(`injected-after-${failAfter}`);
            };
            const refreshed = await writer.ensureParty({
              ...provisional("Nome alterado"),
              documentType: "CPF",
              documentKey: existing.document_key,
              identityConfidence: "CONFIRMED",
            });
            const party = await writer.ensureParty({
              ...provisional(source),
              documentType: "FOREIGN",
              documentKey: source,
              identityConfidence: "CONFIRMED",
            });
            fail();
            await writer.createContact({
              tenant_id: world.tenantId,
              party_id: refreshed.id,
              kind: "EMAIL",
              source: "legacy_import",
              email: `${source}@example.invalid`,
              valid_from: new Date("2021-01-01T00:00:00Z"),
              is_current: true,
              created_by: world.userId,
            });
            fail();
            await writer.createDocument({ tenant_id: world.tenantId, party_id: party.id, type: "FOREIGN", value: source, source: "legacy_import", created_by: world.userId });
            fail();
            await writer.createKind({ tenant_id: world.tenantId, party_id: party.id, kind: "PERSON", since: new Date("2020-01-01T00:00:00Z"), created_by: world.userId });
            fail();
            await writer.createRole({ tenant_id: world.tenantId, process_id: world.processId, party_id: party.id, role: "OWNER", snapshot: { displayName: source }, source: "legacy_import", effective_at: new Date("2020-01-01T00:00:00Z"), created_by: world.userId });
            fail();
            const historicalId = await writer.createHistoricalRecord({ tenant_id: world.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: source, record_class: "historical", period_state: "open", payload: { source }, payload_schema_version: "veiculos@2", import_batch_id: world.batchId, created_by: world.userId, updated_by: world.userId });
            fail();
            await writer.createRecordMap({ tenant_id: world.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: source, source_key_normalized: source, target_model: "HistoricalRecord", target_id: historicalId, relation_type: "1:1", import_batch_id: world.batchId, created_by: world.userId, updated_by: world.userId });
            fail();
            await writer.createIssue({ tenant_id: world.tenantId, import_batch_id: world.batchId, source_table: "veiculos", source_key_ref: source, issue_code: "ORPHAN_PARENT", severity: "blocking", reason: "orphan_parent", created_by: world.userId, updated_by: world.userId });
            fail();
            await writer.commitBatch({ checkpoint: { source }, rows_read: { increment: 1 }, rows_written: { increment: 1 } });
            fail();
          }),
          new RegExp(`injected-after-${failAfter}`),
        );
        assert.deepEqual(await snapshot(world), before, `destino ${failAfter} vazou estado`);
        const afterParty = await world.admin.party.findUniqueOrThrow({ where: { id: existing.id } });
        const afterContact = await world.admin.partyContact.findUniqueOrThrow({ where: { id: oldContact.id } });
        assert.equal(afterParty.display_name, "Nome anterior");
        assert.equal(afterContact.is_current, true);
      } finally {
        await world.close();
      }
    }
  });

  test("T-F2-ANEXO treze valores originais ficam persistidos no acervo", async () => {
    const world = await createWorld("f2-anexo");
    try {
      const row = syntheticArchiveRow("veiculos");
      await applyLegacyM08People({ sourceSystem: "patio_legacy", importBatchId: world.batchId, inventory: inventoryRows(), rows: { veiculos: [row] }, target: await world.peopleTarget() });
      const stored = await world.admin.historicalRecord.findFirstOrThrow({ where: { tenant_id: world.tenantId, source_table: "veiculos", source_key: "1" } });
      const payload = stored.payload as Record<string, unknown>;
      for (let index = 1; index <= 11; index += 1) assert.equal(payload[`ve_nome_foto_adicional${index}`], "");
      assert.equal(payload.ve_qnt_foto_reparo, 7);
      assert.equal(payload.ve_qnt_foto_docto, 3);
      assert.equal(stored.payload_schema_version, "veiculos@2");
    } finally { await world.close(); }
  });

  test("T-F2-ARQ-COMPLETO persiste as dez tabelas e censita quatro estruturais", async () => {
    const world = await createWorld("f2-arq");
    try {
      const target = await world.peopleTarget();
      for (const table of LEGACY_M08_ARCHIVED_TABLES) {
        const columns = compileLegacyM08ArchivePlan(table);
        const structureOnly = columns.every((column) => column.destination === "structure_only");
        await target.runTable(table, {}, async (writer) => {
          if (!structureOnly) {
            const { record } = transformLegacyRow({ sourceSystem: "patio_legacy", table, keyColumns: [LEGACY_M08_KEY_COLUMNS[table]], columns }, syntheticArchiveRow(table));
            await writer.archive(record);
          }
          await writer.checkpoint({ table, rowsRead: 1, rowsWritten: structureOnly ? 0 : 1, rowsHeld: 0, rowsSkippedStructureOnly: structureOnly ? 1 : 0 });
        });
      }
      assert.equal(await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId } }), 10);
      const batch = await world.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: world.batchId } });
      assert.equal(batch.rows_skipped_structure_only, 4n);
    } finally { await world.close(); }
  });

  test("T-F2-CONTADOR-SUJO reverte tabela e checkpoint sem explicacao", async () => {
    const world = await createWorld("f2-dirty");
    try {
      const rows = ["1", "2", "3"].map((id) => ({ ...syntheticArchiveRow("veiculos"), ve_id: id }));
      rows[1]!.ve_qnt_foto_reparo = "7,5";
      await assert.rejects(
        applyLegacyM08People({ sourceSystem: "patio_legacy", importBatchId: world.batchId, inventory: inventoryRows(), rows: { veiculos: rows }, target: await world.peopleTarget() }),
        /legacy_counter_dirty_unexplained/,
      );
      assert.equal(await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId } }), 0);
      const batch = await world.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: world.batchId } });
      assert.equal(batch.checkpoint, null);
      assert.equal(batch.rows_read, 0n);
    } finally { await world.close(); }
  });
}

function csvColumns(table: string): string[] {
  return readFileSync(new URL("../docs/migracao-legado/esquema-esperado.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => line.split(";")).filter(([name]) => name === table).map(([, column]) => column!);
}

function inventoryRows() {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => { const fields = line.split(";"); return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! }; });
}

function syntheticArchiveRow(table: LegacyM08Table): Record<string, unknown> {
  const key = LEGACY_M08_KEY_COLUMNS[table];
  const structureOnly = new Set(["veiculos_emails", "veiculos_enderecos", "veiculos_fones", "veiculos_pessoas"]).has(table);
  return Object.fromEntries(csvColumns(table).map((column) => {
    if (structureOnly) return [column, ""];
    if (column === key) return [column, "1"];
    if (/^(?:at|au|mt|pa|pe|ve|vea|va|vd)_empresa$/.test(column)) return [column, ""];
    if (/^ve_nome_foto_adicional\d+$/.test(column)) return [column, ""];
    if (column === "ve_qnt_foto_reparo") return [column, "7"];
    if (column === "ve_qnt_foto_docto") return [column, "3"];
    return [column, `sintetico-${column}`];
  }));
}

function provisional(displayName: string) {
  return { kind: "PERSON", displayName, documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" } as const;
}

async function createWorld(label: string) {
  const admin = createPrismaClient(connectionString!);
  const suffix = `${label}-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const org = await createOrgWithUser(admin, { name: suffix, slug: suffix, email: `${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
  await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId } });
  const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: org.tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" } });
  const process = await admin.impoundProcess.create({ data: {
    tenant_id: org.tenantId, profile_id: profile.id, vehicle_unidentified: true,
    unidentified_reason: "fixture", status: "ACTIVE_CUSTODY", entered_at: new Date(), origin_authority: "fixture",
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
    regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
    regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
  } });
  const batch = await admin.legacyImportBatch.create({ data: { tenant_id: org.tenantId, source_snapshot: suffix, extractor_version: "test", transformer_version: "test", dictionary_version: "test", scope: "people", operator_id: org.userId, created_by: org.userId, updated_by: org.userId } });
  const role = await createEphemeralRole(admin, connectionString!);
  const actor: AuthenticatedActor = { tenantId: org.tenantId, userId: org.userId, email: `${suffix}@example.invalid`, roles: ["tenant_admin"], authType: "jwt" };
  const reader = {
    async listByUserForTenant(userId: string, tenantId: string) {
      return admin.userAccessScope.findMany({ where: { user_id: userId, tenant_id: tenantId } });
    },
  };
  return {
    admin,
    tenantId: org.tenantId,
    userId: org.userId,
    processId: process.id,
    batchId: batch.id,
    target: () => createPrismaM08ProjectionTarget(role.client, { actor, importBatchId: batch.id, accessScopeReader: reader }),
    peopleTarget: () => createPrismaM08PeopleTarget(role.client, { actor, importBatchId: batch.id, accessScopeReader: reader }),
    async close() {
      await role.drop();
      const where = { tenant_id: org.tenantId };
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
    },
  };
}

async function snapshot(world: Awaited<ReturnType<typeof createWorld>>) {
  const where = { tenant_id: world.tenantId };
  const [party, contact, document, kind, role, historical, map, issue, batch] = await Promise.all([
    world.admin.party.count({ where }), world.admin.partyContact.count({ where }), world.admin.partyDocument.count({ where }),
    world.admin.partyKind.count({ where }), world.admin.processPartyRole.count({ where }), world.admin.historicalRecord.count({ where }),
    world.admin.legacyRecordMap.count({ where }), world.admin.legacyImportIssue.count({ where }),
    world.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: world.batchId }, select: { checkpoint: true, rows_read: true, rows_written: true, rows_held: true, rows_skipped_structure_only: true } }),
  ]);
  return { party, contact, document, kind, role, historical, map, issue, batch };
}

import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import type { AuthenticatedActor } from "../src/modules/auth/types/auth.types.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { legacyIssueKeyRef, LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { applyLegacyM08People } from "../src/modules/legacy-import/importers/m08.import.js";
import { LEGACY_M08_KEY_COLUMNS, type LegacyM08Row, type LegacyM08Table } from "../src/modules/legacy-import/importers/m08.js";
import { createPrismaM08PeopleTarget } from "../src/modules/legacy-import/importers/m08-prisma.target.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser } from "./helpers/auth-identity-fixture.js";
import { buildLegM0808Fixture } from "./helpers/leg-m08-08-fixture.js";

const connectionString = process.env.DATABASE_URL;

function inventoryRows() {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

if (!connectionString) {
  test("B-LEG-M08-08 F3 exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  test("T-48 preserva motivos do proprietario e condutor e replay da ficha", async () => {
    const world = await createWorld("t48");
    try {
      const branch = await world.createBranch("EMP1");
      const fixture = buildLegM0808Fixture({ organizations: ["EMP1"] });
      const row = { ...fixture.rows.veiculos![0]!, ve_prop_nome: "PROPRIETARIO SINTETICO",
        ve_prop_cpfcnpj: "", ve_condutor_nome: "CONDUTOR SINTETICO", ve_condutor_cpf: "" };
      const input = { sourceSystem: "patio_legacy", importBatchId: world.batchId, inventory: inventoryRows(),
        sourceOrganizationMap: { EMP1: branch }, rows: { veiculos: [row] }, target: await world.peopleTarget() };
      const read = () => world.admin.legacyImportIssue.findMany({ where: {
        tenant_id: world.tenantId, import_batch_id: world.batchId, source_table: "veiculos",
        source_key_ref: legacyIssueKeyRef("patio_legacy", "veiculos", String(row.ve_id)), issue_code: "DOCUMENTO_INVALIDO",
      } });
      await applyLegacyM08People(input);
      const first = await read();
      assert.equal(first.length, 1);
      assert.match(first[0]!.reason, /ve_prop_cpfcnpj/);
      assert.match(first[0]!.reason, /ve_condutor_cpf/);
      assert.equal(first[0]!.reason.split(";").length, 2);
      await applyLegacyM08People(input);
      const replay = await read();
      assert.equal(replay.length, 1);
      assert.equal(replay[0]!.reason, first[0]!.reason);
      assert.equal(replay[0]!.id, first[0]!.id);
    } finally {
      await world.close();
    }
  });

  test("T-C1 soma fecha no Postgres com recontagem independente", async () => {
    const world = await createWorld("c1");
    try {
      const branch1 = await world.createBranch("EMP1");
      const branch2 = await world.createBranch("EMP2");
      const fixture = buildLegM0808Fixture({ organizations: ["EMP1", "EMP2"] });
      const result = await applyLegacyM08People({
        sourceSystem: "patio_legacy",
        importBatchId: world.batchId,
        inventory: inventoryRows(),
        sourceOrganizationMap: { EMP1: branch1, EMP2: branch2 },
        rows: fixture.rows,
        target: await world.peopleTarget(),
      });
      const batch = await world.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: world.batchId } });
      assert.equal(batch.rows_read, BigInt(fixture.expected.totalRows));
      assert.equal(batch.rows_written, 30n);
      assert.equal(batch.rows_held, 4n);
      assert.equal(batch.rows_skipped_structure_only, 4n);
      assert.equal(batch.rows_read, batch.rows_written + batch.rows_held + batch.rows_skipped_structure_only);
      assert.deepEqual(result.reconciliation, { rowsRead: fixture.expected.totalRows, accounted: fixture.expected.totalRows, closed: true });
      assert.equal(await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId, import_batch_id: world.batchId } }), 24);
      assert.equal(await world.admin.party.count({ where: { tenant_id: world.tenantId } }), 12);
      assert.equal(await world.admin.partyMergeEvent.count({ where: { tenant_id: world.tenantId } }), 0);

      // Emenda B-GRV-TESTES-1034 (A2) — recontagem independente por SQL: acervo e pessoas pelos mapas, esperas pelo source_key_ref.
      const [mapRecount] = await world.admin.$queryRaw<Array<{ acervo: bigint; pessoas: bigint; acervo_orfao: bigint; pessoas_orfao: bigint }>>`
        SELECT
          (SELECT COUNT(DISTINCT m.target_id) FROM legacy_record_maps m WHERE m.tenant_id = ${world.tenantId} AND m.import_batch_id = ${world.batchId} AND m.target_model = 'HistoricalRecord')::bigint AS acervo,
          (SELECT COUNT(DISTINCT m.target_id) FROM legacy_record_maps m WHERE m.tenant_id = ${world.tenantId} AND m.import_batch_id = ${world.batchId} AND m.target_model = 'Party')::bigint AS pessoas,
          (SELECT COUNT(*) FROM legacy_record_maps m WHERE m.tenant_id = ${world.tenantId} AND m.import_batch_id = ${world.batchId} AND m.target_model = 'HistoricalRecord' AND NOT EXISTS (SELECT 1 FROM historical_records h WHERE h.id::text = m.target_id::text))::bigint AS acervo_orfao,
          (SELECT COUNT(*) FROM legacy_record_maps m WHERE m.tenant_id = ${world.tenantId} AND m.import_batch_id = ${world.batchId} AND m.target_model = 'Party' AND NOT EXISTS (SELECT 1 FROM parties p WHERE p.id::text = m.target_id::text))::bigint AS pessoas_orfao`;
      assert.equal(Number(mapRecount!.acervo), 24, "acervo pelo mapa = historicalRecord.count");
      assert.equal(Number(mapRecount!.pessoas), 12, "pessoas pelo mapa (DISTINCT target_id) = party.count");
      assert.equal(Number(mapRecount!.acervo_orfao), 0, "todo mapa de acervo aponta para historical_records existente");
      assert.equal(Number(mapRecount!.pessoas_orfao), 0, "todo mapa de pessoa aponta para parties existente");

      const refsByTable = new Map<string, Set<string>>();
      for (const [table, tableRows] of Object.entries(fixture.rows) as Array<[LegacyM08Table, readonly LegacyM08Row[] | undefined]>) {
        for (const row of tableRows ?? []) {
          const key = String(row[LEGACY_M08_KEY_COLUMNS[table]] ?? "");
          const refs = refsByTable.get(table) ?? new Set<string>();
          refs.add(legacyIssueKeyRef("patio_legacy", table, key));
          refsByTable.set(table, refs);
        }
      }
      const expectedIssuesByCode = new Map<string, number>();
      for (const entry of Object.values(fixture.expected.byOrganization)) {
        for (const [code, count] of Object.entries(entry.byReason)) {
          expectedIssuesByCode.set(code, (expectedIssuesByCode.get(code) ?? 0) + count);
        }
      }
      const expectedIssueTotal = [...expectedIssuesByCode.values()].reduce((sum, count) => sum + count, 0);
      const issueRows = await world.admin.$queryRaw<Array<{ source_table: string; source_key_ref: string; issue_code: string }>>`
        SELECT source_table, source_key_ref, issue_code FROM legacy_import_issues
        WHERE tenant_id = ${world.tenantId} AND import_batch_id = ${world.batchId}
        ORDER BY source_table, issue_code, source_key_ref`;
      assert.equal(issueRows.length, expectedIssueTotal, "total de esperas gravadas = soma do byReason da fixture");
      const issuesByCode = new Map<string, number>();
      for (const row of issueRows) {
        assert.ok(
          refsByTable.get(row.source_table)?.has(row.source_key_ref),
          `espera com source_key_ref fora do conjunto derivado da tabela ${row.source_table}: ${row.issue_code} ${row.source_key_ref}`,
        );
        issuesByCode.set(row.issue_code, (issuesByCode.get(row.issue_code) ?? 0) + 1);
      }
      assert.deepEqual(
        Object.fromEntries([...issuesByCode].sort(([a], [b]) => a.localeCompare(b))),
        Object.fromEntries([...expectedIssuesByCode].sort(([a], [b]) => a.localeCompare(b))),
        "esperas por codigo = byReason da fixture",
      );
      assert.equal(result.awaitingOwnerDecision, fixture.expected.awaitingOwnerDecision);
      assert.equal(
        Number(batch.rows_held),
        (issuesByCode.get("TABELA_SEM_USO_NO_CODIGO") ?? 0) + result.awaitingOwnerDecision,
        "rows_held = esperas TABELA_SEM_USO_NO_CODIGO (atendimento_seguradora) + aguardando decisao do dono (conta_corrente)",
      );

      // Controle negativo da reconciliacao (mata M41/M42): chave duplicada NAO fecha e NAO deixa contador sujo.
      const dupBatchId = await world.createBatch("c1-duplicate");
      const duplicatedPeople = fixture.rows.pessoas![0]!;
      await assert.rejects(
        applyLegacyM08People({
          sourceSystem: "patio_legacy", importBatchId: dupBatchId, inventory: inventoryRows(),
          sourceOrganizationMap: { EMP1: branch1, EMP2: branch2 }, rows: { pessoas: [duplicatedPeople, { ...duplicatedPeople }] },
          target: await world.peopleTarget(dupBatchId),
        }),
        (error: unknown) => typeof error === "object" && error !== null && "reason" in error && error.reason === "legacy_import_rows_not_reconciled",
      );
      const dupBatch = await world.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: dupBatchId } });
      assert.equal(dupBatch.rows_read, 0n, "lote duplicado: rollback nao registra rows_read (M41 deixaria 2n)");
      assert.equal(dupBatch.rows_written, 0n, "lote duplicado: rollback nao registra rows_written");
      assert.equal(await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId, import_batch_id: dupBatchId } }), 0);
      assert.equal(await world.admin.legacyImportIssue.count({ where: { tenant_id: world.tenantId, import_batch_id: dupBatchId } }), 0);
      // O lote duplicado nao contamina o principal: a recontagem da fase 1 permanece igual.
      assert.equal(await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId, import_batch_id: world.batchId } }), 24);
      assert.equal(await world.admin.party.count({ where: { tenant_id: world.tenantId } }), 12);
      const [issueTotalAfterDup] = await world.admin.$queryRaw<Array<{ n: bigint }>>`
        SELECT COUNT(*)::bigint AS n FROM legacy_import_issues WHERE tenant_id = ${world.tenantId}`;
      assert.equal(Number(issueTotalAfterDup!.n), expectedIssueTotal, "esperas do world inalteradas apos o lote duplicado");
    } finally {
      await world.close();
    }
  });

  test("T-C2 lote com espera bloqueante ou linha sem destino nao fecha", async () => {
    const world = await createWorld("c2");
    try {
      const branch = await world.createBranch("EMP1");
      const fixture = buildLegM0808Fixture({ organizations: ["EMP1"] });
      // A política M08 classifica documentos incompletos como revisão. A conta
      // bancária legada ainda exige confirmação antes do encerramento.
      const patios = fixture.rows.patios!.map(row => ({ ...row, pa_conta_num: "1234" }));
      await applyLegacyM08People({
        sourceSystem: "patio_legacy", importBatchId: world.batchId, inventory: inventoryRows(),
        sourceOrganizationMap: { EMP1: branch }, rows: { ...fixture.rows, patios }, target: await world.peopleTarget(),
      });
      assert.equal(await world.admin.legacyImportIssue.count({
        where: { tenant_id: world.tenantId, import_batch_id: world.batchId, issue_code: "CONTA_BANCARIA_A_CONFIRMAR",
          severity: "blocking", state: "open" },
      }), 1);
      const issues = new LegacyImportIssuesService(new PrismaLegacyImportIssueRepository(world.roleClient));
      await assert.rejects(
        issues.assertBatchCanClose(world.tenantId, world.batchId),
        (error: unknown) => typeof error === "object" && error !== null && "reason" in error && error.reason === "legacy_import_blocking_issues_open",
      );

      const secondBatchId = await world.createBatch("c2-duplicate");
      const people = fixture.rows.pessoas![0]!;
      await assert.rejects(
        applyLegacyM08People({
          sourceSystem: "patio_legacy", importBatchId: secondBatchId, inventory: inventoryRows(),
          sourceOrganizationMap: { EMP1: branch }, rows: { pessoas: [people, { ...people }] },
          target: await world.peopleTarget(secondBatchId),
        }),
        (error: unknown) => typeof error === "object" && error !== null && "reason" in error && error.reason === "legacy_import_rows_not_reconciled",
      );
      const secondBatch = await world.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: secondBatchId } });
      assert.equal(secondBatch.rows_read, 0n);
      assert.equal(secondBatch.rows_written, 0n);
      assert.equal(await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId, import_batch_id: secondBatchId } }), 0);
      assert.equal(await world.admin.legacyImportIssue.count({ where: { tenant_id: world.tenantId, import_batch_id: secondBatchId } }), 0);
    } finally {
      await world.close();
    }
  });

  test("T-C3 tres organizacoes tem relatorio e banco proprios", async () => {
    const worlds = await Promise.all([createWorld("c3-a"), createWorld("c3-b"), createWorld("c3-c")]);
    try {
      for (const [index, world] of worlds.entries()) {
        const codes = [`ORG${index + 1}A`, `ORG${index + 1}B`];
        const fixture = buildLegM0808Fixture({ organizations: codes });
        const firstBranch = await world.createBranch(codes[0]!);
        const secondBranch = await world.createBranch(codes[1]!);
        const result = await applyLegacyM08People({
          sourceSystem: "patio_legacy", importBatchId: world.batchId, inventory: inventoryRows(),
          sourceOrganizationMap: { [codes[0]!]: firstBranch, [codes[1]!]: secondBranch },
          rows: { veiculos: fixture.rows.veiculos }, target: await world.peopleTarget(),
        });
        assert.deepEqual(Object.keys(result.byOrganization).sort(), [...codes].sort());
        const own = await withTenantRls(world.roleClient, world.tenantId, async (tx) => ({
          parties: await tx.party.count(),
          maps: await tx.legacyRecordMap.count(),
          issues: await tx.legacyImportIssue.count(),
        }));
        assert.deepEqual(own, { parties: 6, maps: 14, issues: 4 });
      }

      // Emenda B-GRV-TESTES-1034 (A3): "0 da outra, mesmo pelo id" — sob RLS, a linha de outra
      // organização não aparece nem consultada diretamente pelo id (findUnique), e a contagem
      // filtrada pelo tenant_id da outra é 0.
      for (const [i, world] of worlds.entries()) {
        for (const [j, other] of worlds.entries()) {
          if (i === j) continue;
          const otherParty = await other.admin.party.findFirstOrThrow({
            where: { tenant_id: other.tenantId },
            select: { id: true },
          });
          const otherMap = await other.admin.legacyRecordMap.findFirstOrThrow({
            where: { tenant_id: other.tenantId },
            select: { id: true },
          });
          const otherIssue = await other.admin.legacyImportIssue.findFirstOrThrow({
            where: { tenant_id: other.tenantId },
            select: { id: true },
          });
          const probe = await withTenantRls(world.roleClient, world.tenantId, async (tx) => ({
            partyById: await tx.party.findUnique({ where: { id: otherParty.id } }),
            partyCount: await tx.party.count({ where: { tenant_id: other.tenantId } }),
            mapById: await tx.legacyRecordMap.findUnique({ where: { id: otherMap.id } }),
            mapCount: await tx.legacyRecordMap.count({ where: { tenant_id: other.tenantId } }),
            issueById: await tx.legacyImportIssue.findUnique({ where: { id: otherIssue.id } }),
            issueCount: await tx.legacyImportIssue.count({ where: { tenant_id: other.tenantId } }),
          }));
          assert.deepEqual(
            probe,
            {
              partyById: null,
              partyCount: 0,
              mapById: null,
              mapCount: 0,
              issueById: null,
              issueCount: 0,
            },
            `world ${i} enxerga 0 do world ${j}, mesmo pelo id`,
          );
        }
      }
    } finally {
      for (const world of worlds) await world.close();
    }
  });
}

async function createWorld(label: string) {
  const admin = createPrismaClient(connectionString!);
  const suffix = `${label}-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const org = await createOrgWithUser(admin, { name: suffix, slug: suffix, email: `${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
  await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId } });
  const batch = await admin.legacyImportBatch.create({ data: {
    tenant_id: org.tenantId, source_snapshot: suffix, extractor_version: "test", transformer_version: "test",
    dictionary_version: "test", scope: "people", operator_id: org.userId, created_by: org.userId, updated_by: org.userId,
  } });
  const role = await createEphemeralRole(admin, connectionString!);
  const actor: AuthenticatedActor = { tenantId: org.tenantId, userId: org.userId, email: `${suffix}@example.invalid`, roles: ["tenant_admin"], authType: "jwt" };
  const reader = {
    async listByUserForTenant(userId: string, tenantId: string) {
      return admin.userAccessScope.findMany({ where: { user_id: userId, tenant_id: tenantId } });
    },
  };
  const batchIds = [batch.id];
  return {
    admin,
    roleClient: role.client,
    tenantId: org.tenantId,
    userId: org.userId,
    batchId: batch.id,
    async createBranch(code: string) {
      const branch = await admin.branch.create({ data: { tenant_id: org.tenantId, name: `Filial ${code}`, code: `${code}-${suffix}` } });
      return branch.id;
    },
    async createBatch(snapshot: string) {
      const created = await admin.legacyImportBatch.create({ data: {
        tenant_id: org.tenantId, source_snapshot: `${snapshot}-${suffix}`, extractor_version: "test", transformer_version: "test",
        dictionary_version: "test", scope: "people", operator_id: org.userId, created_by: org.userId, updated_by: org.userId,
      } });
      batchIds.push(created.id);
      return created.id;
    },
    peopleTarget(importBatchId = batch.id) {
      return createPrismaM08PeopleTarget(role.client, { actor, importBatchId, accessScopeReader: reader });
    },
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
      await admin.legacyImportBatch.deleteMany({ where: { id: { in: batchIds } } });
      await admin.party.deleteMany({ where });
      await admin.branch.deleteMany({ where });
      await admin.userAccessScope.deleteMany({ where });
      await cleanupIdentityFixture(admin, [org.tenantId]);
      await admin.$disconnect();
    },
  };
}

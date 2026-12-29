// B-LEG-M05-08b — prova em banco da projeção das apresentações antigas (T-BD01 isolamento sob RLS,
// T-BD02 atomicidade real, T-BD03 replay concorrente, T-E15-02 destinos preservados). Sessão NOSUPERUSER
// NOBYPASSRLS (createEphemeralRole); o arquivo M14 (historical_records) é semeado pelo escritor nomeado
// (commitTable do M14) na forma persistida: mesmo tipo de registro, hash e os 29 campos.
// NÃO MEDIDO localmente nesta rodada (sem Postgres próprio no braço); medido pelo backend-postgres do CI.
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL?.trim();

const PAYLOAD_KEYS = [
  "ve_id", "ve_veic_placa", "ve_veic_chassi", "ve_veic_renavan", "ve_veic_marca",
  "ve_veic_modelo", "ve_veic_cor", "ve_prop_nome", "ve_prop_cpfcnpj", "ve_prop_cnh",
  "ve_prop_end", "ve_prop_end_num", "ve_prop_end_compl", "ve_prop_bairro", "ve_prop_cidade",
  "ve_prop_uf", "ve_prop_cep", "ve_prop_fone", "ve_data_saida", "ve_data_apresentacao",
  "ve_empresa", "ve_apagado", "ve_reparo", "ve_confirmado", "ve_status",
  "ve_obs", "ve_data_baixa", "ve_usuario", "ve_notificado",
] as const;

function payload29(overrides: Partial<Record<(typeof PAYLOAD_KEYS)[number], string | null>>): Record<string, string | null> {
  const base: Record<string, string | null> = {};
  for (const key of PAYLOAD_KEYS) base[key] = null;
  return { ...base, ve_empresa: "1", ve_apagado: "N", ve_status: "Aberto", ...overrides };
}

if (!connectionString) {
  test("M05-08b T-BD01/T-BD02/T-BD03: projeção em banco", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("M05-08b T-BD01/T-BD02/T-BD03/T-E15-02: projeção sob RLS, atomicidade e replay", async () => {
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const batchA = randomUUID();
    const batchB = randomUUID();
    const siblingBatch = randomUUID();
    const processA = randomUUID();
    const releaseA = randomUUID();
    const profileA = randomUUID();
    const yardA = randomUUID();
    const processB = randomUUID();
    const releaseB = randomUUID();
    const profileB = randomUUID();
    const yardB = randomUUID();

    const seedBatch = async (tenantId: string, batchId: string) => {
      await admin.$executeRawUnsafe(
        `INSERT INTO legacy_import_batches (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
         VALUES ($1::uuid, $2::uuid, 'synthetic', '1', '1', '1', 'people')`,
        batchId, tenantId,
      );
    };

    const seedOrg = async (tenantId: string, profileId: string, yardId: string, plate: string) => {
      await admin.$executeRawUnsafe(
        "INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $3)",
        tenantId, `Organização ${plate}`, `m0508b-${plate.toLowerCase()}-${tenantId.slice(0, 8)}`,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, $3, 'PUBLIC_AGREEMENT')",
        profileId, tenantId, `Perfil ${plate}`,
      );
      const fixtureBranchId = await insertFilialSql(admin, tenantId);
      await admin.$executeRawUnsafe(
        "INSERT INTO yards (id, tenant_id, name, address, branch_id) VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid)",
        yardId, tenantId, `Pátio ${plate}`, `Endereço ${plate}`, fixtureBranchId,
      );
    };

    const seedRelease = async (tenantId: string, profileId: string, yardId: string, processId: string, releaseId: string, plate: string) => {
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_processes
           (id, tenant_id, profile_id, yard_id, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color,
            origin_authority, vehicle_unidentified, status, entered_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, 'Marca', 'Modelo', 'Cinza',
                 'Autoridade de teste', false, 'RELEASED_FOR_REPAIR', $6::timestamptz)`,
        processId, tenantId, profileId, yardId, plate, new Date("2026-12-01T12:00:00.000Z"),
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, released_at, repair_deadline)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FOR_REPAIR', 'AUTHORIZED', $4::timestamptz, $5::timestamptz)`,
        releaseId, tenantId, processId,
        new Date("2026-12-05T14:00:00.000Z"), new Date("2027-01-15T14:00:00.000Z"),
      );
    };

    const seedArchive = async (tenantId: string, batchId: string, sourceKey: string, payload: Record<string, string | null>, hash: string) => {
      await admin.$executeRawUnsafe(
        `INSERT INTO historical_records
           (tenant_id, source_system, source_table, source_key, record_class, period_state, payload,
            payload_schema_version, integrity_sha256, import_batch_id)
         VALUES ($1::uuid, 'legacy-erp', 'veiculos_apresentar', $2, 'historical', 'historical', $3::jsonb,
                 'veiculos_apresentar@1', $4, $5::uuid)`,
        tenantId, sourceKey, JSON.stringify(payload), hash, batchId,
      );
      return { sourceKey, integritySha256: hash };
    };

    try {
      const [{ su, bypass }] = await role.client.$queryRawUnsafe<Array<{ su: boolean; bypass: boolean }>>(
        "SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual({ su, bypass }, { su: false, bypass: false }, "sessão NOSUPERUSER NOBYPASSRLS");

      await seedOrg(tenantA, profileA, yardA, "AAA1A11");
      await seedOrg(tenantB, profileB, yardB, "AAA1A11");
      await seedRelease(tenantA, profileA, yardA, processA, releaseA, "AAA1A11");
      await seedRelease(tenantB, profileB, yardB, processB, releaseB, "AAA1A11");
      await seedBatch(tenantA, batchA);
      await seedBatch(tenantB, batchB);
      const repository = new PrismaLegacyImportRepository(role.client as never);
      const payloadA = payload29({
        ve_id: "9001", ve_veic_placa: "AAA1A11", ve_data_saida: "2026-12-05",
        ve_status: "Apresentado", ve_data_apresentacao: "2026-12-17", ve_notificado: "S",
      });
      const table = "veiculos_apresentar";
      const { record } = transformLegacyRow({
        table, sourceSystem: "legacy-erp", keyColumns: ["ve_id"],
        columns: PAYLOAD_KEYS.map((column) => ({
          table, column, itemId: `${table}.${column}`, description: "", usage: "", destination: "historical_record",
        })),
      }, payloadA);
      const commitA = (batchId: string) => repository.commitTable(tenantA, {
        batchId, table, nextTableIndex: 1, records: [record], issues: [],
        sourceSnapshot: "synthetic", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "people",
        counters: { rowsRead: 1n, rowsWritten: 1n, rowsHeld: 0n, rowsSkippedStructureOnly: 0n },
      });
      const first = await commitA(batchA);
      const sourceA = { sourceKey: record.sourceKey, integritySha256: record.integritySha256 };
      const inputA = { sourceSystem: "legacy-erp", importBatchId: batchA, sourceRecords: [sourceA], actorUserId: null };
      // Mesma placa e chave na outra organização.
      await seedArchive(tenantB, batchB, "9001", payloadA, "b".repeat(64));

      // A14.2 — segundo lote na mesma organização, com obrigação própria ainda por projetar.
      const siblingProcess = randomUUID();
      await seedBatch(tenantA, siblingBatch);
      await seedRelease(tenantA, profileA, yardA, siblingProcess, randomUUID(), "BBB2B22");
      const sibling = await seedArchive(tenantA, siblingBatch, "9002",
        payload29({ ve_id: "9002", ve_veic_placa: "BBB2B22", ve_data_saida: "2026-12-05", ve_status: "Notificado" }), "e".repeat(64));
      const siblingState = async () => ({
        batch: await admin.legacyImportBatch.findUniqueOrThrow({
          where: { tenant_id_id: { tenant_id: tenantA, id: siblingBatch } },
        }),
        reports: await admin.legacyReconciliationResult.findMany({
          where: { tenant_id: tenantA, import_batch_id: siblingBatch }, orderBy: { dimension: "asc" },
        }),
        obligations: await admin.impoundPresentation.findMany({
          where: { tenant_id: tenantA, process_id: siblingProcess },
        }),
      });
      const beforeA = await siblingState();

      // T-BD01 — projeção de A não cruza para B (RLS sem bypass): nem leitura do arquivo de B, nem escrita.
      const countersA = await repository.projectM05Presentations(tenantA, inputA);
      assert.equal(countersA.read, 1, "só o arquivo de A é lido sob RLS");
      assert.equal(countersA.projected, 1);
      assert.deepEqual(countersA.tables[0]!.sourceKeys, ["9001"]);
      assert.deepEqual(await siblingState(), beforeA, "A preserva contadores, reconciliação e obrigações do lote irmão");
      const rowsA = await admin.$queryRawUnsafe<Array<{ id: string; processId: string; origin: string; sourceKey: string }>>(
        `SELECT id::text, process_id::text AS "processId", origin, legacy_source_key AS "sourceKey"
           FROM impound_presentations WHERE tenant_id = $1::uuid`, tenantA,
      );
      assert.equal(rowsA.length, 1);
      assert.deepEqual(
        { processId: rowsA[0]!.processId, origin: rowsA[0]!.origin, sourceKey: rowsA[0]!.sourceKey },
        { processId: processA, origin: "LEGACY_IMPORT", sourceKey: "9001" },
      );
      const proofState = async (tenantId: string, processId: string) => ({
        obligations: await admin.impoundPresentation.findMany({ where: { tenant_id: tenantId, process_id: processId } }),
        versions: await admin.impoundPresentationVersion.findMany({
          where: { tenant_id: tenantId, process_id: processId }, orderBy: { version: "asc" },
        }),
        notices: await admin.processNotification.count({ where: { tenant_id: tenantId, process_id: processId } }),
      });
      const firstProof = await proofState(tenantA, processA);
      assert.equal(firstProof.versions.length, 1);
      const [proof] = firstProof.versions;
      const [obligation] = firstProof.obligations;
      assert.deepEqual(
        [obligation!.legacy_closure_version_id, obligation!.legacy_notice_version_id, obligation!.presented_at?.toISOString(),
          obligation!.presented_by, obligation!.presented_reason, obligation!.closure_proof_id, obligation!.notification_id, firstProof.notices],
        [proof!.id, proof!.id, "2026-12-17T00:00:00.000Z", null, null, null, null, 0],
      );
      assert.deepEqual([proof!.version, proof!.kind, proof!.recorded_by, proof!.reason], [1, "LEGACY_IMPORT", null, null]);
      assert.deepEqual(
        Object.fromEntries(Object.entries(proof!.snapshot as object).filter(([key]) => [
          "historicalRecordId", "origin", "originLabel", "legacySourceKey", "presentedAt",
          "closure", "notified", "notifiedAt", "noticeProofId", "payload",
        ].includes(key))),
        {
          historicalRecordId: first.records[0]!.id, origin: "LEGACY_IMPORT", originLabel: "importado do sistema antigo",
          legacySourceKey: "9001", presentedAt: "2026-12-17T00:00:00.000Z", closure: "PRESENTED",
          notified: true, notifiedAt: null, noticeProofId: null, payload: first.records[0]!.payload,
        },
      );
      const rowsB = await admin.$queryRawUnsafe<Array<{ id: string }>>(
        "SELECT id::text FROM impound_presentations WHERE tenant_id = $1::uuid", tenantB,
      );
      assert.equal(rowsB.length, 0, "nenhuma escrita na organização vizinha");
      // Reconciliação gravada no mesmo tx (dimensão counts, partição fechada).
      const reconciliation = await admin.$queryRawUnsafe<Array<{ status: string; result: unknown }>>(
        `SELECT status, result FROM legacy_reconciliation_results
          WHERE tenant_id = $1::uuid AND import_batch_id = $2::uuid AND dimension = 'counts'`, tenantA, batchA,
      );
      assert.equal(reconciliation.length, 1);
      assert.equal(reconciliation[0]!.status, "ready");
      assert.match(JSON.stringify(reconciliation[0]!.result), /"closed":true/);

      const countersSibling = await repository.projectM05Presentations(tenantA, {
        ...inputA, importBatchId: siblingBatch, sourceRecords: [sibling],
      });
      assert.equal(countersSibling.read, 1);
      assert.equal(countersSibling.projected, 1);
      const projectedSibling = await siblingState();
      assert.equal(projectedSibling.obligations.length, 1);
      assert.equal(projectedSibling.obligations[0]!.legacy_source_key, "9002");
      const siblingProof = await proofState(tenantA, siblingProcess);
      assert.equal(siblingProof.versions.length, 1);
      assert.deepEqual(
        [projectedSibling.obligations[0]!.legacy_closure_version_id,
          projectedSibling.obligations[0]!.legacy_notice_version_id,
          projectedSibling.obligations[0]!.presented_at, siblingProof.notices],
        [null, siblingProof.versions[0]!.id, null, 0],
      );

      // T-BD03 — replay idêntico grava ZERO: mesmos IDs, mesma cardinalidade, contadores de repetição.
      const replay = await repository.projectM05Presentations(tenantA, inputA);
      assert.equal(replay.read, 1);
      assert.equal(replay.projected, 0);
      assert.equal(replay.replayed, 1);
      assert.deepEqual(replay.tables[0]!.sourceKeys, ["9001"]);
      assert.deepEqual(await siblingState(), projectedSibling);
      const afterReplay = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        "SELECT count(*)::int AS n FROM impound_presentations WHERE tenant_id = $1::uuid", tenantA,
      );
      assert.equal(afterReplay[0]!.n, 2);
      const sameObligation = await admin.impoundPresentation.findFirstOrThrow({
        where: { tenant_id: tenantA, process_id: processA },
      });
      assert.equal(sameObligation.id, rowsA[0]!.id);
      assert.deepEqual(await proofState(tenantA, processA), firstProof);
      assert.deepEqual(await proofState(tenantA, siblingProcess), siblingProof);
      const mapsAfterReplay = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM legacy_record_maps
          WHERE tenant_id = $1::uuid AND source_table = 'veiculos_apresentar' AND target_model = 'ImpoundPresentation'`, tenantA,
      );
      assert.equal(mapsAfterReplay[0]!.n, 2);

      // Replay concorrente: duas projeções ao mesmo tempo gravam UMA projeção (unique tenant+legacy_source_key).
      const batchC = randomUUID();
      await seedBatch(tenantA, batchC);
      const repeated = await commitA(batchC);
      assert.equal(repeated.records[0]!.id, first.records[0]!.id);
      assert.equal(repeated.records[0]!.import_batch_id, batchA);
      assert.equal(repeated.records[0]!.integrity_sha256, sourceA.integritySha256);
      const inputC = { ...inputA, importBatchId: batchC };
      const concurrent = await Promise.allSettled([
        repository.projectM05Presentations(tenantA, inputC),
        repository.projectM05Presentations(tenantA, inputC),
      ]);
      const fulfilled = concurrent.filter((result) => result.status === "fulfilled");
      assert.ok(fulfilled.length >= 1, "ao menos uma ponta confirma");
      for (const result of fulfilled) {
        assert.equal(result.value.read, 1);
        assert.equal(result.value.replayed, 1);
        assert.equal(result.value.projected, 0);
      }
      const afterConcurrent = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        "SELECT count(*)::int AS n FROM impound_presentations WHERE tenant_id = $1::uuid", tenantA,
      );
      assert.equal(afterConcurrent[0]!.n, 2, "replay concorrente preserva as duas projeções");
      assert.deepEqual(await proofState(tenantA, processA), firstProof);

      // T-BD02/T-E15-02 — a divergência de hash da segunda linha reverte a primeira projeção
      // no mesmo tx. O arquivo M14 confirmado e as obrigações preexistentes permanecem íntegros.
      const batchD = randomUUID();
      const processD = randomUUID();
      await seedBatch(tenantA, batchD);
      await seedRelease(tenantA, profileA, yardA, processD, randomUUID(), "CCC3C33");
      const sourceD = await seedArchive(tenantA, batchD, "9000",
        payload29({
          ve_id: "9000", ve_veic_placa: "CCC3C33", ve_data_saida: "2026-12-05",
          ve_apagado: "S", ve_data_baixa: "2026-12-18",
        }), "c".repeat(64));
      const occupiedRelease = randomUUID();
      const processA3 = randomUUID();
      await seedRelease(tenantA, profileA, yardA, processA3, occupiedRelease, "EEE5E55");
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`,
        tenantA, processA3, occupiedRelease, new Date("2027-01-15T14:00:00.000Z"),
      );
      // Erro técnico no FIM da projeção: origem alterada em replay (hash do arquivo mudou após a projeção
      // confirmada) → falha fechada que aborta o tx inteiro (âncora M23: nada de confirmação parcial).
      await assert.rejects(
        async () => {
          // Origem alterada em replay (hash do arquivo mudou após a projeção confirmada) → falha fechada:
          await admin.$executeRawUnsafe(
            `UPDATE historical_records SET integrity_sha256 = $1
              WHERE tenant_id = $2::uuid AND source_table = 'veiculos_apresentar' AND source_key = '9001'`,
            "d".repeat(64), tenantA,
          );
          try {
            // 9000 projeta primeiro. O hash atual de 9001 diverge do hash da obrigação confirmada.
            await repository.projectM05Presentations(tenantA, {
              ...inputA, importBatchId: batchD,
              sourceRecords: [sourceD, { sourceKey: "9001", integritySha256: "d".repeat(64) }],
            });
          } finally {
            await admin.$executeRawUnsafe(
              `UPDATE historical_records SET integrity_sha256 = $1
                WHERE tenant_id = $2::uuid AND source_table = 'veiculos_apresentar' AND source_key = '9001'`,
              sourceA.integritySha256, tenantA,
            );
          }
        },
        /legacy_m05_presentation_projection_failed/,
      );
      // Nada mudou: 9000 NÃO foi projetado (o erro aborta o tx inteiro), nenhuma espera nova confirmada,
      // mapas e obrigações preservados, arquivo íntegro.
      const afterFailure = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        "SELECT count(*)::int AS n FROM impound_presentations WHERE tenant_id = $1::uuid", tenantA,
      );
      assert.equal(afterFailure[0]!.n, 3, "somente as duas projeções confirmadas e a obrigação operacional");
      const mapsFor9000 = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM legacy_record_maps
          WHERE tenant_id = $1::uuid AND source_table = 'veiculos_apresentar' AND source_key = '9000'`, tenantA,
      );
      assert.equal(mapsFor9000[0]!.n, 0, "a falha no fim reverte a projeção inteira");
      const issuesFor9000 = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM legacy_import_issues
          WHERE tenant_id = $1::uuid AND import_batch_id = $2::uuid`, tenantA, batchD,
      );
      assert.equal(issuesFor9000[0]!.n, 0, "espera de domínio também não confirma em tx abortado");
      const archiveIntact = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM historical_records
          WHERE tenant_id = $1::uuid AND source_table = 'veiculos_apresentar' AND integrity_sha256 = $2`, tenantA, sourceA.integritySha256,
      );
      assert.equal(archiveIntact[0]!.n, 1, "o arquivo M14 confirmado permanece íntegro");
      assert.deepEqual(await proofState(tenantA, processD), { obligations: [], versions: [], notices: 0 });

      // Um retrato válido e divergente do mesmo lote força o erro no gravador final de reconciliação.
      const inputD = { ...inputA, importBatchId: batchD, sourceRecords: [sourceD] };
      await repository.projectM05Presentations(tenantA, { ...inputD, sourceRecords: [] });
      const finalState = async () => ({
        ...(await proofState(tenantA, processD)),
        maps: await admin.legacyRecordMap.findMany({ where: { tenant_id: tenantA, import_batch_id: batchD } }),
        reports: await admin.legacyReconciliationResult.findMany({
          where: { tenant_id: tenantA, import_batch_id: batchD }, orderBy: { dimension: "asc" },
        }),
      });
      const beforeFinalError = await finalState();
      assert.ok(beforeFinalError.reports.length > 0);
      await assert.rejects(repository.projectM05Presentations(tenantA, inputD), /reconciliation_integrity_mismatch/);
      assert.deepEqual(await finalState(), beforeFinalError, "erro final reverte obrigação, versão, vínculos e mapa");
    } finally {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const tenantId of [tenantA, tenantB]) {
          for (const table of [
            "legacy_reconciliation_results", "legacy_import_issues", "legacy_record_maps", "historical_records",
            "legacy_import_batches", "impound_presentation_versions", "impound_presentations", "impound_releases",
            "impound_processes", "yards", "jurisdiction_profiles",
          ]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        }
      });
      await role.drop();
      await admin.$disconnect();
    }
  });
}

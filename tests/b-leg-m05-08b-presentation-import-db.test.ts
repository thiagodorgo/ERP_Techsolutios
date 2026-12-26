// B-LEG-M05-08b — prova em banco da projeção das apresentações antigas (T-BD01 isolamento sob RLS,
// T-BD02 atomicidade real, T-BD03 replay concorrente, T-E15-02 destinos preservados). Sessão NOSUPERUSER
// NOBYPASSRLS (createEphemeralRole); o arquivo M14 (historical_records) é semeado pelo escritor nomeado
// (commitTable do M14) na forma persistida: mesmo tipo de registro, hash e os 29 campos.
// NÃO MEDIDO localmente nesta rodada (sem Postgres próprio no braço); medido pelo backend-postgres do CI.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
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
    const processA = randomUUID();
    const releaseA = randomUUID();
    const profileA = randomUUID();
    const yardA = randomUUID();
    const processB = randomUUID();
    const releaseB = randomUUID();
    const profileB = randomUUID();
    const yardB = randomUUID();

    const seedOrg = async (tenantId: string, profileId: string, yardId: string, processId: string, releaseId: string, plate: string, batchId: string) => {
      await admin.$executeRawUnsafe(
        "INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $3)",
        tenantId, `Organização ${plate}`, `m0508b-${plate.toLowerCase()}-${tenantId.slice(0, 8)}`,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, $3, 'PUBLIC_AGREEMENT')",
        profileId, tenantId, `Perfil ${plate}`,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO yards (id, tenant_id, name, address) VALUES ($1::uuid, $2::uuid, $3, $4)",
        yardId, tenantId, `Pátio ${plate}`, `Endereço ${plate}`,
      );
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
      await admin.$executeRawUnsafe(
        `INSERT INTO legacy_import_batches (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
         VALUES ($1::uuid, $2::uuid, 'synthetic', '1', '1', '1', 'people')`,
        batchId, tenantId,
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
    };

    try {
      const [{ su, bypass }] = await role.client.$queryRawUnsafe<Array<{ su: boolean; bypass: boolean }>>(
        "SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual({ su, bypass }, { su: false, bypass: false }, "sessão NOSUPERUSER NOBYPASSRLS");

      await seedOrg(tenantA, profileA, yardA, processA, releaseA, "AAA1A11", batchA);
      await seedOrg(tenantB, profileB, yardB, processB, releaseB, "AAA1A11", batchB);
      // Arquivos distintos por organização, MESMA placa e MESMA chave de origem: o isolamento é o que separa.
      await seedArchive(tenantA, batchA, "9001", payload29({ ve_id: "9001", ve_veic_placa: "AAA1A11", ve_data_saida: "2026-12-05" }), "a".repeat(64));
      await seedArchive(tenantB, batchB, "9001", payload29({ ve_id: "9001", ve_veic_placa: "AAA1A11", ve_data_saida: "2026-12-05" }), "b".repeat(64));

      const repository = new PrismaLegacyImportRepository(role.client as never);

      // T-BD01 — projeção de A não cruza para B (RLS sem bypass): nem leitura do arquivo de B, nem escrita.
      const countersA = await repository.projectM05Presentations(tenantA, {
        sourceSystem: "legacy-erp", importBatchId: batchA, actorUserId: null,
      });
      assert.equal(countersA.read, 1, "só o arquivo de A é lido sob RLS");
      assert.equal(countersA.projected, 1);
      const rowsA = await admin.$queryRawUnsafe<Array<{ id: string; processId: string; origin: string; sourceKey: string }>>(
        `SELECT id::text, process_id::text AS "processId", origin, legacy_source_key AS "sourceKey"
           FROM impound_presentations WHERE tenant_id = $1::uuid`, tenantA,
      );
      assert.equal(rowsA.length, 1);
      assert.deepEqual(
        { processId: rowsA[0]!.processId, origin: rowsA[0]!.origin, sourceKey: rowsA[0]!.sourceKey },
        { processId: processA, origin: "LEGACY_IMPORT", sourceKey: "9001" },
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

      // T-BD03 — replay idêntico grava ZERO: mesmos IDs, mesma cardinalidade, contadores de repetição.
      const replay = await repository.projectM05Presentations(tenantA, {
        sourceSystem: "legacy-erp", importBatchId: batchA, actorUserId: null,
      });
      assert.equal(replay.projected, 0);
      assert.equal(replay.replayed, 1);
      const afterReplay = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        "SELECT count(*)::int AS n FROM impound_presentations WHERE tenant_id = $1::uuid", tenantA,
      );
      assert.equal(afterReplay[0]!.n, 1);
      const mapsAfterReplay = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM legacy_record_maps
          WHERE tenant_id = $1::uuid AND source_table = 'veiculos_apresentar' AND target_model = 'ImpoundPresentation'`, tenantA,
      );
      assert.equal(mapsAfterReplay[0]!.n, 1);

      // Replay concorrente: duas projeções ao mesmo tempo gravam UMA projeção (unique tenant+legacy_source_key).
      const batchC = randomUUID();
      await admin.$executeRawUnsafe(
        `INSERT INTO legacy_import_batches (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
         VALUES ($1::uuid, $2::uuid, 'synthetic', '1', '1', '1', 'people')`, batchC, tenantA,
      );
      const concurrent = await Promise.allSettled([
        repository.projectM05Presentations(tenantA, { sourceSystem: "legacy-erp", importBatchId: batchC, actorUserId: null }),
        repository.projectM05Presentations(tenantA, { sourceSystem: "legacy-erp", importBatchId: batchC, actorUserId: null }),
      ]);
      const fulfilled = concurrent.filter((result) => result.status === "fulfilled");
      assert.ok(fulfilled.length >= 1, "ao menos uma ponta confirma");
      const afterConcurrent = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        "SELECT count(*)::int AS n FROM impound_presentations WHERE tenant_id = $1::uuid", tenantA,
      );
      assert.equal(afterConcurrent[0]!.n, 1, "replay concorrente grava uma projeção");

      // T-BD02/T-E15-02 — erro técnico no fim reverte TUDO: a segunda linha colide com a liberação já ocupada
      // (unique tenant+release), e a primeira linha projetada no mesmo tx não sobrevive; o arquivo original
      // (historical_records) já confirmado permanece íntegro nas quatro saídas.
      const batchD = randomUUID();
      await admin.$executeRawUnsafe(
        `INSERT INTO legacy_import_batches (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
         VALUES ($1::uuid, $2::uuid, 'synthetic', '1', '1', '1', 'people')`, batchD, tenantA,
      );
      const processA2 = randomUUID();
      const releaseA2 = randomUUID();
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_processes
           (id, tenant_id, profile_id, yard_id, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color,
            origin_authority, vehicle_unidentified, status, entered_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'CCC3C33', 'Marca', 'Modelo', 'Cinza',
                 'Autoridade de teste', false, 'RELEASED_FOR_REPAIR', $5::timestamptz)`,
        processA2, tenantA, profileA, yardA, new Date("2026-12-01T12:00:00.000Z"),
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, released_at, repair_deadline)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FOR_REPAIR', 'AUTHORIZED', $4::timestamptz, $5::timestamptz)`,
        releaseA2, tenantA, processA2, new Date("2026-12-05T14:00:00.000Z"), new Date("2027-01-15T14:00:00.000Z"),
      );
      // 9000 vem antes na ordem da projeção e projeta normal; 9001 (arquivo antigo, chave nova no mapa por lote) colide no unique da liberação.
      await seedArchive(tenantA, batchD, "9000", payload29({ ve_id: "9000", ve_veic_placa: "CCC3C33", ve_data_saida: "2026-12-05" }), "c".repeat(64));
      await admin.$executeRawUnsafe(
        `INSERT INTO historical_records
           (tenant_id, source_system, source_table, source_key, record_class, period_state, payload,
            payload_schema_version, integrity_sha256, import_batch_id)
         VALUES ($1::uuid, 'legacy-erp', 'veiculos_apresentar', '9001', 'historical', 'historical', $2::jsonb,
                 'veiculos_apresentar@1', $3, $4::uuid)
         ON CONFLICT (tenant_id, source_table, source_key) DO UPDATE SET integrity_sha256 = EXCLUDED.integrity_sha256`,
        tenantA, JSON.stringify(payload29({ ve_id: "9001", ve_veic_placa: "AAA1A11", ve_data_saida: "2026-12-05" })), "a".repeat(64), batchD,
      );
      // O replay de 9001 é idêntico (mesmo hash) → não colide; para forçar o erro técnico no FIM, semeia uma
      // linha NOVA cuja liberação já está ocupada por obrigação operacional existente.
      const occupiedRelease = randomUUID();
      const processA3 = randomUUID(); // processo próprio: impound_releases_active_release_key só admite uma liberação em curso por processo
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_processes
           (id, tenant_id, profile_id, yard_id, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color,
            origin_authority, vehicle_unidentified, status, entered_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'EEE5E55', 'Marca', 'Modelo', 'Cinza',
                 'Autoridade de teste', false, 'RELEASED_FOR_REPAIR', $5::timestamptz)`,
        processA3, tenantA, profileA, yardA, new Date("2026-12-01T12:00:00.000Z"),
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, released_at, repair_deadline)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FOR_REPAIR', 'AUTHORIZED', $4::timestamptz, $5::timestamptz)`,
        occupiedRelease, tenantA, processA3, new Date("2026-12-05T14:00:00.000Z"), new Date("2027-01-15T14:00:00.000Z"),
      );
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
            await repository.projectM05Presentations(tenantA, { sourceSystem: "legacy-erp", importBatchId: batchD, actorUserId: null });
          } finally {
            await admin.$executeRawUnsafe(
              `UPDATE historical_records SET integrity_sha256 = $1
                WHERE tenant_id = $2::uuid AND source_table = 'veiculos_apresentar' AND source_key = '9001'`,
              "a".repeat(64), tenantA,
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
      assert.equal(afterFailure[0]!.n, 2, "só a obrigação antiga + a projetada antes da falha");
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
          WHERE tenant_id = $1::uuid AND source_table = 'veiculos_apresentar' AND integrity_sha256 = $2`, tenantA, "a".repeat(64),
      );
      assert.equal(archiveIntact[0]!.n, 1, "o arquivo M14 confirmado permanece íntegro");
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
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        }
      });
      await role.drop();
      await admin.$disconnect();
    }
  });
}

import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  configureAttachmentScannerForTests,
  deleteStoredAttachmentFile,
  resetAttachmentScannerForTests,
} from "../src/modules/attachments/attachment.storage.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { JPEG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { assertEntryInspectionMigration } from "./helpers/entry-inspection-migration-drill.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

// B-LEG-M10-04b — replay-safe e migração de permissão contra o PostgreSQL REAL.
// O teste em memória não pega o que só o banco faz: a persistência de client_action_id no Attachment na MESMA
// transação de Attachment+PHOTO_SET, a busca antes do storage, o 409 sem mutação para conteúdo divergente e a
// identidade de permissão bloqueada por padrão (zero vínculos role_permissions). Dado sintético; teardown
// escopado pela organização criada aqui (nunca mass-delete).

const connectionString = process.env.DATABASE_URL;

async function bootstrap(connection: string) {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const client = createPrismaClient(connection);
  const service = new ImpoundService(new RlsPrismaImpoundRepository(client));
  return { client, service };
}

type BootstrapResult = Awaited<ReturnType<typeof bootstrap>>;
type BootstrapClient = BootstrapResult["client"];
type BootstrapService = BootstrapResult["service"];
type TenantCtx = { tenantId: string; profileId: string; yardId: string; actor: ImpoundActorContext };

async function seedTenant(client: BootstrapClient, suffix: string): Promise<TenantCtx> {
  const { withTenantRls } = await import("../src/database/rls.js");
  const tenant = await client.tenant.create({ data: { name: `Foto Replay ${suffix}`, slug: `foto-replay-${suffix}` } });
  await seedVehicleType(client, tenant.id);
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(client, tenant.id);
  const { profileId, userId, yardId } = await withTenantRls(client, tenant.id, async (tx) => {
    const profiles = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, required_photo_sets)
      VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT', '["FRONT"]'::jsonb) RETURNING id
    `;
    const users = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email)
      VALUES (${tenant.id}::uuid, 'Operador Replay', ${`operador-replay-${suffix}@example.invalid`}) RETURNING id
    `;
    const yards = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address)
      VALUES (${tenant.id}::uuid, ${branchId}::uuid, ${`Pátio ${suffix}`}, 'Rua Sintética, 1') RETURNING id
    `;
    return { profileId: profiles[0].id, userId: users[0].id, yardId: yards[0].id };
  });
  return {
    tenantId: tenant.id,
    profileId,
    yardId,
    actor: {
      tenantId: tenant.id,
      userId,
      roles: ["manager"],
      permissions: ["impound:read", "impound:create", "impound:inspect"],
    },
  };
}

// Processo em RECEPÇÃO com a vistoria de recepção gravada (art. 14 §1º), sem foto ainda. O perfil exige FRONT.
async function openReceptionWithInspection(
  service: BootstrapService,
  actor: ImpoundActorContext,
  profileId: string,
  yardId: string,
): Promise<string> {
  const process = await service.create(actor, withSeededVehicleType(actor, {
    profile_id: profileId,
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST1A23",
    // B-LEG-M12-12 — mínimo da entrada manual.
    vehicle_brand: "Fiat",
    owner_name: "Proprietario de teste",
    vehicle_model: "Uno",
    vehicle_color: "Prata",
    removal_document_number: "REM-2026-0001",
    yard_id: yardId,
  }));
  await service.transition(actor, process.id, { to: "RECEPTION" });
  await service.saveInspection(actor, process.id, {
    inspected_at: new Date().toISOString(),
    bodywork_state: "Sem avarias aparentes",
    paint_state: "Original",
    tires_state: "Bons",
    internal_objects: "Nenhum",
    missing_equipment: "Nenhum",
    signature_status: "ABSENT",
  });
  return process.id;
}

async function uploadEntryPhoto(
  service: BootstrapService,
  actor: ImpoundActorContext,
  processId: string,
  clientActionId: string,
  bytes: Buffer,
) {
  return service.addInspectionPhoto(actor, processId, {
    stage: "ENTRY",
    position: "FRONT",
    clientActionId,
    file: uploadFile(bytes, "frente.jpg", "image/jpeg"),
  });
}

function photoSetCount(client: BootstrapClient, tenantId: string, processId: string): Promise<Array<{ count: number }>> {
  return client.$queryRawUnsafe<Array<{ count: number }>>(
    `SELECT count(*)::int AS count FROM custody_events WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND type = 'PHOTO_SET'`,
    tenantId,
    processId,
  );
}

function attachmentCount(client: BootstrapClient, tenantId: string, inspectionId: string): Promise<Array<{ count: number }>> {
  return client.$queryRawUnsafe<Array<{ count: number }>>(
    `SELECT count(*)::int AS count FROM attachments WHERE tenant_id = $1::uuid AND entity_type = 'impound_intake_inspection' AND entity_id = $2::uuid AND deleted_at IS NULL`,
    tenantId,
    inspectionId,
  );
}

async function teardown(client: BootstrapClient, tenantId: string): Promise<void> {
  const files = await client.$queryRawUnsafe<Array<{ storage_key: string | null; storage_provider: string | null }>>(
    `SELECT storage_key, storage_provider FROM attachments WHERE tenant_id = $1::uuid AND entity_type = 'impound_intake_inspection'`,
    tenantId,
  );
  for (const file of files) {
    if (file.storage_key) await deleteStoredAttachmentFile(file.storage_key, file.storage_provider ?? undefined).catch(() => undefined);
  }
  await client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe(`DELETE FROM custody_events WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_outbox_events WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM attachments WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_intake_inspections WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM vehicle_types WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id = '${tenantId}'::uuid`);
  });
  await client.tenant.deleteMany({ where: { id: tenantId } });
}

if (!connectionString) {
  test("B-LEG-M10-04b -db: replay-safe de foto exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e aplique as migrações para executar este teste.",
  });
} else {
  test.beforeEach(() => {
    resetAttachmentScannerForTests();
    configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  });
  test.afterEach(() => resetAttachmentScannerForTests());

  test("T04B-03-db — replay idêntico devolve o MESMO anexo; um Attachment e um PHOTO_SET", async () => {
    const { client, service } = await bootstrap(connectionString);
    const ctx = await seedTenant(client, `r${Date.now()}-${randomUUID().slice(0, 8)}`);
    try {
      const processId = await openReceptionWithInspection(service, ctx.actor, ctx.profileId, ctx.yardId);
      const actionKey = `acao-foto-${randomUUID()}`;
      const first = await uploadEntryPhoto(service, ctx.actor, processId, actionKey, JPEG_BYTES);
      const second = await uploadEntryPhoto(service, ctx.actor, processId, actionKey, JPEG_BYTES);

      assert.equal(second.id, first.id, "replay devolve o mesmo photo id");
      assert.equal(second.duplicate, true, "replay devolve duplicate=true");

      const inspection = await service.getInspection(ctx.actor, processId);
      const attCount = await attachmentCount(client, ctx.tenantId, inspection.inspection.id);
      assert.equal(attCount[0].count, 1, "exatamente UM Attachment para o replay");
      const details = await client.$queryRawUnsafe<Array<{ client_action_id: string | null }>>(
        `SELECT client_action_id FROM attachments WHERE tenant_id = $1::uuid AND entity_id = $2::uuid AND deleted_at IS NULL`,
        ctx.tenantId,
        inspection.inspection.id,
      );
      assert.equal(details.length, 1);
      assert.ok(details[0].client_action_id, "client_action_id gravado no Attachment");
      assert.ok(details[0].client_action_id.includes(ctx.actor.userId), "chave durável compõe o usuário");

      const eventCount = await photoSetCount(client, ctx.tenantId, processId);
      assert.equal(eventCount[0].count, 1, "exatamente UM PHOTO_SET para o replay");
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });

  test("T04B-04-db — mesma chave com conteúdo diferente responde 409 sem nova escrita", async () => {
    const { client, service } = await bootstrap(connectionString);
    const ctx = await seedTenant(client, `c${Date.now()}-${randomUUID().slice(0, 8)}`);
    try {
      const processId = await openReceptionWithInspection(service, ctx.actor, ctx.profileId, ctx.yardId);
      const actionKey = `acao-foto-${randomUUID()}`;
      const first = await uploadEntryPhoto(service, ctx.actor, processId, actionKey, JPEG_BYTES);

      await assert.rejects(
        () => uploadEntryPhoto(service, ctx.actor, processId, actionKey, Buffer.concat([JPEG_BYTES, Buffer.from([0x00])])),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 409 && error.reason === "photo_replay_conflict",
        "conteúdo distinto com a mesma chave dá 409 photo_replay_conflict",
      );

      const inspection = await service.getInspection(ctx.actor, processId);
      assert.equal(inspection.photos.length, 1, "galeria continua com UMA foto");
      assert.equal(inspection.photos[0].id, first.id);
      const attCount = await attachmentCount(client, ctx.tenantId, inspection.inspection.id);
      assert.equal(attCount[0].count, 1, "nenhum Attachment novo");
      const eventCount = await photoSetCount(client, ctx.tenantId, processId);
      assert.equal(eventCount[0].count, 1, "nenhum PHOTO_SET novo");
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });

  test("T04B-23-db s2b — primeiro envio sem data grava inspected_at não nulo", async () => {
    const { client, service } = await bootstrap(connectionString);
    const ctx = await seedTenant(client, `d${Date.now()}-${randomUUID().slice(0, 8)}`);
    try {
      const process = await service.create(ctx.actor, withSeededVehicleType(ctx.actor, {
        profile_id: ctx.profileId,
        origin_authority: "Autoridade de teste",
        vehicle_plate: "TST2B34",
        vehicle_brand: "Fiat",
        owner_name: "Proprietario de teste",
        vehicle_model: "Uno",
        vehicle_color: "Prata",
        removal_document_number: "REM-2026-0002",
        yard_id: ctx.yardId,
      }));
      await service.transition(ctx.actor, process.id, { to: "RECEPTION" });
      const saved = await service.saveInspection(ctx.actor, process.id, {
        bodywork_state: "Sem avarias aparentes",
        signature_status: "ABSENT",
      });
      assert.ok(saved.inspectedAt, "inspected_at não nulo no retorno do PUT sem data");
      const rows = await client.$queryRawUnsafe<Array<{ inspected_at: Date | null }>>(
        `SELECT inspected_at FROM impound_intake_inspections WHERE tenant_id = $1::uuid AND process_id = $2::uuid`,
        ctx.tenantId,
        process.id,
      );
      assert.ok(rows[0]?.inspected_at, "inspected_at gravado no banco pelo default do INSERT");
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });
  test("T04B-26-db — identidade única e zero vínculos de fábrica para a chave da 04b", async () => {
    const { client } = await bootstrap(connectionString);
    try {
      const rows = await client.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id FROM permissions WHERE key = 'impound:record_entry_inspection'`,
      );
      assert.equal(rows.length, 1, "exatamente UMA identidade de permissão");
      const sql = await readFile(new URL("../prisma/migrations/20261212151500_m10_04b_entry_inspection_permission/migration.sql", import.meta.url), "utf8");
      await assertEntryInspectionMigration(connectionString, sql);
    } finally {
      await client.$disconnect();
    }
  });

  test("T04B-draft-db / P-PR886-DELTA P2 — INSERT grava os seis campos antes de qualquer UPDATE e revisão antiga conflita", async () => {
    const { client, service } = await bootstrap(connectionString);
    const ctx = await seedTenant(client, `e${Date.now()}-${randomUUID().slice(0, 8)}`);
    try {
      const process = await service.create(ctx.actor, withSeededVehicleType(ctx.actor, {
        profile_id: ctx.profileId,
        origin_authority: "Autoridade de teste",
        vehicle_plate: "TST6C78",
        vehicle_brand: "Fiat",
        owner_name: "Proprietario de teste",
        vehicle_model: "Uno",
        vehicle_color: "Prata",
        removal_document_number: "REM-2026-0006",
        yard_id: ctx.yardId,
      }));
      await service.transition(ctx.actor, process.id, { to: "RECEPTION" });

      // Uma revisão arbitrária só é aceita se a linha recém-inserida já bater com todos os campos.
      // Se algum valor faltar no INSERT, o 409 ocorre antes de o UPDATE poder completar a linha.
      const { withTenantRls } = await import("../src/database/rls.js");
      const before = await withTenantRls(client, ctx.tenantId, (tx) =>
        tx.intakeInspection.count({ where: { tenant_id: ctx.tenantId, process_id: process.id } }),
      );
      assert.equal(before, 0, "o processo novo ainda depende do INSERT");
      await service.saveInspection(ctx.actor, process.id, {
        expected_draft_revision: "0".repeat(64),
        signature_status: "ABSENT",
        door_count: 4,
        manufacture_year: 2018,
        plate_condition: "Placa legível",
        fuel_type: "Gasolina comum",
        fuel_quantity: "12.5",
        has_key: true,
      });

      // Prova de que o INSERT persistiu os 6 campos na projeção.
      const cols = await client.$queryRawUnsafe<
        Array<{ door_count: number | null; manufacture_year: number | null; plate_condition: string | null; fuel_type: string | null; fuel_quantity: string | null; has_key: boolean | null }>
      >(
        `SELECT door_count, manufacture_year, plate_condition, fuel_type, fuel_quantity::text AS fuel_quantity, has_key
           FROM impound_intake_inspections WHERE tenant_id = $1::uuid AND process_id = $2::uuid`,
        ctx.tenantId,
        process.id,
      );
      assert.deepEqual(cols[0], {
        door_count: 4,
        manufacture_year: 2018,
        plate_condition: "Placa legível",
        fuel_type: "Gasolina comum",
        fuel_quantity: "12.5",
        has_key: true,
      });

      // Captura da revisão que o app veria neste estado.
      const { entryDraftRevision } = await import("../src/modules/impound/impound.intake.js");
      const captured = await service.getInspection(ctx.actor, process.id);
      const revision = entryDraftRevision(captured.inspection);

      // Outra escrita muda SÓ fuel_type (sem revisão): grava normalmente.
      await service.saveInspection(ctx.actor, process.id, { fuel_type: "Diesel" });

      // Escrita com a revisão ANTIGA e mudança só em fuel_type → 409 entry_draft_conflict.
      await assert.rejects(
        () => service.saveInspection(ctx.actor, process.id, { expected_draft_revision: revision, fuel_type: "Etanol" }),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 409 && error.reason === "entry_draft_conflict",
        "mudança só em fuel_type deve conflitar com a revisão antiga",
      );
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });

  test("T04B-xx-db — client_action_id vazio ou acima de 128 falha ANTES do storage (limite 1–128)", async () => {
    const { client, service } = await bootstrap(connectionString);
    const ctx = await seedTenant(client, `f${Date.now()}-${randomUUID().slice(0, 8)}`);
    try {
      const processId = await openReceptionWithInspection(service, ctx.actor, ctx.profileId, ctx.yardId);

      await assert.rejects(
        () => uploadEntryPhoto(service, ctx.actor, processId, "", JPEG_BYTES),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "invalid_client_action_id",
        "client_action_id vazio dá 400 invalid_client_action_id",
      );
      await assert.rejects(
        () => uploadEntryPhoto(service, ctx.actor, processId, "x".repeat(129), JPEG_BYTES),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "invalid_client_action_id",
        "client_action_id com 129 caracteres dá 400 invalid_client_action_id",
      );

      const inspection = await service.getInspection(ctx.actor, processId);
      assert.equal(inspection.photos.length, 0, "nenhuma foto gravada após recusa");
      const attCount = await attachmentCount(client, ctx.tenantId, inspection.inspection.id);
      assert.equal(attCount[0].count, 0, "nenhum Attachment após recusa (falha antes do storage)");
      const eventCount = await photoSetCount(client, ctx.tenantId, processId);
      assert.equal(eventCount[0].count, 0, "nenhum PHOTO_SET após recusa");
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });

  test("T04B-13-db — PUT e foto ENTRY fora do pátio/org/id desconhecido devolvem 404 uniforme (recorte antes de replay/storage)", async () => {
    const { client, service } = await bootstrap(connectionString);
    const ctx = await seedTenant(client, `g${Date.now()}-${randomUUID().slice(0, 8)}`);
    try {
      const processId = await openReceptionWithInspection(service, ctx.actor, ctx.profileId, ctx.yardId);

      const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
      const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
      const repo = new RlsPrismaImpoundRepository(client);

      const outOfScope = (yardIds: readonly string[], authorityIds: readonly string[]) => new ImpoundService(repo, undefined, {
        readEffectiveReachForTenant: async () => ({
          organizationWide: false,
          branchIds: new Set<string>(),
          yardIds: new Set<string>(yardIds),
          teamIds: new Set<string>(),
          authorityIds: new Set<string>(authorityIds),
        }),
        listByUserForTenant: async () => [],
      });

      const body = { agent_name: "Guincho", signature_status: "ABSENT" };

      // pátio fora do escopo na MESMA organização -> 404 uniforme em PUT e foto ENTRY.
      await assert.rejects(
        () => outOfScope([randomUUID()], [randomUUID()]).saveInspection(ctx.actor, processId, body),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 404 && error.reason === "not_found",
        "saveInspection fora do pátio dá 404 IMPOUND_NOT_FOUND",
      );
      await assert.rejects(
        () => outOfScope([randomUUID()], [randomUUID()]).addInspectionPhoto(ctx.actor, processId, {
          stage: "ENTRY",
          position: "FRONT",
          clientActionId: "acao-fora-escopo",
          file: uploadFile(JPEG_BYTES, "f.jpg", "image/jpeg"),
        }),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 404 && error.reason === "not_found",
        "addInspectionPhoto fora do pátio dá 404 (get roda antes de replay/storage)",
      );

      // processo de id desconhecido -> mesma resposta pública 404, inclusive num corpo que faria replay no próprio processo.
      await assert.rejects(
        () => outOfScope([randomUUID()], [randomUUID()]).saveInspection(ctx.actor, randomUUID(), body),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
        "processId desconhecido dá 404 uniforme",
      );

      // outra organização -> o tenantId não vê o processo, 404 uniforme.
      await assert.rejects(
        () => outOfScope([randomUUID()], [randomUUID()]).saveInspection({ ...ctx.actor, tenantId: randomUUID() }, processId, body),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
        "outra organização dá 404 uniforme",
      );

      // Controle: o ator com o pátio e a autoridade do processo grava.
      const saved = await outOfScope([ctx.yardId], [ctx.profileId]).saveInspection(ctx.actor, processId, body);
      assert.ok(saved.id, "no pátio permitido o PUT grava");

      // Integridade dos alvos recusados: a foto fora do escopo não criou Attachment.
      const inspection = await service.getInspection(ctx.actor, processId);
      const attCount = await attachmentCount(client, ctx.tenantId, inspection.inspection.id);
      assert.equal(attCount[0].count, 0, "nenhum Attachment gravado pelos alvos recusados");
    } finally {
      await teardown(client, ctx.tenantId);
    }
  });
}
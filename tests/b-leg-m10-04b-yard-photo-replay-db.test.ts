import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import test, { after } from "node:test";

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
import {
  closeServer,
  createEphemeralRole,
  getBaseUrl,
  requestJson,
} from "./helpers/auth-identity-fixture.js";
import type { ChecklistStorageProviderName } from "../src/modules/checklists/storage/checklist-storage.types.js";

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

  // ─── Arnês de ROTA REAL no PostgreSQL (mesmo molde de tests/b-leg-m02-10b-intake-version-db.test.ts) ───
  // Papel efêmero NOSUPERUSER/Nobypassrls, app inteiro (`createApp`) no modo prisma e ator pelos cabeçalhos
  // x-tenant-id/x-user-id/x-role. RLS, requirePermission e a auditoria de sucesso do controller só existem aqui.
  const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

  // O singleton `src/database/prisma.ts` liga o `prisma` UMA vez, na PRIMEIRA importação. Por isso o app de rota
  // é montado UMA única vez (setup), com o papel efêmero já no `globalThis.prisma` — montar duas vezes deixaria o
  // segundo app usando o cliente do primeiro (desconectado).
  let routeAdmin: BootstrapClient | undefined;
  let routeRole: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let routeServer: Server | undefined;
  let routeBaseUrl = "";
  let restaurarPersistencia = () => {};

  after(async () => {
    restaurarPersistencia();
    if (routeServer) await closeServer(routeServer);
    await routeRole?.drop();
    await routeAdmin?.$disconnect();
  });

  test("setup rota real: papel NOSUPERUSER NOBYPASSRLS + app prisma + ator por cabeçalho", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    // Os testes acima já carregaram a configuração (no job backend, em memória); a rota real precisa do modo prisma.
    const env = (await import("../src/config/env.js")).env as { CORE_SAAS_PERSISTENCE: "memory" | "prisma" };
    const persistencia = env.CORE_SAAS_PERSISTENCE;
    restaurarPersistencia = () => { env.CORE_SAAS_PERSISTENCE = persistencia; };
    env.CORE_SAAS_PERSISTENCE = "prisma";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    routeAdmin = createPrismaClient(connectionString!);
    routeRole = await createEphemeralRole(routeAdmin, connectionString!, createPrismaClient);
    const runtime = routeRole.client;

    // Mandato item 3: o papel da aplicação é efêmero, NÃO é superusuário e NÃO ignora o RLS — medido no
    // próprio teste, na conexão da aplicação (mesma régua do drill B-O6R-06).
    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "papel de aplicação não é superusuário nem ignora RLS");

    (globalThis as { prisma?: unknown }).prisma = runtime;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, impound] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/impound/impound.service.js"),
    ]);
    impound.resetImpoundRuntimeForTests();
    const appService = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime);
    routeServer = createApp(appService).listen(0, "127.0.0.1");
    routeBaseUrl = await getBaseUrl(routeServer);
  });

  const cabecalhos = (tenantId: string, userId: string, papel: string): Record<string, string> => ({
    "x-tenant-id": tenantId,
    "x-user-id": userId,
    "x-role": papel,
  });

  async function seedRouteTenant(admin: BootstrapClient, tag: string) {
    const tenant = await admin.tenant.create({
      data: { name: `Foto Rota ${tag}`, slug: `foto-rota-${tag}`, modules: MODULOS },
    });
    const guincho = await admin.user.create({
      data: { tenant_id: tenant.id, name: "Guincho da rota", email: `guincho-${tag}@rota.invalid`, status: "active" },
    });
    const operador = await admin.user.create({
      data: { tenant_id: tenant.id, name: "Operador de patio", email: `operador-${tag}@rota.invalid`, status: "active" },
    });
    for (const userId of [guincho.id, operador.id]) {
      await admin.userAccessScope.create({
        data: { tenant_id: tenant.id, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId },
      });
    }
    const [profile] = (await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, required_photo_sets)
      VALUES (${tenant.id}::uuid, 'Perfil da rota', 'PUBLIC_AGREEMENT', '["FRONT"]'::jsonb) RETURNING id::text AS id
    `);
    return { tenantId: tenant.id, guinchoId: guincho.id, operadorId: operador.id, profileId: profile!.id };
  }

  // Processo em custódia com vistoria de recepção. `completed` decide a vistoria ABERTA (salvar/concluir/foto
  // ENTRY) ou CONCLUÍDA (correção por versão) — para que a recusa seja de PERMISSÃO, nunca de estado.
  async function seedInspectionProcess(
    admin: BootstrapClient,
    tenantId: string,
    profileId: string,
    authorId: string,
    completed: boolean,
  ) {
    const plate = `VRS${randomUUID().slice(0, 4).toUpperCase()}`;
    const [process] = (await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantId}::uuid, ${profileId}::uuid, ${plate}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '1 day')
      RETURNING id::text AS id
    `);
    const inspections = completed
      ? await admin.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_intake_inspections
            (tenant_id, process_id, inspected_at, agent_name, bodywork_state, paint_state, tires_state, internal_objects,
             missing_equipment, observations, signature_status, completed_at, completed_by, created_by, updated_by)
          VALUES (${tenantId}::uuid, ${process!.id}::uuid, now() - interval '1 day', 'Agente de recepcao', 'Lataria sem avarias',
                  'Pintura regular', 'Pneus bons', 'Triangulo', 'Nenhum', 'Laudo original', 'SIGNED',
                  now() - interval '1 day', ${authorId}::uuid, ${authorId}::uuid, ${authorId}::uuid)
          RETURNING id::text AS id
        `
      : await admin.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_intake_inspections
            (tenant_id, process_id, inspected_at, agent_name, bodywork_state, paint_state, tires_state, internal_objects,
             missing_equipment, observations, signature_status, created_by, updated_by)
          VALUES (${tenantId}::uuid, ${process!.id}::uuid, now() - interval '1 day', 'Agente de recepcao', 'Lataria sem avarias',
                  'Pintura regular', 'Pneus bons', 'Triangulo', 'Nenhum', 'Laudo original', 'ABSENT',
                  ${authorId}::uuid, ${authorId}::uuid)
          RETURNING id::text AS id
        `;
    return { processId: process!.id, inspectionId: inspections[0]!.id };
  }

  async function contagens(admin: BootstrapClient, tenantId: string, processId: string, inspectionId: string) {
    const [att] = await admin.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM attachments WHERE tenant_id = $1::uuid AND entity_type = 'impound_intake_inspection' AND entity_id = $2::uuid AND deleted_at IS NULL`,
      tenantId,
      inspectionId,
    );
    const [ev] = await admin.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM custody_events WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND type = 'PHOTO_SET'`,
      tenantId,
      processId,
    );
    return { attachments: att!.n, photosets: ev!.n };
  }

  async function versoesCount(admin: BootstrapClient, tenantId: string, processId: string): Promise<number> {
    const [row] = await admin.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM impound_intake_inspection_versions WHERE tenant_id = $1::uuid AND process_id = $2::uuid`,
      tenantId,
      processId,
    );
    return row!.n;
  }

  async function successAuditCount(admin: BootstrapClient, tenantId: string): Promise<number> {
    const [row] = await admin.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1::uuid AND action IN ('impound.inspection.photo_added','impound.inspection.saved','impound.inspection.completed','impound.inspection.corrected')`,
      tenantId,
    );
    return row!.n;
  }

  async function projecao(admin: BootstrapClient, tenantId: string, inspectionId: string) {
    const [row] = await admin.$queryRawUnsafe<Array<{ paint_state: string | null }>>(
      `SELECT paint_state FROM impound_intake_inspections WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      tenantId,
      inspectionId,
    );
    return row!;
  }

  async function uploadEntryPhotoRoute(
    baseUrl: string,
    headers: Record<string, string>,
    processId: string,
    clientActionId: string,
    stage = "ENTRY",
    position = "FRONT",
  ) {
    const form = new FormData();
    form.append("client_action_id", clientActionId);
    form.append("stage", stage);
    form.append("position", position);
    form.append("file", new Blob([Uint8Array.from(JPEG_BYTES)], { type: "image/jpeg" }), "frente.jpg");
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/inspection/photos`, {
      method: "POST",
      headers,
      body: form,
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  }

  async function teardownRoute(admin: BootstrapClient, tenantId: string) {
    const files = await admin.$queryRawUnsafe<Array<{ storage_key: string | null; storage_provider: ChecklistStorageProviderName | null }>>(
      `SELECT storage_key, storage_provider FROM attachments WHERE tenant_id = $1::uuid`,
      tenantId,
    );
    for (const file of files) {
      if (file.storage_key) await deleteStoredAttachmentFile(file.storage_key, file.storage_provider ?? undefined).catch(() => undefined);
    }
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRawUnsafe(`DELETE FROM custody_events WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM impound_outbox_events WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM attachments WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM impound_intake_inspection_versions WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM impound_intake_inspections WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM vehicle_types WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id = '${tenantId}'::uuid`);
    });
    await admin.tenant.deleteMany({ where: { id: tenantId } });
  }

  test("T04B-10-db — falha injetada no INSERT de PHOTO_SET pela rota real não deixa Attachment/PHOTO_SET/auditoria; repetição com a MESMA chave grava UMA vez", async () => {
    const admin = routeAdmin!;
    const baseUrl = routeBaseUrl;
    const tag = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    let tenantId = "";
    try {
      const world = await seedRouteTenant(admin, tag);
      tenantId = world.tenantId;
      const operador = cabecalhos(world.tenantId, world.operadorId, "legacy_yard_operator");
      const { processId, inspectionId } = await seedInspectionProcess(
        admin, world.tenantId, world.profileId, world.operadorId, false,
      );
      const actionKey = `acao-foto-${randomUUID()}`;

      const { PrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
      const prototipo = PrismaImpoundRepository.prototype as any;
      const original = prototipo.insertEventTx;

      // (1) Injeção: o INSERT do evento PHOTO_SET falha DEPOIS do Attachment, na MESMA transação. Restaurar no MESMO passo.
      let resposta: Awaited<ReturnType<typeof uploadEntryPhotoRoute>>;
      try {
        prototipo.insertEventTx = async function (this: unknown, ...args: unknown[]) {
          const event = args[4] as { type?: string } | undefined;
          if (event?.type === "PHOTO_SET") {
            throw new Error("falha injetada no INSERT de PHOTO_SET");
          }
          return original.apply(this, args);
        };
        resposta = await uploadEntryPhotoRoute(baseUrl, operador, processId, actionKey);
      } finally {
        prototipo.insertEventTx = original;
      }
      assert.equal(prototipo.insertEventTx, original, "protótipo restaurado no mesmo passo");

      // O app devolve erro (não 201) e a transação abortada não deixou nada.
      assert.ok(resposta.status >= 400 && resposta.status !== 201, `erro na resposta: ${resposta.status} ${JSON.stringify(resposta.body)}`);
      const zero = await contagens(admin, world.tenantId, processId, inspectionId);
      assert.equal(zero.attachments, 0, "nenhum Attachment após a falha (rollback da transação)");
      assert.equal(zero.photosets, 0, "nenhum PHOTO_SET após a falha");
      const [audZero] = await admin.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'impound.inspection.photo_added'`,
        world.tenantId,
      );
      assert.equal(audZero!.n, 0, "nenhuma auditoria de sucesso de foto após a falha");

      // (2) Repetição com a MESMA chave, sem falha: grava UMA vez — a falha anterior não deixou resíduo.
      const retried = await uploadEntryPhotoRoute(baseUrl, operador, processId, actionKey);
      assert.equal(retried.status, 201, JSON.stringify(retried.body));
      const uma = await contagens(admin, world.tenantId, processId, inspectionId);
      assert.equal(uma.attachments, 1, "exatamente UM Attachment após a repetição");
      assert.equal(uma.photosets, 1, "exatamente UM PHOTO_SET após a repetição");
    } finally {
      if (tenantId) await teardownRoute(admin, tenantId);
    }
  });

  test("T04B-15-db — guincho preserva os limites: quatro recusas 403 sem efeito pela rota real + controle positivo do operador", async () => {
    const admin = routeAdmin!;
    const baseUrl = routeBaseUrl;
    const tag = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    let tenantId = "";
    try {
      const world = await seedRouteTenant(admin, tag);
      tenantId = world.tenantId;
      const guincho = cabecalhos(world.tenantId, world.guinchoId, "field_technician");
      const operador = cabecalhos(world.tenantId, world.operadorId, "legacy_yard_operator");

      // Vistoria ABERTA (salvar/concluir/foto ENTRY) e vistoria CONCLUÍDA (correção por versão).
      const aberto = await seedInspectionProcess(admin, world.tenantId, world.profileId, world.guinchoId, false);
      const concluido = await seedInspectionProcess(admin, world.tenantId, world.profileId, world.guinchoId, true);

      // Retrato antes das mutações (para provar "sem efeito" de cada recusa).
      const antes = {
        aberto: await contagens(admin, world.tenantId, aberto.processId, aberto.inspectionId),
        versoes: await versoesCount(admin, world.tenantId, concluido.processId),
        auditorias: await successAuditCount(admin, world.tenantId),
      };

      // 1) salvar (PUT inspection) — 403 permission_required, projeção intacta.
      const put = await requestJson(baseUrl, `/api/v1/impound-processes/${aberto.processId}/inspection`, {
        method: "PUT", headers: guincho, body: { agent_name: "Guincho", signature_status: "ABSENT", paint_state: "Riscada" },
      });
      assert.equal(put.status, 403, JSON.stringify(put.body));
      assert.equal((put.body as Record<string, any>).error.reason, "permission_required");
      const projecaoDepois = await projecao(admin, world.tenantId, aberto.inspectionId);
      assert.equal(projecaoDepois.paint_state, "Pintura regular", "PUT recusado não muda a projeção");

      // 2) concluir (POST complete) — 403.
      const complete = await requestJson(baseUrl, `/api/v1/impound-processes/${aberto.processId}/inspection/complete`, {
        method: "POST", headers: guincho,
      });
      assert.equal(complete.status, 403, JSON.stringify(complete.body));
      assert.equal((complete.body as Record<string, any>).error.reason, "permission_required");

      // 3) enviar ENTRY direto (POST photos) — 403 IMPOUND_PHOTO_FORBIDDEN (etapa, não rota).
      const foto = await uploadEntryPhotoRoute(baseUrl, guincho, aberto.processId, `acao-${randomUUID()}`);
      assert.equal(foto.status, 403, JSON.stringify(foto.body));
      assert.equal(foto.body.error.code, "IMPOUND_PHOTO_FORBIDDEN");
      assert.equal(foto.body.error.reason, "forbidden");

      // 4) corrigir (POST versions) sobre a recepção CONCLUÍDA — 403.
      const correcao = await requestJson(baseUrl, `/api/v1/impound-processes/${concluido.processId}/inspection/versions`, {
        method: "POST", headers: guincho, body: { reason: "O guincho tentou corrigir", expected_version: 1, paint_state: "Riscada" },
      });
      assert.equal(correcao.status, 403, JSON.stringify(correcao.body));
      assert.equal((correcao.body as Record<string, any>).error.reason, "permission_required");

      // Nenhuma das quatro recusas gravou dados.
      const depois = {
        aberto: await contagens(admin, world.tenantId, aberto.processId, aberto.inspectionId),
        versoes: await versoesCount(admin, world.tenantId, concluido.processId),
        auditorias: await successAuditCount(admin, world.tenantId),
      };
      assert.deepEqual(depois, antes, "nenhuma das quatro recusas gravou dados");

      // Controle de identidade: o MESMO perfil lê a vistoria (impound:read) — não é negado em bloco.
      const leitura = await requestJson(baseUrl, `/api/v1/impound-processes/${aberto.processId}/inspection`, { headers: guincho });
      assert.equal(leitura.status, 200, JSON.stringify(leitura.body));

      // Controle positivo do papel permitido: o operador (impound:inspect) envia ENTRY e recebe 201.
      const ok = await uploadEntryPhotoRoute(baseUrl, operador, aberto.processId, `acao-op-${randomUUID()}`);
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
      const positivos = await contagens(admin, world.tenantId, aberto.processId, aberto.inspectionId);
      assert.equal(positivos.attachments, 1, "o envio do operador gravou UM Attachment");
      assert.equal(positivos.photosets, 1, "o envio do operador encadeou UM PHOTO_SET");
    } finally {
      if (tenantId) await teardownRoute(admin, tenantId);
    }
  });
}
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  configureAttachmentScannerForTests,
  deleteStoredAttachmentFile,
  resetAttachmentScannerForTests,
} from "../src/modules/attachments/attachment.storage.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import { toInspectionPhotoHistoryDto } from "../src/modules/impound/impound.intake.dto.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { JPEG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

// B-LEG-M02-05 (vfd-013, D-MIG-FOTO-INVALIDA-NAO-APAGA) — a invalidação de foto da vistoria contra o Postgres REAL.
// O teste em memória (`impound-photo-invalidation.test.ts`) não pega o que só o banco faz: a regra
// `attachments_status_check` recusava o estado `invalidated`, e toda invalidação falhava em produção. Aqui o
// repositório Prisma e o serviço de verdade invalidam uma foto, e o teste fica VERMELHO se a foto for apagada
// (física ou logicamente), se continuar contando para a ativação da custódia, se aparecer na galeria principal,
// se motivo/autor/data faltarem no histórico, se a cadeia de hash quebrar ou se a prova ficar inacessível.
// Dado sintético; teardown escopado por organização criada aqui (nunca mass-delete).

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M02-05: invalidação de foto com banco exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e aplique as migrações para executar este teste.",
  });
} else {
  test.beforeEach(() => {
    resetAttachmentScannerForTests();
    configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  });
  test.afterEach(() => resetAttachmentScannerForTests());

  test("B-LEG-M02-05 -db: foto invalidada não é apagada, sai da contagem e da galeria, segue no histórico com motivo/autor/data e cadeia válida", async () => {
    const { client, service } = await bootstrap(connectionString);
    const ctx = await seedTenant(client, uniq());
    try {
      const actor = ctx.actor;
    const processId = await openReceptionWithInspection(service, actor, ctx.profileId, ctx.yardId);

      const photo = await service.addInspectionPhoto(actor, processId, {
        stage: "ENTRY",
        position: "FRONT",
        file: uploadFile(JPEG_BYTES, "frente.jpg", "image/jpeg"),
      });
      await service.completeInspection(actor, processId);

      // Antes: a foto conta e está na galeria.
      const before = await service.getInspection(actor, processId);
      assert.deepEqual(before.photos.map((entry) => entry.id), [photo.id]);
      assert.equal(before.complete, true, "controle: com a foto válida a vistoria está completa");

      const reason = "Foto enviada por engano";
      const invalidated = await service.invalidateInspectionPhoto(actor, processId, photo.id, { reason });
      assert.equal(invalidated.status, "invalidated");

      // NUNCA apagar: a linha continua no banco, sem deleted_at, com o estado de invalidação.
      const rows = await client.$queryRawUnsafe<Array<{ status: string; deleted: boolean }>>(
        `SELECT status, deleted_at IS NOT NULL AS deleted FROM attachments WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        ctx.tenantId,
        photo.id,
      );
      assert.deepEqual(rows, [{ status: "invalidated", deleted: false }], "a foto invalidada não pode ser apagada");

      // Fora da galeria principal e fora da contagem da ativação.
      const after = await service.getInspection(actor, processId);
      assert.deepEqual(after.photos.map((entry) => entry.id), [], "foto invalidada não aparece na galeria principal");
      assert.equal(after.complete, false, "foto invalidada não conta para os conjuntos obrigatórios");
      await assert.rejects(
        () => service.transition(actor, processId, { to: "ACTIVE_CUSTODY" }),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 409 && error.reason === "reception_inspection_incomplete",
        "a ativação da custódia não pode contar a foto invalidada",
      );

      // Histórico: a foto segue lá, com motivo, autor e data.
      const history = await service.listInspectionPhotosHistory(actor, processId);
      const inHistory = history.find((entry) => entry.id === photo.id);
      assert.ok(inHistory, "foto invalidada continua no histórico");
      assert.equal(inHistory.status, "invalidated");
      assert.equal(inHistory.invalidatedReason, reason);
      assert.equal(inHistory.invalidatedBy, actor.userId);
      assert.ok(inHistory.invalidatedAt instanceof Date && !Number.isNaN(inHistory.invalidatedAt.getTime()));

      // R669-S1: a prova segue acessível no histórico autenticado, com os mesmos bytes.
      const historyDto = toInspectionPhotoHistoryDto(inHistory, processId);
      assert.equal(historyDto.downloadPath, `/api/v1/impound-processes/${processId}/inspection/photos/${photo.id}/download`);
      assert.equal(historyDto.invalidatedReason, reason);
      const download = await service.getInspectionPhotoDownload(actor, processId, photo.id);
      const chunks: Buffer[] = [];
      if (Buffer.isBuffer(download.body)) chunks.push(download.body);
      else for await (const chunk of download.body) chunks.push(Buffer.from(chunk));
      assert.deepEqual(Buffer.concat(chunks), JPEG_BYTES);
      assert.equal(await service.getInspectionPhotoAttachmentForPortal(actor.tenantId, processId, photo.id), undefined);

      // Trilha append-only: o upload continua provado e a invalidação entra encadeada, com motivo e autor.
      const events = await service.listEvents(actor, processId);
      assert.ok(events.some((event) => event.type === "PHOTO_SET" && event.payload.attachmentId === photo.id));
      const invalidation = events.filter((event) => event.type === "PHOTO_INVALIDATED");
      assert.equal(invalidation.length, 1);
      assert.equal(invalidation[0].payload.attachmentId, photo.id);
      assert.equal(invalidation[0].payload.reason, reason);
      assert.equal(invalidation[0].actorId, actor.userId);
      const chain = await service.verify(actor, processId);
      assert.equal(chain.valid, true, `cadeia de hash da custódia deve seguir válida: ${JSON.stringify(chain)}`);

      // Re-invalidar a mesma foto: 404, sem segundo evento.
      await assert.rejects(
        () => service.invalidateInspectionPhoto(actor, processId, photo.id, { reason: "de novo" }),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
      );
      assert.equal((await service.listEvents(actor, processId)).filter((event) => event.type === "PHOTO_INVALIDATED").length, 1);

      // Controle positivo: uma foto nova e válida na mesma posição satisfaz o conjunto, tem link e ativa a custódia.
      const replacement = await service.addInspectionPhoto(actor, processId, {
        stage: "ENTRY",
        position: "FRONT",
        file: uploadFile(JPEG_BYTES, "frente-2.jpg", "image/jpeg"),
      });
      const replacementDto = toInspectionPhotoHistoryDto(
        (await service.listInspectionPhotosHistory(actor, processId)).find((entry) => entry.id === replacement.id)!,
        processId,
      );
      assert.equal(replacementDto.downloadPath, `/api/v1/impound-processes/${processId}/inspection/photos/${replacement.id}/download`);
      assert.equal(replacementDto.invalidatedReason, null);
      await service.confirmReceptionDocuments(actor, processId, { paper: ["trv"], version: 0 });
      const activated = await service.transition(actor, processId, { to: "ACTIVE_CUSTODY" });
      assert.equal(activated.status, "ACTIVE_CUSTODY");
      assert.equal((await service.verify(actor, processId)).valid, true);
    } finally {
      await teardown(client, ctx.tenantId);
      await client.$disconnect();
    }
  });

  test("T-RAP-PORTAL-02-db: o histórico do reparo lê a invalidação persistida da apresentação escolhida", async () => {
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { client, service } = await bootstrap(connectionString);
    const ctx = await seedTenant(client, uniq());
    try {
      const repository = new RlsPrismaImpoundRepository(client);
      const processId = await openReceptionWithInspection(service, ctx.actor, ctx.profileId, ctx.yardId);
      const inspection = await repository.findInspectionByProcess(ctx.tenantId, processId);
      assert.ok(inspection);
      // O repositório persiste a associação do reparo no JSON do anexo, sem FK de apresentação.
      const presentationId = randomUUID();
      const otherPresentationId = randomUUID();
      const addPhoto = (linkedPresentationId: string) => repository.addInspectionPhoto({
        tenantId: ctx.tenantId,
        processId,
        inspectionId: inspection.id,
        stage: "REPAIRS",
        position: "PHOTO_01",
        presentationId: linkedPresentationId,
        fileUrl: "/synthetic-repair-photo",
        actorId: ctx.actor.userId,
        occurredAt: new Date(),
      });
      const repair = await addPhoto(presentationId);
      const otherRepair = await addPhoto(otherPresentationId);
      const reason = "Foto não documenta o reparo";
      const invalidated = await service.invalidateInspectionPhoto(ctx.actor, processId, repair.photo.id, { reason });
      await service.invalidateInspectionPhoto(ctx.actor, processId, otherRepair.photo.id, { reason: "Outra apresentação" });
      const replacement = await addPhoto(presentationId);

      const current = await repository.listRepairPhotos(ctx.tenantId, inspection.id, presentationId);
      assert.deepEqual(current.map((row) => row.id), [replacement.photo.id]);
      const history = await repository.listRepairPhotos(ctx.tenantId, inspection.id, presentationId, true);
      assert.equal(history.length, 2);
      assert.deepEqual(history.filter((row) => row.status === "invalidated").map((row) => ({
        id: row.id, reason: row.invalidatedReason, at: row.invalidatedAt,
      })), [{ id: repair.photo.id, reason, at: invalidated.invalidatedAt }]);
    } finally {
      await teardown(client, ctx.tenantId);
      await client.$disconnect();
    }
  });

  test("B-LEG-M02-05 -db: outra organização não invalida a foto (404) e a foto segue válida", async () => {
    const { client, service } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    const b = await seedTenant(client, uniq());
    try {
    const processId = await openReceptionWithInspection(service, a.actor, a.profileId, a.yardId);
      const photo = await service.addInspectionPhoto(a.actor, processId, {
        stage: "ENTRY",
        position: "FRONT",
        file: uploadFile(JPEG_BYTES, "frente.jpg", "image/jpeg"),
      });
      await assert.rejects(
        () => service.invalidateInspectionPhoto(b.actor, processId, photo.id, { reason: "Tentativa de outra organização" }),
        (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
      );
      const rows = await client.$queryRawUnsafe<Array<{ status: string }>>(
        `SELECT status FROM attachments WHERE id = $1::uuid`,
        photo.id,
      );
      assert.deepEqual(rows, [{ status: "stored" }]);
      assert.deepEqual((await service.getInspection(a.actor, processId)).photos.map((entry) => entry.id), [photo.id]);
    } finally {
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
      await client.$disconnect();
    }
  });
}

// ── infra (padrão de tests/impound-trigger-durability.test.ts) ────────────────────────────────────────────────
function uniq(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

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
  const tenant = await client.tenant.create({ data: { name: `Foto Invalida ${suffix}`, slug: `foto-invalida-${suffix}` } });
  await seedVehicleType(client, tenant.id);
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(client, tenant.id);
  const { profileId, userId, yardId } = await withTenantRls(client, tenant.id, async (tx) => {
    const profiles = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, required_photo_sets)
      VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT', '["FRONT"]'::jsonb) RETURNING id
    `;
    const users = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email)
      VALUES (${tenant.id}::uuid, 'Gestor de Teste', ${`gestor-${suffix}@example.invalid`}) RETURNING id
    `;
    // B-LEG-M12-12 — o pátio é obrigatório na entrada manual (RN-PP-016); pátio sintético da organização.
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
      permissions: ["impound:read", "impound:create", "impound:inspect", "impound:transition", "impound:receive"],
    },
  };
}

// Processo em RECEPÇÃO com a vistoria preenchida (dados mínimos do art. 14 §1º), sem foto ainda.
async function openReceptionWithInspection(service: BootstrapService, actor: ImpoundActorContext, profileId: string, yardId: string): Promise<string> {
  const process = await service.create(actor, withSeededVehicleType(actor, {
    profile_id: profileId,
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST1A23",
    // B-LEG-M12-12 — mínimo da entrada manual (RN-PP-016) exigido pelo servidor.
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

// Teardown escopado pela organização que ESTE teste criou (gatilhos desligados para a trilha append-only). Os
// arquivos gravados pelo upload saem pelo mesmo removedor do produto.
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
    await tx.receptionDocumentConfirmation.deleteMany({ where: { tenant_id: tenantId } });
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

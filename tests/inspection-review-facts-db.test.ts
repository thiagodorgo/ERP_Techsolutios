import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";

// B-LEG-M02-09 — a consulta PRISMA dos fatos da Conferência de vistorias (`listInspectionReviewFacts`) só tinha
// cobertura em memória. Este teste DB-gated fixa a consulta real: só foto `stored` e não apagada conta, o
// documento de remoção é o anexo `custody_document` do tipo `trv`, e nada de outra organização entra, nem por
// anexo com o MESMO entity_id. Padrão de tests/impound-list-db.test.ts (skip sem DATABASE_URL). Dados sintéticos.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("inspection-review-facts DB-gated requires DATABASE_URL and a migrated database", {
    skip: "Set DATABASE_URL, start PostgreSQL and run migrations to execute this test.",
  });
} else {
  test("listInspectionReviewFacts (prisma): conta só foto válida, acha a TRV e não mistura organizações", async () => {
    const { client, repo, service } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    const b = await seedTenant(client, uniq());
    try {
      const processA = await seedProcess(client, a, "TSTA001");
      const processB = await seedProcess(client, b, "TSTB001");
      const inspectionA = await seedInspection(client, a, processA);
      const inspectionB = await seedInspection(client, b, processB);

      await seedAttachment(client, a, "impound_intake_inspection", inspectionA, { stage: "ENTRY", position: "FRONT" });
      await seedAttachment(client, a, "impound_intake_inspection", inspectionA, { stage: "EXIT", position: "FRONT" });
      await seedAttachment(client, a, "impound_intake_inspection", inspectionA, { stage: "ENTRY", position: "REAR" }, "invalidated");
      await seedAttachment(client, a, "impound_intake_inspection", inspectionA, { stage: "ENTRY", position: "ROOF" }, "stored", true);
      await seedAttachment(client, a, "custody_document", processA, { documentType: "crlv" });
      // Organização B: anexos com o entity_id dos objetos de A (forja) — nunca podem contar para A.
      await seedAttachment(client, b, "impound_intake_inspection", inspectionA, { stage: "ENTRY", position: "LEFT" });
      await seedAttachment(client, b, "custody_document", processA, { documentType: "trv" });
      await seedAttachment(client, b, "impound_intake_inspection", inspectionB, { stage: "ENTRY", position: "RIGHT" });
      await seedAttachment(client, b, "custody_document", processB, { documentType: "trv" });

      const listedA = await repo.listProcesses({ tenantId: a.tenantId, limit: 20, offset: 0 });
      const listedB = await repo.listProcesses({ tenantId: b.tenantId, limit: 20, offset: 0 });
      // O processo de B entra na chamada de A de propósito: a consulta filtra pela organização do ator.
      const factsA = await repo.listInspectionReviewFacts(a.tenantId, [...listedA.items, ...listedB.items]);
      assert.equal(factsA.length, 1, "só o processo da própria organização");
      const [fa] = factsA;
      assert.equal(fa?.processId, processA);
      assert.equal(fa?.inspection?.id, inspectionA);
      assert.deepEqual(
        [...(fa?.photos ?? [])].map((photo) => `${photo.stage}:${photo.position}`).sort(),
        ["ENTRY:FRONT", "EXIT:FRONT"],
        "inválida, apagada e a forja de B ficam fora",
      );
      assert.equal(fa?.hasRemovalDocument, false, "CRLV não é documento de remoção e a TRV forjada por B não conta");

      const [fb] = await repo.listInspectionReviewFacts(b.tenantId, listedB.items);
      assert.deepEqual([...(fb?.photos ?? [])].map((photo) => photo.position), ["RIGHT"]);
      assert.equal(fb?.hasRemovalDocument, true);

      const review = await service.listInspectionReview(actorOf(a), {});
      assert.equal(review.total, 1);
      assert.equal(review.items[0]?.entryPhotos.stored, 1);
      assert.equal(review.items[0]?.exitPhotos.stored, 1);
      assert.equal(review.items[0]?.hasRemovalDocument, false);
      assert.equal(review.summary.withoutRemovalDocument, 1);
    } finally {
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
      await client.$disconnect();
    }
  });
}

function uniq(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function bootstrap(connection: string) {
  const [{ createPrismaClient }, { RlsPrismaImpoundRepository }] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/modules/impound/impound-prisma.repository.js"),
  ]);
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const client = createPrismaClient(connection);
  const repo = new RlsPrismaImpoundRepository(client);
  return { client, repo, service: new ImpoundService(repo) };
}

type TenantCtx = { tenantId: string; profileId: string };
type BootstrapClient = Awaited<ReturnType<typeof bootstrap>>["client"];

function actorOf(ctx: TenantCtx): ImpoundActorContext {
  return { tenantId: ctx.tenantId, userId: "00000000-0000-4000-8000-000000000001", roles: ["manager"], permissions: ["impound:read"] };
}

async function seedTenant(client: BootstrapClient, suffix: string): Promise<TenantCtx> {
  const { withTenantRls } = await import("../src/database/rls.js");
  const tenant = await client.tenant.create({ data: { name: `Conferência ${suffix}`, slug: `conferencia-${suffix}` } });
  const profileId = await withTenantRls(client, tenant.id, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    return rows[0].id;
  });
  return { tenantId: tenant.id, profileId };
}

async function seedProcess(client: BootstrapClient, ctx: TenantCtx, plate: string): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, ctx.tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_unidentified, status, entered_at)
      VALUES (${ctx.tenantId}::uuid, ${ctx.profileId}::uuid, 'Autoridade Sintética', ${plate}, false, 'ACTIVE_CUSTODY', now())
      RETURNING id
    `;
    return rows[0].id;
  });
}

async function seedInspection(client: BootstrapClient, ctx: TenantCtx, processId: string): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, ctx.tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at)
      VALUES (${ctx.tenantId}::uuid, ${processId}::uuid, now())
      RETURNING id
    `;
    return rows[0].id;
  });
}

async function seedAttachment(
  client: BootstrapClient,
  ctx: TenantCtx,
  entityType: string,
  entityId: string,
  metadata: Record<string, string>,
  status = "stored",
  deleted = false,
): Promise<void> {
  const { withTenantRls } = await import("../src/database/rls.js");
  await withTenantRls(client, ctx.tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata, deleted_at)
      VALUES (${ctx.tenantId}::uuid, ${entityType}, ${entityId}::uuid, 'sintetico', ${status}, ${JSON.stringify(metadata)}::jsonb,
        ${deleted ? new Date() : null})
    `;
  });
}

// Teardown escopado pela organização que ESTE teste criou (FK-safe, gatilhos desligados). Nunca por curinga.
async function teardown(client: BootstrapClient, tenantId: string): Promise<void> {
  await client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe(`DELETE FROM attachments WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_intake_inspections WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = '${tenantId}'::uuid`);
  });
}

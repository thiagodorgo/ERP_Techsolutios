import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { resolveTransition } from "../src/modules/impound/impound.transitions.js";
import { ImpoundError, type ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const databaseUrl = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;

const reception = { status: "RECEPTION" } as ImpoundProcess;
const isGuardFailure = (reason: string) => (error: unknown) =>
  error instanceof ImpoundError && error.code === "IMPOUND_GUARD_FAILED" && error.reason === reason;

test("FP-7 guarda pura recusa vistoria completa sem conferência", () => {
  assert.throws(
    () => resolveTransition(reception, "ACTIVE_CUSTODY", { inspectionComplete: true }),
    isGuardFailure("reception_documents_unconfirmed"),
  );
});

test("FP-7 guarda pura recusa autoria coincidente e aceita autor ausente", () => {
  const inputs = { inspectionComplete: true, receptionDocumentsConfirmed: true, receptionActorId: "operator" };
  assert.throws(
    () => resolveTransition(reception, "ACTIVE_CUSTODY", { ...inputs, receptionDeliveredBy: "operator" }),
    isGuardFailure("reception_deliverer_cannot_receive"),
  );
  assert.equal(resolveTransition(reception, "ACTIVE_CUSTODY", inputs).to, "ACTIVE_CUSTODY");
});

if (!databaseUrl) {
  test("FP-7 requer PostgreSQL migrado", { skip: "Defina DATABASE_URL." });
} else {
  const admin = createPrismaClient(databaseUrl);
  let role: EphemeralRole;
  let server: Server;
  let url: string;
  let tenantId: string;
  let yardId: string;
  let profileId: string;
  let deliverer: { id: string; headers: Record<string, string> };
  let receiver: typeof deliverer;

  before(async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    role = await createEphemeralRole(admin, databaseUrl);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
    ]);
    const tenant = await admin.tenant.create({
      data: {
        name: "Recepção FP-7",
        slug: `fp7-${randomUUID()}`,
        modules: ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders", "patios"],
      },
    });
    tenantId = tenant.id;
    const yard = await admin.yard.create({ data: { tenant_id: tenantId, name: "Pátio de teste", address: "Endereço de teste" } });
    yardId = yard.id;
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: "Perfil FP-7", scope: "PUBLIC_AGREEMENT", required_photo_sets: ["FRONT"] },
    });
    profileId = profile.id;
    const key = "legacy_yard_operator";
    const operator = await admin.role.create({ data: { tenant_id: tenantId, key, name: key, scope: "tenant" } });
    for (const permissionKey of ["impound:read", "impound:transition"]) {
      const permission = await ensurePermission(admin, permissionKey);
      await admin.rolePermission.create({ data: { role_id: operator.id, permission_id: permission.id } });
    }

    async function createOperator(name: string) {
      const email = `${randomUUID()}@reception.example.test`;
      const user = await admin.user.create({ data: { tenant_id: tenantId, name, email, status: "active" } });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: operator.id } });
      await admin.userAccessScope.create({ data: {
        tenant_id: tenantId, user_id: user.id, scope_type: "YARD", yard_id: yardId, created_by: user.id, updated_by: user.id,
      } });
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: [key] });
      return { id: user.id, headers: { authorization: `Bearer ${token}` } };
    }

    deliverer = await createOperator("Operador da entrega");
    receiver = await createOperator("Operador do recebimento");
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    url = await getBaseUrl(server);
  });

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await admin.$disconnect();
  });

  async function seedReception({ complete = true, deliveredBy }: { complete?: boolean; deliveredBy?: string | null } = {}) {
    const now = new Date();
    const order = deliveredBy === undefined ? undefined : await admin.workOrder.create({
      data: {
        tenant_id: tenantId, code: `OS-${randomUUID()}`, title: "Remoção", yard_id: yardId,
        status: "completed", completed_at: now, completed_by: deliveredBy,
      },
    });
    const [process] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, service_order_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantId}::uuid, ${profileId}::uuid, ${yardId}::uuid, ${order?.id ?? null}::uuid,
        ${`REC${randomUUID().slice(0, 4).toUpperCase()}`}, 'Órgão de teste', 'RECEPTION', ${now})
      RETURNING id
    `;
    const id = process!.id;
    if (complete) {
      const inspection = await admin.intakeInspection.create({ data: {
        tenant_id: tenantId, process_id: id, inspected_at: now,
        bodywork_state: "Sem avarias", paint_state: "Sem riscos", tires_state: "Em bom estado",
        internal_objects: "Nenhum", missing_equipment: "Nenhum",
        completed_at: now, completed_by: receiver.id,
      } });
      await admin.attachment.create({ data: {
        tenant_id: tenantId, entity_type: "impound_intake_inspection", entity_id: inspection.id,
        file_url: "local://front.jpg", file_name: "front.jpg", status: "stored", metadata: { stage: "ENTRY", position: "FRONT" },
      } });
    }
    return id;
  }

  const path = (id: string) => `/api/v1/impound-processes/${id}`;
  const state = (id: string) => admin.impoundProcess.findFirstOrThrow({
    where: { tenant_id: tenantId, id },
    select: { status: true, custody_seq_head: true, custody_hash_head: true, entered_at: true, updated_at: true },
  });
  const documents = (id: string) => requestJson(url, `${path(id)}/reception-documents`, { headers: receiver.headers });
  const confirmTrv = (id: string) => requestJson(url, `${path(id)}/reception-documents/confirm`, {
    method: "POST", headers: receiver.headers, body: { paper: ["trv"], version: 0 },
  });
  const receive = (id: string, actor = receiver) => requestJson(url, `${path(id)}/transitions`, {
    method: "POST", headers: actor.headers, body: { to: "ACTIVE_CUSTODY" },
  });

  async function assertRefused(id: string, reason: string, actor = receiver) {
    const before = await state(id);
    assert.equal(before.status, "RECEPTION");
    const reply = await receive(id, actor);
    assert.equal(reply.status, 409, JSON.stringify(reply.body));
    assert.equal(reply.body.error?.code, "IMPOUND_GUARD_FAILED");
    assert.equal(reply.body.error?.reason, reason);
    assert.deepEqual(await state(id), before);
  }

  test("T-7-1-db exige conferência persistida e aceita TRV sem CRLV nem motivo", async () => {
    const id = await seedReception();
    const before = await state(id);
    await assertRefused(id, "reception_documents_unconfirmed");

    const confirmed = await confirmTrv(id);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    const review = confirmed.body.data as { checkedAt: string; missing: string[]; version: number };
    assert.equal(new Date(review.checkedAt).toISOString(), review.checkedAt);
    assert.deepEqual(review.missing, ["crlv"]);
    assert.equal(review.version, 1);

    const reply = await receive(id);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const after = await state(id);
    assert.equal(after.status, "ACTIVE_CUSTODY");
    assert.equal(after.custody_seq_head, before.custody_seq_head + 1);
    assert.deepEqual(after.entered_at, before.entered_at);
    assert.deepEqual(await documents(id), confirmed);
  });

  test("T-7-1-db distingue vistoria incompleta mesmo com conferência persistida", async () => {
    const id = await seedReception({ complete: false });
    const confirmed = await confirmTrv(id);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    await assertRefused(id, "reception_inspection_incomplete");
    assert.deepEqual(await documents(id), confirmed);
  });

  test("T-7-3-db recusa o entregador da OS e aceita outro operador do mesmo pátio", async () => {
    const id = await seedReception({ deliveredBy: deliverer.id });
    const confirmed = await confirmTrv(id);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

    await assertRefused(id, "reception_deliverer_cannot_receive", deliverer);
    assert.deepEqual(await documents(id), confirmed);
    const reply = await receive(id);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal((await state(id)).status, "ACTIVE_CUSTODY");
  });

  test("FP-7 mantém a recepção se a versão da cadeia divergir no momento da gravação", async () => {
    const id = await seedReception();
    const before = await state(id);
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const repo = new RlsPrismaImpoundRepository(role.client);
    await assert.rejects(() => repo.applyTransition({
      tenantId,
      processId: id,
      expectedFrom: "RECEPTION",
      expectedCustodySeq: before.custody_seq_head + 1,
      to: "ACTIVE_CUSTODY",
      setEnteredAt: false,
      setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: {}, occurredAt: new Date(), actorId: receiver.id },
    }), (error: unknown) => error instanceof ImpoundError && error.reason === "concurrent_custody_append");
    assert.deepEqual(await state(id), before);
  });

  test("T-7-3-db mantém compatibilidade com OS concluída sem autor de entrega", async () => {
    const id = await seedReception({ deliveredBy: null });
    const confirmed = await confirmTrv(id);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    const reply = await receive(id);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal((await state(id)).status, "ACTIVE_CUSTODY");
  });
}

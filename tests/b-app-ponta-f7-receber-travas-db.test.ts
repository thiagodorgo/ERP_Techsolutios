import { insertFilialSql } from "./helpers/yard-branch-seed.js";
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

test("T-7-2-SEG memória · recusa o entregador e registra a pendência de outro operador", async () => {
  const [{ InMemoryImpoundRepository }, { getMemoryWorkOrderRepositoryForTests }] = await Promise.all([
    import("../src/modules/impound/impound.repository.js"),
    import("../src/modules/work-orders/work-order.service.js"),
  ]);
  const repository = new InMemoryImpoundRepository();
  const orders = getMemoryWorkOrderRepositoryForTests();
  const [tenantId, yardId, processId, delivererId, receiverId] = Array.from({ length: 5 }, () => randomUUID());
  const order = await orders.create({
    tenantId, yardId, code: `OS-${randomUUID()}`, title: "Remoção", priority: "medium", status: "in_progress",
  });
  const completed = await orders.changeStatus({
    tenantId, workOrderId: order.id, expectedStatus: "in_progress", status: "completed",
    message: "Entrega concluída", actorUserId: delivererId,
  });
  assert.equal(completed?.completedBy, delivererId);
  const now = new Date();
  repository.seedProcessForTests({
    id: processId, tenantId, yardId, serviceOrderId: order.id, profileId: randomUUID(),
    vehicleUnidentified: false, vehiclePlate: "REC0001", originAuthority: "Órgão de teste",
    status: "RECEPTION", custodySeqHead: 0, createdAt: now, updatedAt: now,
  });
  const input = {
    tenantId, processId, reason: "Aguardando conferência",
    scope: {
      organizationWide: false, yardIds: new Set([yardId]),
      branchIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>(),
    },
  };
  const before = await repository.findProcessById(tenantId, processId);
  const events = await repository.listEvents(tenantId, processId);
  await assert.rejects(
    () => repository.recordReceptionPending({ ...input, actorId: delivererId }),
    isGuardFailure("reception_deliverer_cannot_receive"),
  );
  assert.equal((await repository.listLatestReceptionPending(tenantId, [processId])).size, 0);

  await repository.recordReceptionPending({ ...input, actorId: receiverId });
  const pending = (await repository.listLatestReceptionPending(tenantId, [processId])).get(processId);
  assert.equal(pending?.actorId, receiverId);
  assert.equal(pending?.reason, input.reason);
  assert.deepEqual(await repository.findProcessById(tenantId, processId), before);
  assert.deepEqual(await repository.listEvents(tenantId, processId), events);
});

test("T-REC-CONF memória · quem entregou a OS não confirma a própria recepção", async () => {
  const [{ InMemoryImpoundRepository }, { getMemoryWorkOrderRepositoryForTests }] = await Promise.all([
    import("../src/modules/impound/impound.repository.js"),
    import("../src/modules/work-orders/work-order.service.js"),
  ]);
  const repository = new InMemoryImpoundRepository();
  const orders = getMemoryWorkOrderRepositoryForTests();
  const [tenantId, yardId, processId, delivererId, receiverId] = Array.from({ length: 5 }, () => randomUUID());
  const order = await orders.create({
    tenantId, yardId, code: `OS-${randomUUID()}`, title: "Remoção", priority: "medium", status: "in_progress",
  });
  await orders.changeStatus({
    tenantId, workOrderId: order.id, expectedStatus: "in_progress", status: "completed",
    message: "Entrega concluída", actorUserId: delivererId,
  });
  repository.seedProcessForTests({
    id: processId, tenantId, yardId, serviceOrderId: order.id, profileId: randomUUID(),
    vehicleUnidentified: false, vehiclePlate: "REC0001", originAuthority: "Órgão de teste",
    status: "RECEPTION", custodySeqHead: 0, createdAt: new Date(), updatedAt: new Date(),
  });
  const input = {
    tenantId, processId, version: 0, paper: ["trv"] as const,
    scope: {
      organizationWide: false, yardIds: new Set([yardId]),
      branchIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>(),
    },
  };
  await assert.rejects(
    () => repository.confirmReceptionDocuments({ ...input, userId: delivererId }),
    isGuardFailure("reception_deliverer_cannot_receive"),
  );
  const view = await repository.confirmReceptionDocuments({ ...input, userId: receiverId });
  assert.equal(view.version, 1);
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
  let readOnly: typeof deliverer;
  let authorityReader: typeof deliverer;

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
    const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio de teste", address: "Endereço de teste" } });
    yardId = yard.id;
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: "Perfil FP-7", scope: "PUBLIC_AGREEMENT", required_photo_sets: ["FRONT"] },
    });
    profileId = profile.id;
    const key = "legacy_yard_operator";
    const operator = await admin.role.create({ data: { tenant_id: tenantId, key, name: key, scope: "tenant" } });
    for (const permissionKey of ["impound:read", "impound:transition", "impound:receive", "screen:patios.processes"]) {
      const permission = await ensurePermission(admin, permissionKey);
      await admin.rolePermission.create({ data: { role_id: operator.id, permission_id: permission.id } });
    }

    async function createOperator(name: string, scopeType: "YARD" | "AUTHORITY" = "YARD") {
      const email = `${randomUUID()}@reception.example.test`;
      const user = await admin.user.create({ data: { tenant_id: tenantId, name, email, status: "active" } });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: operator.id } });
      await admin.userAccessScope.create({ data: {
        tenant_id: tenantId, user_id: user.id, scope_type: scopeType, created_by: user.id, updated_by: user.id,
        ...(scopeType === "YARD" ? { yard_id: yardId } : { jurisdiction_profile_id: profileId }),
      } });
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: [key] });
      return { id: user.id, headers: { authorization: `Bearer ${token}` } };
    }

    deliverer = await createOperator("Operador da entrega");
    receiver = await createOperator("Operador do recebimento");
    readOnly = await createOperator("Operador de consulta");
    authorityReader = await createOperator("Operador com alcance de órgão", "AUTHORITY");
    const transitionPermission = await ensurePermission(admin, "impound:transition");
    await admin.userPermissionGrant.create({ data: {
      tenant_id: tenantId, user_id: readOnly.id, permission_id: transitionPermission.id,
      effect: "deny", reason: "Operador de consulta: não dirige a FSM",
      created_by: readOnly.id, updated_by: readOnly.id,
    } });
    const receivePermission = await ensurePermission(admin, "impound:receive");
    await admin.userPermissionGrant.create({ data: {
      tenant_id: tenantId, user_id: readOnly.id, permission_id: receivePermission.id,
      effect: "deny", reason: "Operador de consulta da recepção: não registra recepção",
      created_by: readOnly.id, updated_by: readOnly.id,
    } });
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    url = await getBaseUrl(server);
  });

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await admin.$disconnect();
  });

  async function seedReception({
    complete = true,
    deliveredBy,
    receptionYardId = yardId,
  }: { complete?: boolean; deliveredBy?: string | null; receptionYardId?: string } = {}) {
    const now = new Date();
    const order = deliveredBy === undefined ? undefined : await admin.workOrder.create({
      data: {
        tenant_id: tenantId, code: `OS-${randomUUID()}`, title: "Remoção", yard_id: receptionYardId,
        status: "completed", completed_at: now, completed_by: deliveredBy,
      },
    });
    const [process] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, service_order_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantId}::uuid, ${profileId}::uuid, ${receptionYardId}::uuid, ${order?.id ?? null}::uuid,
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
  const receptionActions = async (id: string, actor = receiver) => {
    const reply = await requestJson(url, path(id), { headers: actor.headers });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body.data as { canConfirmReceptionDocuments?: boolean; canReceiveVehicle?: boolean };
  };
  const readiness = async (id: string, actor = receiver) => (await receptionActions(id, actor)).canReceiveVehicle;
  const documents = (id: string) => requestJson(url, `${path(id)}/reception-documents`, { headers: receiver.headers });
  const confirmTrv = (id: string) => requestJson(url, `${path(id)}/reception-documents/confirm`, {
    method: "POST", headers: receiver.headers, body: { paper: ["trv"], version: 0 },
  });
  const receive = (id: string, actor = receiver) => requestJson(url, `${path(id)}/transitions`, {
    method: "POST", headers: actor.headers, body: { to: "ACTIVE_CUSTODY" },
  });

  const pendingAction = "impound.reception_pending";
  const pendingAudit = (id: string) => admin.auditLog.findMany({
    where: { tenant_id: tenantId, entity: "impound_process", entity_id: id, action: pendingAction },
  });
  const recordPending = (id: string, body: Record<string, unknown>, actor = receiver) =>
    fetch(`${url}${path(id)}/reception-pending`, {
      method: "POST", headers: { ...actor.headers, "content-type": "application/json" }, body: JSON.stringify(body),
    });

  async function receptionQueueRow(id: string) {
    const reply = await requestJson(url, "/api/v1/impound-processes?queue=awaiting_receipt", { headers: receiver.headers });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const { items } = reply.body as { items: Array<{ id: string; receptionPending: unknown }> };
    return items.find((item) => item.id === id);
  }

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
    assert.equal(await readiness(id), false);

    const confirmed = await confirmTrv(id);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    const review = confirmed.body.data as { checkedAt: string; missing: string[]; version: number };
    assert.equal(new Date(review.checkedAt).toISOString(), review.checkedAt);
    assert.deepEqual(review.missing, ["crlv"]);
    assert.equal(review.version, 1);
    assert.equal(await readiness(id), true);

    const reply = await receive(id);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const after = await state(id);
    assert.equal(after.status, "ACTIVE_CUSTODY");
    assert.equal(after.custody_seq_head, before.custody_seq_head + 1);
    assert.deepEqual(after.entered_at, before.entered_at);
    assert.deepEqual(await documents(id), confirmed);
    assert.equal(await readiness(id), undefined);
  });

  test("T-7-1-db distingue vistoria incompleta mesmo com conferência persistida", async () => {
    const id = await seedReception({ complete: false });
    const confirmed = await confirmTrv(id);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(await readiness(id), false);
    await assertRefused(id, "reception_inspection_incomplete");
    assert.deepEqual(await documents(id), confirmed);
  });

  test("T-7-3-db recusa o entregador da OS e aceita outro operador do mesmo pátio", async () => {
    const id = await seedReception({ deliveredBy: deliverer.id });
    const confirmed = await confirmTrv(id);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

    const authorActions = await receptionActions(id, deliverer);
    assert.equal(authorActions.canConfirmReceptionDocuments, false);
    assert.equal(authorActions.canReceiveVehicle, false);
    const receiverActions = await receptionActions(id);
    assert.equal(receiverActions.canConfirmReceptionDocuments, true);
    assert.equal(receiverActions.canReceiveVehicle, true);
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

  test("T-7-2-db grava motivo em RECEPTION, projeta a auditoria mais recente e permite receber depois", async () => {
    const id = await seedReception({ deliveredBy: null });
    const before = await state(id);
    assert.equal((await receptionQueueRow(id))?.receptionPending, null);

    const blank = await recordPending(id, { reason: " \t " });
    assert.equal(blank.status, 400);
    assert.equal((await blank.json()).error.reason, "required_field");
    assert.deepEqual(await state(id), before);
    assert.deepEqual(await pendingAudit(id), []);

    const first = await recordPending(id, { reason: "  Aguardando conferência  " }, deliverer);
    assert.equal(first.status, 204, await first.text());
    assert.deepEqual((await pendingAudit(id)).map((audit) => [audit.actor_user_id, audit.metadata]), [
      [deliverer.id, { reason: "Aguardando conferência" }],
    ]);

    const second = await recordPending(id, {
      reason: "  Responsável ainda não chegou  ", actorId: deliverer.id, recordedAt: "2000-01-01T00:00:00.000Z",
    });
    assert.equal(second.status, 204, await second.text());
    const audit = await pendingAudit(id);
    assert.equal(audit.length, 2);
    const latest = audit.find((entry) => entry.actor_user_id === receiver.id);
    assert.ok(latest);
    assert.deepEqual(latest.metadata, { reason: "Responsável ainda não chegou" });
    assert.deepEqual((await receptionQueueRow(id))?.receptionPending, {
      reason: "Responsável ainda não chegou",
      actorName: "Operador do recebimento",
      recordedAt: latest.created_at.toISOString(),
    });
    assert.deepEqual(await state(id), before);

    assert.equal((await confirmTrv(id)).status, 200);
    assert.equal((await receive(id)).status, 200);
    const received = await state(id);
    assert.equal(received.status, "ACTIVE_CUSTODY");
    assert.deepEqual(received.entered_at, before.entered_at);
    assert.equal(await receptionQueueRow(id), undefined);

    const late = await recordPending(id, { reason: "Registro fora da recepção" });
    assert.equal(late.status, 409);
    assert.equal((await late.json()).error.reason, "reception_required");
    assert.deepEqual(await state(id), received);
    assert.equal((await pendingAudit(id)).length, 2);
  });

  test("T-7-2-SEG-db recusa o entregador sem alterar a fila e aceita outro operador", async () => {
    const id = await seedReception({ complete: false, deliveredBy: deliverer.id });
    const before = await state(id);
    const reviewBefore = await documents(id);
    assert.equal(reviewBefore.status, 200, JSON.stringify(reviewBefore.body));
    assert.equal((reviewBefore.body.data as { version: number }).version, 0);
    const countEvents = () => admin.custodyEvent.count({ where: { tenant_id: tenantId, process_id: id } });
    const eventsBefore = await countEvents();
    const queueBefore = await receptionQueueRow(id);
    assert.ok(queueBefore);
    assert.equal(queueBefore.receptionPending, null);

    const refused = await recordPending(id, { reason: "Aguardando vistoria", actorId: receiver.id }, deliverer);
    const errorText = await refused.text();
    assert.equal(refused.status, 409, errorText);
    const errorBody = JSON.parse(errorText);
    assert.equal(errorBody.error.code, "IMPOUND_GUARD_FAILED");
    assert.equal(errorBody.error.reason, "reception_deliverer_cannot_receive");
    assert.equal(errorBody.error.message, "Quem concluiu a entrega não pode receber o mesmo veículo.");
    assert.deepEqual(await receptionQueueRow(id), queueBefore);
    assert.deepEqual(await pendingAudit(id), []);
    assert.deepEqual(await state(id), before);
    assert.deepEqual(await documents(id), reviewBefore);
    assert.equal(await countEvents(), eventsBefore);

    const accepted = await recordPending(id, { reason: "Aguardando vistoria" });
    assert.equal(accepted.status, 204, await accepted.text());
    const audits = await pendingAudit(id);
    assert.deepEqual(audits.map(({ actor_user_id, metadata }) => [actor_user_id, metadata]), [
      [receiver.id, { reason: "Aguardando vistoria" }],
    ]);
    assert.deepEqual((await receptionQueueRow(id))?.receptionPending, {
      reason: "Aguardando vistoria",
      actorName: "Operador do recebimento",
      recordedAt: audits[0]!.created_at.toISOString(),
    });
    assert.deepEqual(await state(id), before);
    assert.deepEqual(await documents(id), reviewBefore);
    assert.equal(await countEvents(), eventsBefore);
  });

  test("T-7-2-db ficha e registro aplicam o mesmo alcance de pátio", async () => {
    const id = await seedReception({ complete: false });
    const body = { reason: "Lacre divergente" };
    const detail = await requestJson(url, path(id), { headers: authorityReader.headers });
    assert.equal(detail.status, 200);
    const actions = detail.body.data as { canConfirmReceptionDocuments: boolean; canRegisterReceptionPending: boolean };
    assert.equal(actions.canConfirmReceptionDocuments, true);
    assert.equal(actions.canRegisterReceptionPending, false);
    const refused = await recordPending(id, body, authorityReader);
    assert.equal(refused.status, 404);
    assert.equal((await refused.json()).error.reason, "not_found");
    assert.deepEqual(await pendingAudit(id), []);

    const allowed = await requestJson(url, path(id), { headers: receiver.headers });
    assert.equal(allowed.status, 200);
    assert.equal((allowed.body as { data: { canRegisterReceptionPending: boolean } }).data.canRegisterReceptionPending, true);
    assert.equal((await recordPending(id, body)).status, 204);
    assert.equal((await pendingAudit(id)).length, 1);
  });

  test("T-7-2-db respeita a permissão de recepção e o pátio do ator", async () => {
    const id = await seedReception({ complete: false });
    const before = await state(id);
    const denied = await recordPending(id, { reason: "Aguardando conferência" }, readOnly);
    assert.equal(denied.status, 403, await denied.text());
    assert.deepEqual(await state(id), before);
    assert.deepEqual(await pendingAudit(id), []);

    const otherYard = await admin.yard.create({
      data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Outro pátio FP-7", address: "Endereço de teste" },
    });
    const other = await seedReception({ receptionYardId: otherYard.id, complete: false, deliveredBy: null });
    const otherBefore = await state(other);
    const hidden = await recordPending(other, { reason: "Aguardando conferência" });
    assert.equal(hidden.status, 404);
    assert.equal((await hidden.json()).error.reason, "not_found");
    assert.deepEqual(await state(other), otherBefore);
    assert.deepEqual(await pendingAudit(other), []);
    assert.equal(await receptionQueueRow(other), undefined);
  });

  test("T-7-2-db falha da gravação da auditoria mantém processo e fila intactos", async () => {
    const id = await seedReception({ complete: false, deliveredBy: deliverer.id });
    const before = await state(id);
    assert.equal((await receptionQueueRow(id))?.receptionPending, null);

    // Simula uma falha interna do Postgres apenas na escrita de auditoria deste processo.
    assert.match(id, /^[0-9a-f-]{36}$/i);
    await admin.$transaction(async (tx) => {
      await tx.$executeRaw`
        CREATE FUNCTION fp7_fail_pending_audit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'Falha interna simulada na auditoria de recepção' USING ERRCODE = 'XX000';
        END;
        $$
      `;
      await tx.$executeRawUnsafe(`
        CREATE TRIGGER fp7_pending_audit_test BEFORE INSERT ON audit_logs
        FOR EACH ROW WHEN (NEW.entity_id = '${id}' AND NEW.action = 'impound.reception_pending')
        EXECUTE FUNCTION fp7_fail_pending_audit()
      `);
    });
    try {
      const rejected = await recordPending(id, { reason: "Aguardando conferência" });
      assert.equal(rejected.status, 500, await rejected.text());
      assert.deepEqual(await state(id), before);
      assert.deepEqual(await pendingAudit(id), []);
      assert.equal((await receptionQueueRow(id))?.receptionPending, null);
    } finally {
      await admin.$transaction(async (tx) => {
        await tx.$executeRaw`DROP TRIGGER fp7_pending_audit_test ON audit_logs`;
        await tx.$executeRaw`DROP FUNCTION fp7_fail_pending_audit()`;
      });
    }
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

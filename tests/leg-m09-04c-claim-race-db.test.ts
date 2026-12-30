import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import type { Role } from "../src/modules/core-saas/permissions/catalog.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const modeKey = "dispatch.removal.assignment_mode";
const tech = "field_technician";
const manager = "manager";

test("04c · tomada e atribuição HTTP preservam chamado, despacho, OS e eventos", async (t) => {
  const adminUrl = process.env.DATABASE_URL;
  assert.ok(adminUrl, "backend-postgres requer DATABASE_URL");
  // O job geral migra o banco sem seed: o perfil global pode ter nascido noutra suíte, sem as concessões do catálogo.
  execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], {
    env: { ...process.env, DATABASE_URL: adminUrl }, stdio: "pipe", timeout: 180_000,
  });
  const prisma = createPrismaClient(adminUrl);
  const role = await createEphemeralRole(prisma, adminUrl, (runtimeUrl) => {
    process.env.DATABASE_URL = runtimeUrl;
    return createPrismaClient(runtimeUrl);
  });
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
  const { env } = await import("../src/config/env.js");
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
  const { prisma: runtime } = await import("../src/database/prisma.js");
  const { createApp } = await import("../src/app.js");
  const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
  const app = createApp(new PrismaCoreSaasService());
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const server = app.listen(0, "127.0.0.1");
  const tenantIds: string[] = [];
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      for (const tenantId of tenantIds) await cleanup(prisma, tenantId);
    } finally {
      await runtime.$disconnect();
      try {
        await role.drop();
      } finally {
        process.env.DATABASE_URL = adminUrl;
        await prisma.$disconnect();
      }
    }
  });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

  async function setup(mode?: "CLAIM" | "ASSIGN") {
    const label = randomUUID();
    const { id: tenantId } = await prisma.tenant.create({
      data: { name: "Operação de remoção 04c", slug: `m0904c-${label}`, modules: ["patios", "field_operations"] },
    });
    const inTenant = <T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) =>
      withTenantRls(prisma, tenantId, operation);
    tenantIds.push(tenantId);

    const branchId = await insertFilialSql(prisma, tenantId);
    const fixtures = await inTenant(async (tx) => {
      const tenant = { tenant_id: tenantId };
      const yard = await tx.yard.create({
        data: { ...tenant, branch_id: branchId, name: "Pátio A", address: "Rua A" },
      });
      const otherYard = await tx.yard.create({
        data: { ...tenant, branch_id: branchId, name: "Pátio B", address: "Rua B" },
      });
      const supplier = await tx.supplier.create({ data: { ...tenant, name: "Prestador" } });
      // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
      const unit = await tx.authorityUnit.create({
        data: { ...tenant, kind: "ORGAO", name: "Unidade 04c" },
      });
      const credential = await tx.authorityCredential.create({
        data: { ...tenant, authority_name: "Órgão 04c", username: label, password_hash: "synthetic", authority_unit_id: unit.id },
      });
      const vehicle = await tx.providerVehicle.create({
        data: {
          ...tenant, branch_id: branchId, yard_id: yard.id, supplier_id: supplier.id,
          plate: "TOW1A23", kind: "PLATAFORMA_HIDRAULICA",
        },
      });

      async function actor(name: string, key: Role, yardId?: string) {
        const email = `${name.toLowerCase().replaceAll(" ", "-")}-${label}@example.test`;
        const user = await tx.user.create({ data: { ...tenant, name, email } });
        const role = await tx.role.findFirstOrThrow({ where: { tenant_id: null, key } });
        await tx.userRoleAssignment.create({ data: { ...tenant, user_id: user.id, role_id: role.id } });
        await tx.userAccessScope.create({
          data: {
            ...tenant, user_id: user.id, created_by: user.id, updated_by: user.id,
            ...(yardId ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION" }),
          },
        });
        const driver = yardId ? await tx.towDriver.create({
          data: {
            ...tenant, full_name: name, supplier_id: supplier.id, branch_id: branchId, yard_id: yardId,
            user_id: user.id, usual_vehicle_id: yardId === yard.id ? vehicle.id : null,
          },
        }) : undefined;
        return { key, user, driver };
      }

      const first = await actor("Primeiro", tech, yard.id);
      const second = await actor("Segundo", tech, yard.id);
      const elsewhere = await actor("Outro pátio", tech, otherYard.id);
      const unlinked = await actor("Sem vínculo", tech);
      const dispatcher = await actor("Despachante", manager);
      await tx.supplierAccessScope.createMany({
        data: [yard, otherYard].map(({ id }) => ({
          ...tenant, supplier_id: supplier.id, scope_type: "YARD", yard_id: id,
          created_by: first.user.id, updated_by: first.user.id,
        })),
      });
      if (mode) await tx.tenantSetting.create({ data: { ...tenant, key: modeKey, value: mode } });
      return { yard, credential, first, second, elsewhere, unlinked, dispatcher };
    });

    const call = (code: string, status: "OPEN" | "RECEIVED" | "CANCELLED", linked = true) => inTenant(async (tx) => {
      const tenant = { tenant_id: tenantId };
      const yard_id = fixtures.yard.id;
      const order = linked ? await tx.workOrder.create({
        data: { ...tenant, code, title: "Remoção", yard_id, status: "open" },
      }) : null;
      const created = await tx.authorityRemovalRequest.create({
        data: {
          ...tenant, yard_id, credential_id: fixtures.credential.id, work_order_id: order?.id, status,
          ...(status === "RECEIVED" ? { received_by: fixtures.first.user.id, received_at: new Date() } : {}),
        },
      });
      return { callId: created.id, workOrderId: order?.id };
    });

    const snapshot = ({ callId, workOrderId }: Awaited<ReturnType<typeof call>>) => inTenant(async (tx) => ({
      call: await tx.authorityRemovalRequest.findUniqueOrThrow({ where: { id: callId } }),
      order: workOrderId ? await tx.workOrder.findUniqueOrThrow({ where: { id: workOrderId } }) : null,
      dispatches: workOrderId ? await tx.fieldDispatch.findMany({ where: { work_order_id: workOrderId } }) : [],
      events: workOrderId ? await tx.fieldDispatchEvent.findMany({ where: { work_order_id: workOrderId } }) : [],
      orderEvents: workOrderId ? await tx.workOrderEvent.findMany({ where: { work_order_id: workOrderId } }) : [],
    }));

    async function request(
      actor: typeof fixtures.first, route: string, body?: Record<string, unknown>,
    ) {
      const token = await signAccessToken({
        tenant_id: tenantId, user_id: actor.user.id, email: actor.user.email, roles: [actor.key],
      });
      const response = await fetch(base + route, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body && { body: JSON.stringify(body) }),
      });
      return { status: response.status, json: await response.json() };
    }

    return { ...fixtures, tenantId, inTenant, call, snapshot, request };
  }

  const a = await setup("CLAIM");
  const claimRoute = (id: string) => `/authority-removals/${id}/claim`;
  const expectation = (status: number, reason: string, result: { status: number; json: any }) => {
    assert.equal(result.status, status, JSON.stringify(result.json));
    assert.equal(result.json.error.reason, reason);
  };

  await t.test("T-19/T-20/T-22/T-040C-OS · fila, recebimento, dados do servidor e replay", async () => {
    const triage = await a.call("TRIAGEM", "OPEN", false);
    const entry = await a.call("TOMADA", "RECEIVED");
    const page = await a.request(a.first, "/authority-removals/claims");
    assert.equal(page.status, 200, JSON.stringify(page.json));
    assert.equal(page.json.pagination.total, 1);
    assert.deepEqual(page.json.data.map(({ id }: { id: string }) => id), [entry.callId]);

    const beforeTriage = await a.snapshot(triage);
    expectation(404, "authority_removal_not_found", await a.request(a.first, claimRoute(triage.callId), {}));
    assert.deepEqual(await a.snapshot(triage), beforeTriage);
    const before = await a.snapshot(entry);
    expectation(403, "driver_not_found", await a.request(a.unlinked, claimRoute(entry.callId), {}));
    assert.deepEqual(await a.snapshot(entry), before);

    const outOfRange = await a.request(a.elsewhere, "/authority-removals/claims");
    assert.equal(outOfRange.status, 200, JSON.stringify(outOfRange.json));
    assert.equal(outOfRange.json.pagination.total, 0);
    const hidden = await a.request(a.elsewhere, claimRoute(entry.callId), {});
    expectation(404, "authority_removal_not_found", hidden);
    assert.deepEqual(hidden, await a.request(a.elsewhere, claimRoute(randomUUID()), {}));
    assert.deepEqual(await a.snapshot(entry), before);

    const result = await a.request(a.first, claimRoute(entry.callId), {
      estimatedKm: 7.5, estimatedMinutes: 19, client_action_id: "test-04c-action",
      driverId: randomUUID(), towVehiclePlate: "FAK9Z99", latitude: 12.345, longitude: 23.456,
    });
    assert.equal(result.status, 200, JSON.stringify(result.json));
    const stored = await a.snapshot(entry);
    assert.equal(stored.call.status, "DISPATCHED");
    assert.equal(stored.call.received_by, before.call.received_by);
    assert.deepEqual(stored.call.received_at, before.call.received_at);
    assert.equal(stored.order?.status, "accepted");
    assert.equal(stored.order?.assigned_user_id, a.first.user.id);
    assert.equal(stored.dispatches.length, 1);
    const [dispatch] = stored.dispatches;
    assert.equal(dispatch.status, "accepted");
    assert.equal(dispatch.operator_user_id, a.first.user.id);
    assert.equal(dispatch.idempotency_key, "test-04c-action");
    assert.ok(dispatch.accepted_at);
    const acceptedAt = dispatch.accepted_at.toISOString();
    const metadata = {
      towDriverId: a.first.driver?.id, towDriverName: "Primeiro", towVehiclePlate: "TOW1A23",
      estimatedKm: 7.5, estimatedMinutes: 19,
      authorityRemovalClaimId: entry.callId, authorityRemovalClaimAcceptedAt: acceptedAt,
    };
    assert.deepEqual(dispatch.metadata, metadata);
    assert.equal(stored.events.length, 1);
    assert.equal(stored.events[0].event_type, "field_dispatch_created");
    assert.deepEqual(stored.events[0].metadata, metadata);
    assert.deepEqual(stored.orderEvents.map(({ from_status, to_status }) => `${from_status}:${to_status}`).sort(),
      ["assigned:accepted", "open:assigned"]);
    assert.deepEqual(result.json.data, { ...entry, dispatchId: dispatch.id, acceptedAt, kind: "accepted" });
    const replay = await a.request(a.first, claimRoute(entry.callId), {});
    assert.deepEqual(replay, { status: 200, json: { data: { ...result.json.data, kind: "already_applied" } } });
    assert.deepEqual(await a.snapshot(entry), stored);
  });

  await t.test("T-21 · duas tomadas autorizadas, uma confirmação e uma recusa", async () => {
    const entry = await a.call("CONCORRENTE", "OPEN");
    const attempts = await Promise.all([a.first, a.second].map((actor) => a.request(actor, claimRoute(entry.callId), {})));
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409], JSON.stringify(attempts));
    const winner = attempts[0].status === 200 ? a.first : a.second;
    const rejected = attempts.find(({ status }) => status === 409)!;
    expectation(409, "call_already_taken", rejected);
    assert.equal(rejected.json.error.operatorName, winner.user.name);
    const stored = await a.snapshot(entry);
    assert.equal(stored.call.status, "DISPATCHED");
    assert.equal(stored.order?.status, "accepted");
    assert.deepEqual(stored.dispatches.map(({ operator_user_id }) => operator_user_id), [winner.user.id]);
    assert.equal(stored.events.length, 1);
    assert.equal(stored.orderEvents.length, 2);
  });

  await t.test("T-21 · conflito do identificador reverte a escrita do chamado", async () => {
    const entry = await a.call("ROLLBACK", "OPEN");
    const before = await a.snapshot(entry);
    expectation(409, "client_action_already_used", await a.request(a.first, claimRoute(entry.callId), {
      client_action_id: "test-04c-action",
    }));
    assert.deepEqual(await a.snapshot(entry), before);
  });

  await t.test("T-23 · tomada e atribuição concorrem pela mesma OS", async () => {
    const entry = await a.call("CRUZAMENTO", "OPEN");
    const requests = await Promise.all([
      a.request(a.first, claimRoute(entry.callId), {}),
      a.request(a.dispatcher, "/operations/dispatches", {
        workOrderId: entry.workOrderId, operatorUserId: a.second.user.id, status: "assigned",
      }),
    ]);
    const [claim, assign] = requests;
    assert.ok(
      (claim.status === 200 && assign.status === 409) || (claim.status === 409 && assign.status === 201),
      JSON.stringify(requests),
    );
    const stored = await a.snapshot(entry);
    assert.equal(stored.call.status, "DISPATCHED");
    assert.equal(stored.order?.status, claim.status === 200 ? "accepted" : "assigned");
    assert.deepEqual(stored.dispatches.map(({ operator_user_id }) => operator_user_id),
      [claim.status === 200 ? a.first.user.id : a.second.user.id]);
    assert.equal(stored.events.length, 1);
    assert.equal(stored.orderEvents.length, claim.status === 200 ? 2 : 1);
  });

  await t.test("G-1 · despacho ativo recusa atribuição e preserva a OS e a vistoria", async () => {
    const entry = await a.call("CONFLITO-DESPACHO", "OPEN");
    const workOrderId = entry.workOrderId;
    assert.ok(workOrderId);
    const claimed = await a.request(a.first, claimRoute(entry.callId), {});
    assert.equal(claimed.status, 200, JSON.stringify(claimed.json));

    const link = await a.inTenant(async (tx) => {
      const template = await tx.checklistTemplate.create({
        data: {
          tenant_id: a.tenantId, name: "Vistoria G-1", type: "towing_collection",
          status: "published", published_at: new Date(), schema: {},
        },
      });
      await tx.workOrder.update({ where: { id: workOrderId }, data: { checklist_id: template.id } });
      return tx.workOrderChecklist.create({
        data: {
          tenant_id: a.tenantId, work_order_id: workOrderId, checklist_id: template.id, checklist_source: "manual",
        },
      });
    });
    const before = await a.snapshot(entry);
    assert.ok(before.order);
    assert.equal(before.order.updated_by, a.first.user.id);
    assert.equal(before.order.checklist_snapshot, null);
    assert.equal(link.checklist_snapshot, null);

    expectation(409, "active_dispatch_exists", await a.request(a.dispatcher, "/operations/dispatches", {
      workOrderId, operatorUserId: a.first.user.id, status: "assigned",
    }));
    assert.deepEqual(await a.snapshot(entry), before);
    await a.inTenant(async (tx) => {
      assert.deepEqual(await tx.workOrderChecklist.findUniqueOrThrow({ where: { id: link.id } }), link);
      assert.equal(await tx.checklistRun.count({ where: { related_entity_type: "work_order", related_entity_id: workOrderId } }), 0);
    });
  });

  await t.test("T-24 · configuração por organização e atribuição no modo ASSIGN", async () => {
    const b = await setup("ASSIGN");
    const c = await setup();
    for (const org of [b, c]) {
      const entry = await org.call("ATRIBUICAO", "RECEIVED");
      const before = await org.snapshot(entry);
      expectation(409, "assignment_mode_assign", await org.request(org.first, claimRoute(entry.callId), {}));
      assert.deepEqual(await org.snapshot(entry), before);
      const assigned = await org.request(org.dispatcher, "/operations/dispatches", {
        workOrderId: entry.workOrderId, operatorUserId: org.first.user.id, status: "assigned",
      });
      assert.equal(assigned.status, 201, JSON.stringify(assigned.json));
      const stored = await org.snapshot(entry);
      assert.equal(stored.call.status, "DISPATCHED");
      assert.equal(stored.order?.status, "assigned");
      assert.equal(stored.dispatches.length, 1);
    }
    const entry = await a.call("MODO-CLAIM", "OPEN");
    const accepted = await a.request(a.first, claimRoute(entry.callId), {});
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    assert.equal((await a.snapshot(entry)).call.status, "DISPATCHED");
  });

  await t.test("A-20 / CA-040C-P · cada organização lista e toma apenas os seus chamados", async () => {
    const other = await setup("CLAIM");
    const entry = await a.call("A20-ORIGEM", "RECEIVED");
    const own = await other.call("A20-PROPRIO", "RECEIVED");
    const before = await a.snapshot(entry);
    const listing = await other.request(other.first, "/authority-removals/claims");
    assert.equal(listing.status, 200);
    assert.deepEqual(listing.json.data.map(({ id }: { id: string }) => id), [own.callId]);
    const denied = await other.request(other.first, claimRoute(entry.callId), {});
    expectation(404, "authority_removal_not_found", denied);
    assert.deepEqual(denied, await other.request(other.first, claimRoute(randomUUID()), {}));
    assert.deepEqual(await a.snapshot(entry), before);
    assert.equal((await other.request(other.first, claimRoute(own.callId), {})).status, 200);
  });

  await t.test("T-26c · chamado cancelado recusa tomada e mantém o banco intacto", async () => {
    const entry = await a.call("CANCELADO", "CANCELLED");
    const before = await a.snapshot(entry);
    expectation(409, "call_cancelled", await a.request(a.first, claimRoute(entry.callId), {}));
    assert.deepEqual(await a.snapshot(entry), before);
  });

  await t.test("T-040C-OSb / emenda 28/12 · OPEN sem OS fica na triagem; OPEN e RECEIVED com OS vão juntos para tomada", async () => {
    const d = await setup("CLAIM");
    const triageOnly = await d.call("EMENDA-TRIAGEM", "OPEN", false);
    const openWithOs = await d.call("EMENDA-OPEN-OS", "OPEN", true);
    const receivedWithOs = await d.call("EMENDA-RECEIVED-OS", "RECEIVED", true);

    const triageQueue = await d.request(d.dispatcher, "/authority-removals?status=OPEN");
    assert.equal(triageQueue.status, 200, JSON.stringify(triageQueue.json));
    const triageIds = triageQueue.json.data.map(({ id }: { id: string }) => id);
    assert.ok(triageIds.includes(triageOnly.callId), "OPEN sem OS deve permanecer visível na fila de triagem");

    const claimQueue = await d.request(d.first, "/authority-removals/claims");
    assert.equal(claimQueue.status, 200, JSON.stringify(claimQueue.json));
    assert.equal(claimQueue.json.pagination.total, 2);
    assert.deepEqual(
      claimQueue.json.data.map(({ id }: { id: string }) => id).sort(),
      [openWithOs.callId, receivedWithOs.callId].sort(),
    );

    const triageBefore = await d.snapshot(triageOnly);
    expectation(404, "authority_removal_not_found", await d.request(d.first, claimRoute(triageOnly.callId), {}));
    assert.deepEqual(await d.snapshot(triageOnly), triageBefore);

    const claimedOpen = await d.request(d.first, claimRoute(openWithOs.callId), {});
    assert.equal(claimedOpen.status, 200, JSON.stringify(claimedOpen.json));
    assert.equal(claimedOpen.json.data.kind, "accepted");
    assert.equal(claimedOpen.json.data.workOrderId, openWithOs.workOrderId);

    const claimedReceived = await d.request(d.first, claimRoute(receivedWithOs.callId), {});
    assert.equal(claimedReceived.status, 200, JSON.stringify(claimedReceived.json));
    assert.equal(claimedReceived.json.data.kind, "accepted");
    assert.equal(claimedReceived.json.data.workOrderId, receivedWithOs.workOrderId);
  });
});

async function cleanup(prisma: PrismaClient, tenantId: string): Promise<void> {
  await withTenantRls(prisma, tenantId, async (tx) => {
    const where = { tenant_id: tenantId };
    await tx.authorityRemovalRequest.deleteMany({ where });
    await tx.fieldDispatchEvent.deleteMany({ where });
    await tx.fieldDispatch.deleteMany({ where });
    await tx.workOrderEvent.deleteMany({ where });
    await tx.workOrderAssignment.deleteMany({ where });
    await tx.checklistRun.deleteMany({ where });
    await tx.workOrderChecklist.deleteMany({ where });
    await tx.workOrder.deleteMany({ where });
    await tx.checklistTemplate.deleteMany({ where });
    await tx.auditLog.deleteMany({ where });
    await tx.tenantSetting.deleteMany({ where });
    await tx.towDriver.deleteMany({ where });
    await tx.providerVehicle.deleteMany({ where });
    await tx.supplierAccessScope.deleteMany({ where });
    await tx.supplier.deleteMany({ where });
    await tx.userAccessScope.deleteMany({ where });
    await tx.userRoleAssignment.deleteMany({ where });
    await tx.authorityCredential.deleteMany({ where });
    await tx.authorityUnit.deleteMany({ where });
    await tx.yard.deleteMany({ where });
    await tx.branch.deleteMany({ where });
    await tx.user.deleteMany({ where });
  });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

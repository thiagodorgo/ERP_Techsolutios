import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";
process.env.JWT_SECRET ??= "recf05b-local-fixture-only";

test("T-F05b-DB: lista usa o alcance persistido e a inclusão relê a concessão antes de gravar", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatória");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const client = createPrismaClient(connectionString);
  (globalThis as { prisma?: typeof client }).prisma = client;
  t.after(() => client.$disconnect());
  const { withTenantRls } = await import("../src/database/rls.js");
  const { RlsYardBranchReader } = await import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { createPrismaAuctionEligibilityPorts } = await import("../src/modules/auction/auction-eligibility-prisma.ports.js");
  const { AuctionEventService } = await import("../src/modules/auction/auction.service.js");
  const { default: express } = await import("express");
  const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");

  const slug = `recf05b-${randomUUID()}`;
  const email = `${slug}@test.invalid`;
  const permissions = await Promise.all(["auction:manage", "impound:read", "charging:project"].map((key) => ensurePermission(client, key)));
  const { id: tenantId } = await client.tenant.create({ data: { name: "Leilão de teste", slug, modules: ["patios"] } });
  t.after(async () => {
    const cleanup = createPrismaClient(connectionString);
    try {
      await withTenantRls(cleanup, tenantId, async (tx) => {
        await tx.auctionLot.deleteMany({ where: { tenant_id: tenantId } });
        await tx.auctionEvent.deleteMany({ where: { tenant_id: tenantId } });
        await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
        await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
        await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
        await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
        await tx.role.deleteMany({ where: { tenant_id: tenantId } });
        await tx.user.deleteMany({ where: { tenant_id: tenantId } });
        await tx.tenant.delete({ where: { id: tenantId } });
      });
    } finally {
      await cleanup.$disconnect();
    }
  });
  const { userId, own, foreign, eligible, scopeId, eventId, globalEventId } = await withTenantRls(client, tenantId, async (tx) => {
    const user = await tx.user.create({ data: { tenant_id: tenantId, name: "Operador", email, status: "active" } });
    const role = await tx.role.create({ data: { tenant_id: tenantId, key: "tenant_admin", name: "Administrador", scope: "TENANT" } });
    await tx.rolePermission.createMany({ data: permissions.map(({ id }) => ({ role_id: role.id, permission_id: id })) });
    await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
    const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial A", code: "A" } });
    const otherBranch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial B", code: "B" } });
    const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio A", address: "Endereço A" } });
    const otherYard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: otherBranch.id, name: "Pátio B", address: "Endereço B" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const seedProcess = (processYard: typeof yard, processBranch: string) => tx.impoundProcess.create({ data: {
      tenant_id: tenantId, yard_id: processYard.id, branch_id: processBranch, profile_id: profile.id,
      origin_authority: "Autoridade", status: "ACTIVE_CUSTODY", entered_at: new Date(Date.now() - 90 * 86_400_000),
      vehicle_unidentified: true, unidentified_reason: "Identificação pendente",
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const own = await seedProcess(yard, branch.id);
    const foreign = await seedProcess(otherYard, otherBranch.id);
    const scope = await tx.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: user.id, scope_type: "BRANCH", branch_id: branch.id,
      created_by: user.id, updated_by: user.id,
    } });
    const eligible = {
      processId: own.id, yardId: yard.id, authorityId: profile.id, branchId: branch.id,
      enteredAt: own.entered_at, ownerArAt: own.entered_at ?? undefined, auctionEligibleDay: 60, plate: null, vehicleLabel: null,
      timezone: yard.timezone, restrictionAlerts: [], notificationTrailComplete: true, chainOk: true, hasActiveRelease: false,
    };
    const event = await tx.auctionEvent.create({ data: {
      tenant_id: tenantId, branch_id: branch.id, name: "Leilão", classification: "CONSERVED",
      auction_on: new Date(new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)),
      client_action_id: randomUUID(), created_by: user.id, updated_by: user.id,
    } });
    const globalEvent = await tx.auctionEvent.create({ data: {
      tenant_id: tenantId, name: "Leilão geral", classification: "CONSERVED",
      auction_on: event.auction_on, client_action_id: randomUUID(), created_by: user.id, updated_by: user.id,
    } });
    return { userId: user.id, own, foreign, eligible, scopeId: scope.id, eventId: event.id, globalEventId: globalEvent.id };
  });
  const actor = { tenantId, userId, roles: [], permissions: ["charging:project"] };
  const repository = new RlsPrismaAuctionEventRepository(client);
  const scopes = new RlsUserAccessScopeRepository(client);
  const yards = new RlsYardBranchReader(client);
  const { candidates } = await createPrismaAuctionEligibilityPorts();
  const balanceReads: string[] = [];
  const service = new AuctionEventService(repository, scopes, candidates, async (_tenant, processId, asOf) => {
    balanceReads.push(processId);
    return { projectionBalance: "20.00", asOf, asOfSource: "requested" };
  }, yards);
  const list = (process_id: string) => service.listEligible(actor, eventId, { process_id, offset: 0, limit: 1 });
  await t.test("T-F05-DB/write: gravação relê a filial depois da conferência do serviço", async () => {
    const before = (await repository.get(tenantId, eventId))!;
    const originalBranch = before.branchId!;
    const otherBranch = foreign.branch_id!;
    await withTenantRls(client, tenantId, (tx) => tx.userAccessScope.update({
      where: { id: scopeId }, data: { branch_id: otherBranch },
    }));
    try {
      const fields = {
        branchId: originalBranch, name: "Mudança", auctionOn: before.auctionOn,
        edictOn: before.edictOn, classification: before.classification,
        legacyClassificationLabel: before.legacyClassificationLabel,
      };
      await assert.rejects(repository.create(tenantId, userId, randomUUID(), fields, true), {
        statusCode: 403, reason: "branch_scope_forbidden",
      });
      await assert.rejects(repository.update(tenantId, eventId, userId, before.version, fields, null, true), {
        statusCode: 404, reason: "event_not_found",
      });
      await assert.rejects(repository.cancel(tenantId, eventId, userId, before.version, "Cancelamento de teste", true), {
        statusCode: 404, reason: "event_not_found",
      });
      assert.deepEqual(await repository.get(tenantId, eventId), before);
      assert.deepEqual(await repository.changes(tenantId, eventId), []);
    } finally {
      await withTenantRls(client, tenantId, (tx) => tx.userAccessScope.update({
        where: { id: scopeId }, data: { branch_id: originalBranch },
      }));
    }
  });
  assert.deepEqual((await list(own.id)).items.map((item) => item.process_id), [own.id]);
  assert.equal((await list(foreign.id)).total, 0);
  await assert.rejects(service.addLots(actor, eventId, { process_ids: [own.id, foreign.id] }), {
    statusCode: 404, reason: "process_not_found", message: "Custody process was not found.",
  });
  assert.equal((await repository.listLots(tenantId, eventId, 0, 10)).total, 0);

  const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email, roles: ["tenant_admin"] });
  const setScope = (scope: { scope_type: "YARD" | "BRANCH" | "ORGANIZATION"; branch_id: string | null; yard_id: string | null }) =>
    withTenantRls(client, tenantId, (tx) => tx.userAccessScope.updateMany({
      where: { tenant_id: tenantId, id: scopeId },
      data: scope,
    }));
  await setScope({ scope_type: "YARD", branch_id: null, yard_id: own.yard_id });
  balanceReads.length = 0;
  const restricted = await list(own.id);
  assert.equal(restricted.total, 1);
  assert.deepEqual(restricted.items.map((item) => [item.process_id, item.balance]), [[own.id, "20.00"]]);
  const hidden = await list(foreign.id);
  assert.equal(hidden.total, 0);
  assert.deepEqual(hidden.items, []);
  assert.deepEqual(balanceReads, [own.id]);

  const [{ createApp }, { createCoreSaasService }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/core-saas-runtime.js"),
  ]);
  const fullApp = createApp(await createCoreSaasService());
  const fullServer = fullApp.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => fullServer.once("listening", resolve).once("error", reject));
    const { port } = fullServer.address() as AddressInfo;
    const request = async (event: string, path: string, body?: object) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/auction-events/${event}/${path}`, {
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    };
    const ownPage = await request(globalEventId, `eligible?process_id=${own.id}`);
    assert.equal(ownPage.status, 200, JSON.stringify(ownPage.body));
    assert.equal(ownPage.body.total, 1);
    const otherPage = await request(globalEventId, `eligible?process_id=${foreign.id}`);
    assert.equal(otherPage.status, 200, JSON.stringify(otherPage.body));
    assert.equal(otherPage.body.total, 0);
    const mixed = await request(eventId, "lots", { process_ids: [own.id, foreign.id] });
    assert.equal(mixed.status, 404, JSON.stringify(mixed.body));
    assert.equal(mixed.body.error.reason, "process_not_found");
    assert.equal((await repository.listLots(tenantId, eventId, 0, 10)).total, 0);

    await setScope({ scope_type: "ORGANIZATION", branch_id: null, yard_id: null });
    for (const processId of [own.id, foreign.id]) {
      const response = await request(globalEventId, `eligible?process_id=${processId}`);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.total, 1);
      assert.deepEqual(response.body.items.map((item: { process_id: string }) => item.process_id), [processId]);
    }
    const missing = await request(eventId, "lots", { process_id: randomUUID() });
    assert.equal(missing.status, 404, JSON.stringify(missing.body));
    assert.equal(missing.body.error.reason, "process_not_found");
  } finally {
    await new Promise<void>((resolve, reject) => fullServer.close((error) => error ? reject(error) : resolve()));
  }
  await setScope({ scope_type: "BRANCH", branch_id: eligible.branchId, yard_id: null });

  let snapshots = 0;
  const revoking = new AuctionEventService(repository, scopes, async () => [eligible], async (_tenant, _process, asOf) => {
    snapshots += 1;
    await withTenantRls(client, tenantId, (tx) => tx.userAccessScope.updateMany({
      where: { tenant_id: tenantId, id: scopeId },
      data: { scope_type: "YARD", branch_id: null, yard_id: foreign.yard_id },
    }));
    return { projectionBalance: "20.00", asOf, asOfSource: "requested" };
  }, yards);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createAuctionRouter(undefined, undefined, async () => revoking));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/auction-events/${eventId}/lots`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/patios/leiloes" },
      body: JSON.stringify({ classification: "CONSERVED", process_ids: [own.id] }),
    });
    const body = await response.json();
    assert.equal(response.status, 404, JSON.stringify(body));
    assert.deepEqual(body, { error: {
      code: "AUCTION_PROCESS_NOT_FOUND", reason: "process_not_found", message: "Custody process was not found.",
    } });
    assert.equal(snapshots, 1);
    assert.equal((await repository.listLots(tenantId, eventId, 0, 10)).total, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }

  await setScope({ scope_type: "BRANCH", branch_id: eligible.branchId, yard_id: null });
  const writing = new AuctionEventService(repository, scopes, async () => [eligible], async (_tenant, _process, asOf) => ({
    projectionBalance: "20.00", asOf, asOfSource: "requested",
  }), yards);
  const included = await writing.addLot(actor, eventId, { classification: "CONSERVED", process_id: own.id });
  assert.equal(included.created, true);
  assert.equal(included.lot.processId, own.id);
  assert.equal(included.lot.balanceSnapshot, "20.00");
  await assert.rejects(writing.addLots(actor, eventId, { process_ids: [own.id, foreign.id] }), {
    statusCode: 404, reason: "process_not_found",
  });
  assert.deepEqual((await repository.listLots(tenantId, eventId, 0, 10)).items.map(({ lot }) => lot.processId), [own.id]);
});

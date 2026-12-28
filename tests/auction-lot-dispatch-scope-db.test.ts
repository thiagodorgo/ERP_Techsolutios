import { scopeFromPersistedRows } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import {
  cleanupIdentityFixture,
  closeServer,
  createOrgWithUser,
  getBaseUrl,
  requestJson,
} from "./helpers/auth-identity-fixture.js";

test("sessão com pátio prepara lote para leiloeiro visível e mantém o histórico", async () => {
  const connection = process.env.DATABASE_URL;
  assert.ok(connection);
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.LOG_LEVEL = "silent";
  const db = createPrismaClient(connection);
  const [{ createApp }, { PrismaCoreSaasService }, { prisma }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/database/prisma.js"),
  ]);
  const { getAccountSecurityRootSecret } = await import("../src/config/env.js");
  const { createTotpSecret, encryptTotpSecret, generateTotp } = await import("../src/modules/auth/services/account-security.crypto.js");
  const server = createApp(new PrismaCoreSaasService()).listen(0, "127.0.0.1");
  let tenantId: string | undefined;
  try {
    const baseUrl = await getBaseUrl(server);
    const tag = randomUUID();
    const org = await createOrgWithUser(db, {
      name: "Envio de lote",
      slug: tag,
      email: `${tag}@test.invalid`,
      password: "SenhaFixture123!",
      roleKey: "tenant_admin",
    });
    tenantId = org.tenantId;
    await db.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
    for (const key of ["auction:send_lot", "impound:read"]) {
      const permission = await db.permission.upsert({
        where: { key },
        create: { key, description: key },
        update: {},
      });
      await db.rolePermission.create({ data: { role_id: org.roleId, permission_id: permission.id } });
    }
    const branchA = await db.branch.create({ data: { tenant_id: tenantId, code: "A", name: "Filial A" } });
    const branchB = await db.branch.create({ data: { tenant_id: tenantId, code: "B", name: "Filial B" } });
    const yard = await db.yard.create({
      data: { tenant_id: tenantId, branch_id: branchA.id, name: "Pátio", address: "Rua do teste" },
    });
    const actor = { tenant_id: tenantId, user_id: org.userId, created_by: org.userId, updated_by: org.userId };
    await db.userAccessScope.createMany({ data: [
      { ...actor, scope_type: "BRANCH", branch_id: branchA.id },
      { ...actor, scope_type: "YARD", yard_id: yard.id },
    ] });
    const event = await db.auctionEvent.create({ data: {
      tenant_id: tenantId, branch_id: branchA.id, name: "Leilão", auction_on: new Date(),
      status: "DRAFT", version: 1, client_action_id: randomUUID(), created_by: org.userId, updated_by: org.userId,
    } });
    const profile = await db.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil do leilão", scope: "PUBLIC_AGREEMENT",
    } });
    const process = await db.impoundProcess.create({ data: {
      tenant_id: tenantId, yard_id: yard.id, profile_id: profile.id, origin_authority: "Autoridade",
      status: "ACTIVE_CUSTODY", entered_at: new Date(), vehicle_plate: "ABC1D23",
      vehicle_model: "Modelo", vehicle_color: "Cinza", owner_name: "Proprietário do teste",
      regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
      regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
      regime_auction_edict_business_days: profile.auction_edict_business_days,
      regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
    } });
    const lot = await db.auctionLot.create({ data: {
      tenant_id: tenantId, event_id: event.id, process_id: process.id,
      created_by: org.userId, updated_by: org.userId,
    } });
    const makeAuctioneer = (branchId: string | null, email: string) => db.officialAuctioneer.create({ data: {
      tenant_id: org.tenantId, branch_id: branchId, name: "Leiloeiro", email, created_by: org.userId, updated_by: org.userId,
    } });
    const local = await makeAuctioneer(branchA.id, "local@test.invalid");
    const general = await makeAuctioneer(null, "general@test.invalid");
    const other = await makeAuctioneer(branchB.id, "other@test.invalid");

    const secret = createTotpSecret();
    const encrypted = encryptTotpSecret(secret, getAccountSecurityRootSecret());
    await db.mfaEnrollment.create({ data: {
      tenant_id: tenantId, user_id: org.userId, status: "active", verified_at: new Date(),
      encrypted_secret: encrypted.encrypted, secret_iv: encrypted.iv, secret_auth_tag: encrypted.authTag,
    } });
    const login = await requestJson(baseUrl, "/api/v1/auth/login", {
      method: "POST",
      body: { tenantId, email: org.email, password: org.password },
    });
    assert.equal(login.status, 401, login.body.error?.reason);
    assert.equal(login.body.error?.code, "MFA_REQUIRED");
    assert.ok(login.body.error && "challenge_token" in login.body.error);
    const challengeToken = login.body.error.challenge_token;
    assert.ok(typeof challengeToken === "string" && challengeToken.length > 0);
    const verified = await requestJson(baseUrl, "/api/v1/auth/mfa/verify", {
      method: "POST",
      body: { challengeToken, code: generateTotp(secret).code },
    });
    assert.equal(verified.status, 200, verified.body.error?.reason);
    const { access_token: token } = verified.body.data as { access_token: string };
    assert.ok(token);
    const headers = { authorization: `Bearer ${token}` };
    const path = `/api/v1/auction-events/${event.id}/lot-dispatches`;
    const create = (id: string) => requestJson(baseUrl, path, {
      method: "POST", headers, body: { auctioneer_id: id },
    });
    const missing = await create(randomUUID());
    const invisible = await create(other.id);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error?.reason, "auctioneer_not_found");
    assert.deepEqual(invisible, missing);

    const first = await create(local.id);
    assert.equal(first.status, 201, JSON.stringify(first.body.error));
    // Um envio encerrado por falha segue no histórico e permite outro envio.
    await db.auctionLotDispatch.updateMany({
      where: { tenant_id: tenantId, event_id: event.id, auctioneer_id: local.id },
      data: { status: "FAILED" },
    });
    assert.equal((await create(general.id)).status, 201);
    await db.officialAuctioneer.update({ where: { id: local.id }, data: { branch_id: branchB.id } });
    assert.deepEqual(await create(local.id), missing);

    const active = await db.auctionLotDispatch.findFirstOrThrow({
      where: { tenant_id: tenantId, event_id: event.id, auctioneer_id: general.id },
    });
    const sent = await db.auctionLotDispatch.update({
      where: { id: active.id }, data: { status: "SENT", artifact_ref: "original.zip" },
    });
    await db.auctionLot.update({
      where: { id: lot.id },
      data: { withdrawn_at: new Date(), withdrawn_by: org.userId, withdraw_reason: "Retirado" },
    });
    const outboxWhere = { tenant_id: tenantId };
    const beforeOutbox = await db.auctionLotDispatchOutbox.count({ where: outboxWhere });
    const failedReplacement = await create(general.id);
    assert.equal(failedReplacement.status, 409);
    assert.equal(failedReplacement.body.error?.reason, "lot_without_vehicles");
    assert.deepEqual(await db.auctionLotDispatch.findUniqueOrThrow({ where: { id: active.id } }), sent);
    assert.equal(await db.auctionLotDispatchOutbox.count({ where: outboxWhere }), beforeOutbox);

    const { PrismaAuctionLotDispatchRepository } = await import("../src/modules/auction/auction-lot-dispatch-prisma.repository.js");
    const repository = new PrismaAuctionLotDispatchRepository(db);
    for (const { change, expected } of [
      { change: { branch_id: branchB.id }, expected: { statusCode: 404, reason: "auctioneer_not_found" } },
      { change: { status: "INACTIVE" }, expected: { statusCode: 422, reason: "auctioneer_inactive" } },
    ]) {
      const candidate = await makeAuctioneer(branchA.id, "candidate@test.invalid");
      const snapshot = await repository.findAuctioneer(tenantId, candidate.id);
      assert.ok(snapshot?.email);
      await db.officialAuctioneer.update({ where: { id: candidate.id }, data: change });
      await assert.rejects(repository.createDispatch({
        scope: scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]),
        tenantId, branchId: branchA.id, eventId: event.id, auctioneerId: candidate.id,
        auctioneerSnapshot: snapshot, recipientEmail: snapshot.email, actorId: org.userId,
      }), expected);
      if (change.status === "INACTIVE") {
        const inactive = await create(candidate.id);
        assert.equal(inactive.status, 422);
        assert.equal(inactive.body.error?.reason, "auctioneer_inactive");
      }
    }

    const list = await requestJson(baseUrl, path, { headers });
    assert.equal(list.status, 200, JSON.stringify(list.body.error));
    const { items } = list.body as { items: { auctioneerId: string; recipientEmail: string }[] };
    assert.deepEqual(items.map((item) => [item.auctioneerId, item.recipientEmail]).sort(), [
      [local.id, local.email], [general.id, general.email],
    ].sort());
  } finally {
    try {
      await closeServer(server);
      if (tenantId) {
        await db.auctionLotDispatchOutbox.deleteMany({ where: { tenant_id: tenantId } });
        await db.auctionLotDispatchItem.deleteMany({ where: { tenant_id: tenantId } });
        await db.auctionLotDispatch.deleteMany({ where: { tenant_id: tenantId } });
        await db.auctionLot.deleteMany({ where: { tenant_id: tenantId } });
        await db.auctionEvent.deleteMany({ where: { tenant_id: tenantId } });
        await db.officialAuctioneer.deleteMany({ where: { tenant_id: tenantId } });
        await db.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
        await db.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await db.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await db.yard.deleteMany({ where: { tenant_id: tenantId } });
        await db.branch.deleteMany({ where: { tenant_id: tenantId } });
        await db.rolePermission.deleteMany({ where: { role: { tenant_id: tenantId } } });
        await cleanupIdentityFixture(db, [tenantId]);
      }
    } finally {
      await Promise.all([db.$disconnect(), prisma.$disconnect()]);
    }
  }
});

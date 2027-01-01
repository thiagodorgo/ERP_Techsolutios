import "./helpers/forcar-prisma.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaPurchaseQuoteRepository } from "../src/modules/purchase-quotes/purchase-quote-prisma.repository.js";
import { createPublicPurchaseQuoteShareRouter, createPurchaseQuoteRouter } from "../src/modules/purchase-quotes/purchase-quote.routes.js";
import { PurchaseQuoteService } from "../src/modules/purchase-quotes/purchase-quote.service.js";
import type { PurchaseQuoteActorContext } from "../src/modules/purchase-quotes/purchase-quote.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

test("T-REVOGACAO-COTACAO-DB [CA-07] revogação persiste, impede consumo e deixa trilha sem credencial", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "T-REVOGACAO-COTACAO-DB exige DATABASE_URL com as migrações aplicadas");
  const admin = createPrismaClient(connectionString);
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let tenantId: string | undefined;
  t.after(async () => {
    try {
      if (tenantId) {
        const where = { tenant_id: tenantId };
        await admin.$transaction([
          admin.purchaseQuote.deleteMany({ where }),
          admin.supplier.deleteMany({ where }),
          admin.userAccessScope.deleteMany({ where }),
          admin.user.deleteMany({ where }),
          admin.yard.deleteMany({ where }),
          admin.branch.deleteMany({ where }),
          admin.tenant.delete({ where: { id: tenantId } }),
        ]);
      }
    } finally {
      try {
        await role?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  });

  const suffix = randomUUID();
  const tenant = await admin.tenant.create({ data: { name: "Frota sintética", slug: `cotacao-${suffix}` } });
  tenantId = tenant.id;
  const scope = { tenant_id: tenant.id };
  const user = await admin.user.create({
    data: { ...scope, name: "Gestor sintético", email: `cotacao-${suffix}@example.invalid` },
  });
  const branch = await admin.branch.create({ data: { ...scope, name: "Filial sintética", code: "F-COT" } });
  const yard = await admin.yard.create({
    data: { ...scope, branch_id: branch.id, name: "Pátio sintético", address: "Endereço sintético" },
  });
  const supplier = await admin.supplier.create({
    data: { ...scope, name: "Fornecedor sintético" },
    select: { id: true, name: true },
  });
  await admin.userAccessScope.create({
    data: { ...scope, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
  });
  role = await createEphemeralRole(admin, connectionString);
  const client = role.client;
  const actor: PurchaseQuoteActorContext = {
    tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: ["purchase_quotes:share", "screen:fleet.purchase-quotes"],
  };
  const makeService = () => new PurchaseQuoteService(new RlsPrismaPurchaseQuoteRepository(client), {
    accessScopes: new RlsUserAccessScopeRepository(client),
    resolveSupplier: async (_actor, id) => id === supplier.id ? supplier : null,
    resolveCostsVisible: async () => true,
    resolveApprovals: async () => { throw new Error("A fixture não envia cotações para aprovação"); },
  });
  const service = makeService();
  const createQuote = (title: string) => service.create(actor, {
    supplier_id: supplier.id,
    yard_id: yard.id,
    title,
    items: [{ description: "Filtro", part_number: "F1", quantity: "2", unit_value: "10.00" }],
  });
  const revoked = await createQuote("Cotação revogada");
  const active = await createQuote("Cotação ativa");
  const revokedLink = await service.share(actor, revoked.id);
  const activeLink = await service.share(actor, active.id);
  const readState = (id: string) => admin.purchaseQuote.findUniqueOrThrow({
    where: { id, ...scope },
    select: { share_revoked_at: true, share_token_used_at: true },
  });
  const tokenHash = createHash("sha256").update(revokedLink.token).digest("hex");
  const readRevokedAudit = async () => {
    const audit = await admin.purchaseQuoteShareAccess.findMany({
      where: { ...scope, purchase_quote_id: revoked.id },
    });
    const trail = JSON.stringify(audit);
    assert.equal(trail.includes(revokedLink.token) || trail.includes(tokenHash), false, "a trilha contém credencial do link");
    return audit;
  };

  assert.deepEqual(await readState(revoked.id), { share_revoked_at: null, share_token_used_at: null });
  const beforeRevocation = Date.now();
  await service.revokeShare(actor, revoked.id);
  const afterRevocation = Date.now();

  const persisted = await readState(revoked.id);
  assert.ok(persisted.share_revoked_at, "share_revoked_at ficou nulo após a revogação");
  const revokedAt = persisted.share_revoked_at.getTime();
  assert.ok(revokedAt >= beforeRevocation && revokedAt <= afterRevocation, "data gravada fora da chamada de revogação");
  assert.equal(persisted.share_token_used_at, null);
  const revocationEvents = await readRevokedAudit();
  assert.equal(revocationEvents.length, 1);
  const revocation = revocationEvents[0]!;
  assert.deepEqual(
    { opened_at: revocation.opened_at, consumed: revocation.consumed, remote_hash: revocation.remote_hash },
    { opened_at: persisted.share_revoked_at, consumed: false, remote_hash: null },
  );

  const reopenedService = makeService();
  const app = express();
  app.use("/shared", createPublicPurchaseQuoteShareRouter(async () => reopenedService));
  app.use(attachAuthenticatedActor());
  let canShare = true;
  app.use("/api/v1", createPurchaseQuoteRouter({
    resolveService: async () => reopenedService,
    resolveAuthorization: async () => ({
      source: "persistent_rbac",
      roles: ["manager"],
      permissions: canShare ? ["purchase_quotes:read", "purchase_quotes:share", "screen:fleet.purchase-quotes"] : ["purchase_quotes:read", "screen:fleet.purchase-quotes"],
    }),
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/shared`;

  const unknown = await fetch(`${base}/${randomUUID()}`);
  const unavailable = await fetch(`${base}/${revokedLink.token}`);
  assert.equal(unknown.status, 404);
  assert.equal(unavailable.status, 404);
  const unknownBody: unknown = await unknown.json();
  assert.deepEqual(unknownBody, {
    error: { code: "PURCHASE_QUOTE_SHARE_NOT_FOUND", reason: "not_found", message: "Link de cotação não encontrado." },
  });
  assert.deepEqual(await unavailable.json(), unknownBody);

  const available = await fetch(`${base}/${activeLink.token}`);
  assert.equal(available.status, 200);
  assert.deepEqual(await available.json(), {
    data: {
      supplier: supplier.name,
      title: active.title,
      total: "20.00",
      items: [{ description: "Filtro", partNumber: "F1", quantity: "2.000", unitValue: "10.00" }],
    },
  });
  const activeState = await readState(active.id);
  assert.equal(activeState.share_revoked_at, null);
  assert.ok(activeState.share_token_used_at, "a cotação de controle deveria ter sido consumida");

  assert.deepEqual(await readState(revoked.id), persisted);
  const audit = await readRevokedAudit();
  assert.equal(audit.length, 2);
  assert.deepEqual(audit.find((event) => event.id === revocation.id), revocation);
  const blockedRead = audit.find((event) => event.id !== revocation.id);
  assert.ok(blockedRead);
  assert.equal(blockedRead.consumed, false);
  assert.ok(blockedRead.opened_at.getTime() >= revokedAt);
  assert.ok(blockedRead.remote_hash, "a tentativa de abertura deve gravar a origem pseudonimizada");

  await t.test("T-07-EMISSAO DB preserva os marcadores da cotação já anulada", async () => {
    const quote = await createQuote("Cotação com link antes da anulação");
    await service.share(actor, quote.id);
    await service.update(actor, quote.id, { status: "void" });
    const readShare = () => admin.purchaseQuote.findUniqueOrThrow({
      where: { id: quote.id, ...scope },
      select: {
        status: true, share_token_hash: true, share_token_expires_at: true,
        share_token_used_at: true, share_revoked_at: true, share_snapshot: true,
      },
    });
    const before = await readShare();
    assert.equal(before.status, "void");
    await assert.rejects(() => reopenedService.share(actor, quote.id), { statusCode: 404 });
    assert.ok(isDeepStrictEqual(await readShare(), before), "a tentativa não substitui o link ou o retrato");
  });

  await t.test("T-07-ESTADO detalhe HTTP lê marcadores persistidos sem consumir ou auditar o link", async () => {
    const jwt = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["manager"] });
    const detail = async (id: string) => {
      const response = await fetch(new URL(`/api/v1/purchase-quotes/${id}`, base), {
        headers: { authorization: `Bearer ${jwt}` },
      });
      assert.equal(response.status, 200);
      const { data } = await response.json() as { data: Record<string, unknown> };
      return data;
    };

    const pending = await createQuote("Cotação aguardando abertura");
    assert.equal((await detail(pending.id)).shareLink, null);
    const link = await service.share(actor, pending.id);
    const countOpenings = () => admin.purchaseQuoteShareAccess.count({ where: { ...scope, purchase_quote_id: pending.id } });
    const openingsBefore = await countOpenings();
    const payload = await detail(pending.id);
    assert.deepEqual(payload.shareLink, { status: "active", expiresAt: link.expiresAt });
    assert.equal(JSON.stringify(payload).includes(link.token), false);
    assert.equal(JSON.stringify(payload).includes(createHash("sha256").update(link.token).digest("hex")), false);
    canShare = false;
    assert.equal(Object.hasOwn(await detail(pending.id), "shareLink"), false);
    canShare = true;
    assert.equal(await countOpenings(), openingsBefore);
    assert.deepEqual(await readState(pending.id), { share_revoked_at: null, share_token_used_at: null });

    assert.deepEqual((await detail(revoked.id)).shareLink, { status: "revoked", expiresAt: revokedLink.expiresAt });
    assert.deepEqual((await detail(active.id)).shareLink, { status: "used", expiresAt: activeLink.expiresAt });
    const past = new Date(0);
    await admin.purchaseQuote.update({
      where: { id: pending.id, ...scope },
      data: { share_token_expires_at: past },
    });
    assert.deepEqual((await detail(pending.id)).shareLink, { status: "expired", expiresAt: past.toISOString() });

    await service.revokeShare(actor, pending.id);
    assert.deepEqual((await detail(pending.id)).shareLink, { status: "revoked", expiresAt: past.toISOString() });
    await service.revokeShare(actor, active.id);
    assert.deepEqual((await detail(active.id)).shareLink, { status: "used", expiresAt: activeLink.expiresAt });
  });
});

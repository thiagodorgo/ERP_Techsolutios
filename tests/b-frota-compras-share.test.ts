import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import express from "express";
import { buildMeteringTables } from "../scripts/build-metering-census.mjs";

import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { DEFAULT_ADMIN_PERMISSIONS, PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { InMemoryPurchaseQuoteRepository } from "../src/modules/purchase-quotes/purchase-quote.repository.js";
import { createPublicPurchaseQuoteShareRouter, createPurchaseQuoteRouter } from "../src/modules/purchase-quotes/purchase-quote.routes.js";
import { PurchaseQuoteService } from "../src/modules/purchase-quotes/purchase-quote.service.js";
import type { PurchaseQuoteActorContext } from "../src/modules/purchase-quotes/purchase-quote.types.js";

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

async function world(costsVisible: boolean | (() => Promise<boolean>) = true) {
  const tenantId = randomUUID(), userId = randomUUID(), yardId = randomUUID();
  const actor = { tenantId, userId, roles: ["manager"], permissions: ["purchase_quotes:share", "screen:fleet.purchase-quotes"] } as PurchaseQuoteActorContext;
  const repository = new InMemoryPurchaseQuoteRepository();
  const service = new PurchaseQuoteService(repository, {
    resolveCostsVisible: typeof costsVisible === "function" ? costsVisible : async () => costsVisible,
    resolveSupplier: async () => null,
    accessScopes: { listByUserForTenant: async (user, tenant) => user === userId && tenant === tenantId ? [{ scope_type: "YARD", yard_id: yardId }] : [] },
    resolveApprovals: async () => { throw new Error("not used"); },
  });
  const quote = await repository.create({ tenantId, supplierId: randomUUID(), supplierName: "Fornecedor A", vehicleId: randomUUID(), yardId, title: "Peças", notes: "privado", requestedBy: userId, items: [{ inventoryItemId: randomUUID(), description: "Filtro", partNumber: "F1", quantity: "2.000", unitValue: "10.00" }] });
  return { tenantId, userId, yardId, actor, repository, service, quote };
}

async function serve(app: express.Express, run: (base: string) => Promise<void>) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try { await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`); }
  finally { await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())); }
}

test("T-SHARE-1 emissão armazena hash, fixa sete dias e congela somente o permitido", async () => {
  const w = await world();
  const before = Date.now();
  const issued = await w.service.share(w.actor, w.quote.id);
  assert.match(issued.token, /^[0-9a-f-]{36}$/);
  assert.ok(Date.parse(issued.expiresAt) >= before + 7 * 86400000);
  assert.ok(Date.parse(issued.expiresAt) <= Date.now() + 7 * 86400000);
  const stored = (w.repository as unknown as { shares: Map<string, unknown> }).shares.get(w.quote.id);
  assert.equal(JSON.stringify(stored).includes(issued.token), false);
  assert.ok(JSON.stringify(stored).includes(digest(issued.token)));
  await w.repository.updateDraft({ tenantId: w.tenantId, id: w.quote.id, title: "Editada" }, new Date());
  const result = await w.service.consumeShare(issued.token, "hash-remoto");
  assert.deepEqual(result, { supplier: "Fornecedor A", title: "Peças", total: "20.00", items: [{ description: "Filtro", partNumber: "F1", quantity: "2.000", unitValue: "10.00" }] });
  const text = JSON.stringify(result);
  for (const secret of [w.tenantId, w.yardId, w.quote.id, "privado", issued.token]) assert.equal(text.includes(secret), false);
  assert.equal(JSON.stringify(w.repository.shareAccess).includes(issued.token), false);
});

test("T-SHARE-2 consumo simultâneo, vencimento, revogação, substituição e trilha", async () => {
  const w = await world();
  const first = await w.service.share(w.actor, w.quote.id);
  const outcomes = await Promise.all(Array.from({ length: 12 }, () => w.service.consumeShare(first.token, null)));
  assert.equal(outcomes.filter(Boolean).length, 1);
  assert.deepEqual(w.repository.shareAccess.map((e) => e.consumed).sort(), [false, false, false, false, false, false, false, false, false, false, false, true]);
  const second = await w.service.share(w.actor, w.quote.id);
  await w.service.revokeShare(w.actor, w.quote.id);
  assert.equal(await w.service.consumeShare(second.token, null), undefined);
  const third = await w.service.share(w.actor, w.quote.id);
  assert.equal(await w.service.consumeShare(second.token, null), undefined);
  assert.equal(await w.repository.consumeShare(digest(third.token), new Date(third.expiresAt), null), undefined);
  assert.equal(await w.service.consumeShare(randomUUID(), null), undefined);
  assert.equal(w.repository.shareAccess.at(-1)?.consumed, false);
});

test("T-SHARE-3 sem alcance ou organização não cria nem revoga", async () => {
  const w = await world();
  const other = { ...w.actor, tenantId: randomUUID() };
  const restricted = { ...w.actor, userId: randomUUID() };
  for (const actor of [other, restricted]) {
    await assert.rejects(() => w.service.share(actor, w.quote.id), { statusCode: 404 });
    await assert.rejects(() => w.service.revokeShare(actor, w.quote.id), { statusCode: 404 });
  }
  const issued = await w.service.share(w.actor, w.quote.id);
  await assert.rejects(() => w.service.revokeShare(other, w.quote.id), { statusCode: 404 });
  assert.ok(await w.service.consumeShare(issued.token, null));
});

test("T-SHARE-8 cotacao anulada devolve o mesmo 404 sem consumir o link", async () => {
  const w = await world();
  const issued = await w.service.share(w.actor, w.quote.id);
  await w.service.update(w.actor, w.quote.id, { status: "void" });

  const app = express();
  app.use("/shared", createPublicPurchaseQuoteShareRouter(async () => w.service));
  await serve(app, async (base) => {
    const unknown = await fetch(`${base}/shared/${randomUUID()}`);
    const annulled = await fetch(`${base}/shared/${issued.token}`);
    assert.equal(unknown.status, 404);
    assert.equal(annulled.status, 404);
    assert.deepEqual(await annulled.json(), await unknown.json());
    assert.equal(w.repository.shareAccess.some((event) => event.consumed), false);
  });
});

test("T-07-EMISSAO cotação anulada recusa tanto emitir quanto renovar o link", async () => {
  const w = await world();
  const neverShared = await w.repository.create({
    tenantId: w.tenantId,
    supplierId: w.quote.supplier_id,
    supplierName: w.quote.supplier_name ?? "Fornecedor A",
    yardId: w.yardId,
    vehicleId: null,
    title: "Cotação sem emissão",
    notes: null,
    requestedBy: w.userId,
    items: [{ inventoryItemId: null, description: "Filtro", partNumber: null, quantity: "1.000", unitValue: "10.00" }],
  });
  await w.service.share(w.actor, w.quote.id);
  for (const id of [w.quote.id, neverShared.id]) {
    await w.service.update(w.actor, id, { status: "void" });
  }

  const shares = (w.repository as unknown as { shares: Map<string, unknown> }).shares;
  const previous = structuredClone(shares.get(w.quote.id));
  const app = express();
  app.use(attachAuthenticatedActor());
  app.use("/api/v1", createPurchaseQuoteRouter({
    resolveService: async () => w.service,
    resolveAuthorization: async () => ({ source: "persistent_rbac", roles: ["manager"], permissions: ["purchase_quotes:share", "screen:fleet.purchase-quotes"] }),
  }));
  const jwt = await signAccessToken({ user_id: w.userId, tenant_id: w.tenantId, email: "sintetico@example.invalid", roles: ["manager"] });
  await serve(app, async (base) => {
    const issue = (id: string) => fetch(base + "/api/v1/purchase-quotes/" + id + "/share", {
      method: "POST",
      headers: { authorization: "Bearer " + jwt },
    });
    const missing = await issue(randomUUID());
    assert.equal(missing.status, 404);
    const missingBody = await missing.json();
    for (const id of [w.quote.id, neverShared.id]) {
      const response = await issue(id);
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), missingBody);
    }
  });
  assert.ok(isDeepStrictEqual(shares.get(w.quote.id), previous), "a recusa preserva o retrato e os marcadores anteriores");
  assert.equal(shares.has(neverShared.id), false);
});

test("T-SHARE-7 custo oculto recusa emissão HTTP sem gravar chave", async () => {
  const w = await world(false);
  const app = express();
  app.use(attachAuthenticatedActor());
  app.use("/api/v1", createPurchaseQuoteRouter({ resolveService: async () => w.service, resolveAuthorization: async () => ({ source: "persistent_rbac", roles: ["manager"], permissions: ["purchase_quotes:share", "screen:fleet.purchase-quotes"] }) }));
  const jwt = await signAccessToken({ user_id: w.userId, tenant_id: w.tenantId, email: "sintetico@example.invalid", roles: ["manager"] });
  await serve(app, async (base) => {
    const response = await fetch(`${base}/api/v1/purchase-quotes/${w.quote.id}/share`, { method: "POST", headers: { authorization: `Bearer ${jwt}` } });
    const body = await response.json();
    assert.equal(response.status, 403);
    assert.equal((body as { error: { reason: string } }).error.reason, "costs_hidden");
    assert.equal(JSON.stringify(body).includes("token"), false);
    assert.equal((w.repository as unknown as { shares: Map<string, unknown> }).shares.size, 0);
  });
});

test("T-SHARE-4 rotas exigem chave, e pública retorna 404 uniforme e limita origem", async () => {
  const w = await world();
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes("purchase_quotes:share"));
  assert.ok(!(DEFAULT_ADMIN_PERMISSIONS as readonly string[]).includes("purchase_quotes:share"));
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) assert.equal((permissions as readonly string[]).includes("purchase_quotes:share"), ["tenant_admin", "manager", "inventory"].includes(role), role);
  let allowed = false;
  const app = express();
  app.use("/api/v1/purchase-quotes/shared", createPublicPurchaseQuoteShareRouter(async () => w.service));
  app.use(express.json(), attachAuthenticatedActor());
  app.use("/api/v1", createPurchaseQuoteRouter({ resolveService: async () => w.service, resolveAuthorization: async () => ({ source: "persistent_rbac", roles: ["manager"], permissions: allowed ? ["purchase_quotes:share", "screen:fleet.purchase-quotes"] : [] }) }));
  const jwt = await signAccessToken({ user_id: w.userId, tenant_id: w.tenantId, email: "sintetico@example.invalid", roles: ["manager"] });
  await serve(app, async (base) => {
    const headers = { authorization: `Bearer ${jwt}` };
    const path = `${base}/api/v1/purchase-quotes/${w.quote.id}/share`;
    assert.equal((await fetch(path, { method: "POST", headers })).status, 403);
    assert.equal((await fetch(`${path}/revoke`, { method: "POST", headers })).status, 403);
    allowed = true;
    const res = await fetch(path, { method: "POST", headers });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const { data } = await res.json() as { data: { token: string } };
    const publicUrl = `${base}/api/v1/purchase-quotes/shared/`;
    const head = await fetch(publicUrl + data.token, { method: "HEAD" });
    assert.equal(head.status, 404);
    const first = await fetch(publicUrl + data.token, { cache: "force-cache", headers: { "if-none-match": "*" } });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("etag"), null);
    assert.equal(first.headers.get("referrer-policy"), "no-referrer");
    assert.equal((await first.json() as { data: { total: string } }).data.total, "20.00");
    const used = await fetch(publicUrl + data.token);
    const invalid = await fetch(publicUrl + randomUUID());
    assert.equal(used.status, 404); assert.equal(invalid.status, 404);
    const invalidBody = await invalid.json();
    assert.deepEqual(await used.json(), invalidBody);
    const fresh = await w.service.share(w.actor, w.quote.id);
    assert.equal((await fetch(`${path}/revoke`, { method: "POST", headers })).status, 200);
    const revoked = await fetch(publicUrl + fresh.token);
    assert.equal(revoked.status, 404); assert.deepEqual(await revoked.json(), invalidBody);
    const expired = await w.service.share(w.actor, w.quote.id);
    const shares = (w.repository as unknown as { shares: Map<string, { expiresAt: Date }> }).shares;
    shares.get(w.quote.id)!.expiresAt = new Date(0);
    const stale = await fetch(publicUrl + expired.token);
    assert.equal(stale.status, 404); assert.deepEqual(await stale.json(), invalidBody);
    for (let i = 0; i < 24; i++) await fetch(publicUrl + randomUUID());
    assert.equal((await fetch(publicUrl + randomUUID())).status, 429);
  });
});


test("T-SHARE-ORIGEM distingue clientes no limite atrás de um proxy confiável", async () => {
  const w = await world();
  const app = express();
  app.use("/shared", createPublicPurchaseQuoteShareRouter(async () => w.service, 1));
  await serve(app, async (base) => {
    const invalidUrl = base + "/shared/" + randomUUID();
    const from = (ip: string) => fetch(invalidUrl, { headers: { "x-forwarded-for": ip } });
    for (let index = 0; index < 30; index++) {
      assert.equal((await from("192.0.2.10")).status, 404);
    }
    assert.equal((await from("192.0.2.10")).status, 429);
    assert.equal((await from("192.0.2.11")).status, 404);
  });
});

test("T-SHARE-CUSTO resolve a visibilidade antes de abrir a transação", async () => {
  let inTransaction = false;
  const w = await world(async () => {
    assert.equal(inTransaction, false);
    return true;
  });
  const withTenant = w.repository.withTenant.bind(w.repository);
  w.repository.withTenant = async (tenantId, work) => {
    inTransaction = true;
    try {
      return await withTenant(tenantId, work);
    } finally {
      inTransaction = false;
    }
  };
  const issued = await w.service.share(w.actor, w.quote.id);
  assert.ok(await w.service.consumeShare(issued.token, null));
});

test("T-SHARE-5 app real não escreve token no log mesmo com caminho codificado ou erro", () => {
  const token = randomUUID();
  const program = `
    import { createApp } from "./src/app.ts";
    import { CoreSaasRegistry } from "./src/modules/core-saas/services/core-saas.service.ts";
    import { MemoryCoreSaasAdapter } from "./src/modules/core-saas/services/memory-core-saas.adapter.ts";
    import { InMemoryCoreSaasStore } from "./src/modules/core-saas/store/core-saas.store.ts";
    const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(r => server.once("listening", r));
    const base = "http://127.0.0.1:" + server.address().port + "/api/v1/purchase-quotes/";
    for (const p of ["shared/", "shared%2f", "%73hared/", "shared/%ZZ/"]) {
      await fetch(base + p + process.argv[1]);
    }
    await new Promise(r => server.close(r));
    console.log("medicao-encerrada");
  `;
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", program, token], { encoding: "utf8", timeout: 120000, env: { ...process.env, LOG_LEVEL: "info", CORE_SAAS_PERSISTENCE: "memory" } });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /medicao-encerrada/);
  assert.equal((child.stdout + child.stderr).includes(token), false);
});


test("T-SHARE-6 censo de medição inclui a tabela RLS por organização", () => {
  assert.equal(buildMeteringTables().includes("purchase_quote_share_access"), true);
});

test("T-07-ESTADO detalhe HTTP projeta o estado real somente com alçada de compartilhar", async () => {
  const w = await world();
  let canShare = true;
  const app = express();
  app.use(attachAuthenticatedActor());
  app.use("/api/v1", createPurchaseQuoteRouter({
    resolveService: async () => w.service,
    resolveAuthorization: async () => ({
      source: "persistent_rbac",
      roles: ["manager"],
      permissions: canShare ? ["purchase_quotes:read", "purchase_quotes:share", "screen:fleet.purchase-quotes"] : ["purchase_quotes:read", "screen:fleet.purchase-quotes"],
    }),
  }));
  const jwt = await signAccessToken({ user_id: w.userId, tenant_id: w.tenantId, email: "sintetico@example.invalid", roles: ["manager"] });

  await serve(app, async (base) => {
    const headers = { authorization: `Bearer ${jwt}` };
    const path = `${base}/api/v1/purchase-quotes`;
    const detail = async () => {
      const response = await fetch(`${path}/${w.quote.id}`, { headers });
      assert.equal(response.status, 200);
      const { data } = await response.json() as { data: Record<string, unknown> };
      return data;
    };

    assert.equal((await detail()).shareLink, null);
    const issued = await w.service.share(w.actor, w.quote.id);
    const active = await detail();
    assert.deepEqual(active.shareLink, { status: "active", expiresAt: issued.expiresAt });
    const body = JSON.stringify(active);
    assert.equal(body.includes(issued.token) || body.includes(digest(issued.token)), false);

    canShare = false;
    const { shareLink, ...existingDetail } = active;
    assert.deepEqual(await detail(), existingDetail);
    canShare = true;
    const list = await fetch(path, { headers });
    assert.equal(list.status, 200);
    const { items } = await list.json() as { items: Record<string, unknown>[] };
    assert.equal(items.length, 1);
    assert.equal(Object.hasOwn(items[0]!, "shareLink"), false);
    assert.equal(w.repository.shareAccess.length, 0, "ler o detalhe não abre o link nem grava trilha");

    assert.ok(await w.service.consumeShare(issued.token, null));
    assert.deepEqual((await detail()).shareLink, { status: "used", expiresAt: issued.expiresAt });
    await w.service.revokeShare(w.actor, w.quote.id);
    assert.deepEqual((await detail()).shareLink, { status: "used", expiresAt: issued.expiresAt });

    const renewed = await w.service.share(w.actor, w.quote.id);
    await w.service.revokeShare(w.actor, w.quote.id);
    assert.deepEqual((await detail()).shareLink, { status: "revoked", expiresAt: renewed.expiresAt });

    const past = new Date(0);
    assert.ok(await w.repository.createShare(w.tenantId, w.quote.id, w.yardId, digest(randomUUID()), past));
    assert.deepEqual((await detail()).shareLink, { status: "expired", expiresAt: past.toISOString() });
    await w.service.revokeShare(w.actor, w.quote.id);
    assert.deepEqual((await detail()).shareLink, { status: "revoked", expiresAt: past.toISOString() });

    const annulled = await w.service.share(w.actor, w.quote.id);
    await w.service.update(w.actor, w.quote.id, { status: "void" });
    assert.deepEqual((await detail()).shareLink, { status: "revoked", expiresAt: annulled.expiresAt });
  });
});

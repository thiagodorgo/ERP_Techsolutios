import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import test from "node:test";
import express, { type Router } from "express";

const TENANT = "11111111-1111-4111-8111-111111111111";
process.env.PORTAL_TENANT_ID = TENANT;
process.env.PORTAL_AUCTIONEER_LINK_SECRET = "test-secret-with-more-than-thirty-two-bytes";
const { createOwnerPortalRouter } = await import("../src/modules/owner-portal/owner-portal.routes.js");
const { createAuthorityPortalRouter } = await import("../src/modules/authority/authority-portal.routes.js");
const { createAuctioneerLinkRouter } = await import("../src/modules/auction/auction-lot-public.routes.js");
const { issueLotLink } = await import("../src/modules/auction/auction-lot-link.js");

function admission(open: boolean) {
  const calls: string[] = [];
  return {
    calls,
    async begin(tenantId: string, edge: string) { calls.push(`entrada ${tenantId} ${edge}`); return open ? "recibo" : undefined; },
    async complete(_tenantId: string, id: string) { calls.push(`baixa ${id}`); },
  };
}

async function serve(router: Router, run: (url: string) => Promise<void>) {
  const server = createServer(express().use(express.json()).use(router));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

const never = (name: string) => async () => { throw new Error(`efeito indevido: ${name}`); };
const payments = {
  tenantId: TENANT, sessionSecret: "s".repeat(40), logSecret: "l".repeat(40),
  resolvePayments: never("pagamento"), resolveAudit: never("registro de acesso"),
} as never;

const ownerWrites = ["/release-request", "/payer", "/payment-intent", "/payment-intent/checkout-handoff", "/payment-intent/checkout"];
const authorityWrites: Array<[string, string]> = [
  ["POST", "/access-link/redeem"], ["POST", "/location-notice/accept"], ["POST", "/custodies/x/documents"],
  ["POST", "/presentations/x/y/repair-photos"], ["POST", "/removals"], ["POST", "/removals/x/arrival-confirmation"],
  ["POST", "/approvals/x/decide"], ["GET", "/reports/monthly-information/export"],
];

test("portal do proprietário: com a organização congelada nenhuma escrita entra", async () => {
  const gate = admission(false);
  await serve(createOwnerPortalRouter(never("serviço") as never, payments, gate), async (url) => {
    for (const path of ownerWrites) {
      const response = await fetch(url + path, { method: "POST" });
      assert.equal(response.status, 503, path);
      const body = await response.text();
      assert.match(body, /Serviço em atualização/);
      assert.doesNotMatch(body, /virada|cutover|11111111/i);
    }
  });
  assert.deepEqual(gate.calls, ownerWrites.map(() => `entrada ${TENANT} http`));
});

test("portal da autoridade: nem escrita nem exportação entram com a organização congelada", async () => {
  const gate = admission(false);
  const rest = Array.from({ length: 10 }, () => undefined);
  // O portão do aviso consulta o aceite antes das rotas de negócio; aqui ele libera e nenhuma outra leitura é permitida.
  const service = { evaluateLocationNoticeGate: async () => "pass" };
  const router = createAuthorityPortalRouter(...([async () => service, ...rest, gate] as unknown as Parameters<typeof createAuthorityPortalRouter>));
  await serve(router, async (url) => {
    for (const [method, path] of authorityWrites) {
      const response = await fetch(url + path, { method });
      assert.equal(response.status, 503, path);
    }
  });
  assert.deepEqual(gate.calls, authorityWrites.map(() => `entrada ${TENANT} http`));
});

test("a escrita admitida só dá baixa quando o resultado é conhecido", async () => {
  const known = admission(true);
  await serve(createOwnerPortalRouter(never("serviço") as never, payments, known), async (url) => {
    assert.equal((await fetch(`${url}/payment-intent`, { method: "POST" })).status, 401);
  });
  assert.deepEqual(known.calls, [`entrada ${TENANT} http`, "baixa recibo"]);

  const unknown = admission(true);
  const { runPortalWrite, PORTAL_PAUSED } = await import("../src/modules/portal-shared/portal-cutover.js");
  const result = await runPortalWrite<{ status: number }>(TENANT, async () => ({ status: 500 }), () => PORTAL_PAUSED,
    (value) => value.status < 500, unknown);
  assert.equal(result.status, 500);
  assert.deepEqual(unknown.calls, [`entrada ${TENANT} http`], "sem prova do resultado o recibo permanece");
  await assert.rejects(runPortalWrite(TENANT, async () => { throw new Error("falha real"); }, () => undefined, () => true, unknown), /falha real/);
});

for (const kind of ["DOWNLOAD", "CONFIRM"] as const) {
  test(`link do leiloeiro ${kind}: congelado não conta nem confirma e o link segue válido`, async () => {
    const issued = await issueLotLink({ tenantId: TENANT, tokenId: "22222222-2222-4222-8222-222222222222", kind, now: new Date() });
    const effects: string[] = [];
    let opened: Readable | undefined;
    const repository = {
      findToken: async () => ({ token_id: "t", token_hash: issued.nonceHash, kind, expires_at: issued.expiresAt, revoked_at: null, used_at: null,
        dispatch_id: "d", artifact_ref: "a", event_id: "e", version: 1 }),
      countDownload: async () => { effects.push("contou"); return true; },
      confirm: async () => { effects.push("confirmou"); return true; },
    };
    const store = { open: async () => (opened = Readable.from(["zip"])), head: async () => ({ bytes: 3 }) };
    const path = `/links/${issued.envelope}/${kind === "DOWNLOAD" ? "download" : "confirm"}`;
    for (const [open, status] of [[false, 503], [true, 200]] as const) {
      const gate = admission(open);
      await serve(createAuctioneerLinkRouter(repository as never, store as never, Date.now, gate), async (url) => {
        const response = await fetch(url + path, { method: "POST" });
        assert.equal(response.status, status);
        assert.equal(response.headers.get("referrer-policy"), "no-referrer");
        await response.arrayBuffer();
      });
      assert.equal(effects.length, open ? 1 : 0);
      if (!open && kind === "DOWNLOAD") assert.equal(opened?.destroyed, true);
    }
  });
}

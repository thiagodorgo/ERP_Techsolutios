import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import test from "node:test";

process.env.PORTAL_AUCTIONEER_LINK_SECRET = "test-secret-with-more-than-thirty-two-bytes";

const links = await import("../src/modules/auction/auction-lot-link.js");
const { createAuctioneerLinkRouter } = await import("../src/modules/auction/auction-lot-public.routes.js");
const { createPortalApp } = await import("../src/portal-app.js");

test("envelope do link é opaco e o banco guarda só o hash", async () => {
  const issued = await links.issueLotLink({ tenantId: "11111111-1111-4111-8111-111111111111", tokenId: "22222222-2222-4222-8222-222222222222", kind: "DOWNLOAD", now: new Date("2026-01-01T00:00:00Z") });
  assert.equal(issued.nonceHash.length, 64);
  assert.equal(issued.envelope.split(".").length, 5);
  assert.doesNotMatch(issued.envelope, /11111111|22222222/);
});

test("produção sem segredo próprio do leiloeiro falha fechado ao emitir link", async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousSecret = process.env.PORTAL_AUCTIONEER_LINK_SECRET;
  process.env.NODE_ENV = "production";
  delete process.env.PORTAL_AUCTIONEER_LINK_SECRET;
  try {
    await assert.rejects(
      () => links.issueLotLink({ tenantId: "11111111-1111-4111-8111-111111111111", tokenId: "22222222-2222-4222-8222-222222222222", kind: "DOWNLOAD", now: new Date() }),
      /auctioneer_link_secret_unavailable/,
    );
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousSecret === undefined) delete process.env.PORTAL_AUCTIONEER_LINK_SECRET;
    else process.env.PORTAL_AUCTIONEER_LINK_SECRET = previousSecret;
  }
});

test("link inválido responde igual em todos os casos", async () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const issued = await links.issueLotLink({ tenantId: "11111111-1111-4111-8111-111111111111", tokenId: "22222222-2222-4222-8222-222222222222", kind: "DOWNLOAD", now });
  assert.equal(await links.openLotLink(`${issued.envelope}x`, now), null);
  assert.equal(await links.openLotLink(issued.envelope, new Date(now.getTime() + links.LOT_LINK_TTL_MS)), null);
  const fixture = await createPublicFixture("DOWNLOAD");
  await fixture.withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/portal/v1/auctioneer/links/${fixture.issued.envelope}x`);
    assert.deepEqual(
      { status: response.status, body: await response.json() },
      { status: 404, body: { error: { reason: "link_unavailable" } } },
    );
  });
});

test("link vale sete dias exatos", async () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const issued = await links.issueLotLink({ tenantId: "11111111-1111-4111-8111-111111111111", tokenId: "22222222-2222-4222-8222-222222222222", kind: "CONFIRM", now });
  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  assert.equal(issued.expiresAt.getTime(), now.getTime() + sevenDays);
  assert.ok(await links.openLotLink(issued.envelope, new Date(now.getTime() + sevenDays - 1)));
  assert.equal(await links.openLotLink(issued.envelope, new Date(now.getTime() + sevenDays)), null);
});

test("T-5-COTA limita a origem antes de abrir o ZIP e repõe a cota pelo relógio", async () => {
  let now = 0;
  const fixture = await createPublicFixture("DOWNLOAD", () => now);
  await fixture.withServer(async (baseUrl) => {
    const path = `${baseUrl}/portal/v1/auctioneer/links/${fixture.issued.envelope}`;
    for (let index = 0; index < 30; index++) {
      assert.equal((await fetch(path)).status, 200);
    }
    const blocked = await fetch(`${path}/download`, { method: "POST" });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("cache-control"), "private, no-store");
    assert.equal(blocked.headers.get("retry-after"), "10");
    assert.equal(fixture.lookupCount, 30);
    assert.equal(fixture.downloadCount, 0);
    assert.equal((await fetch(`${path}/confirm`, { method: "POST" })).status, 429);
    assert.equal(fixture.lookupCount, 30, "a confirmação compartilha a cota antes de ler o link");
    assert.equal((await fetch(path, { headers: { "x-test-ip": "198.51.100.22", connection: "close" } })).status, 200);
    assert.equal(fixture.lookupCount, 31, "a outra origem tem orçamento próprio");
    assert.equal((await fetch(path)).status, 429);
    now += 10_000;
    const download = await fetch(`${path}/download`, { method: "POST" });
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "zip-bytes");
    assert.equal(fixture.downloadCount, 1);
  });
});

test("GET do link não consome e download sai com cabeçalhos seguros", async () => {
  const fixture = await createPublicFixture("DOWNLOAD");
  await fixture.withServer(async (baseUrl) => {
    for (let index = 0; index < 3; index += 1) {
      const get = await fetch(`${baseUrl}/portal/v1/auctioneer/links/${fixture.issued.envelope}`);
      assert.equal(get.status, 200);
    }
    assert.equal(fixture.downloadCount, 0);
    const download = await fetch(`${baseUrl}/portal/v1/auctioneer/links/${fixture.issued.envelope}/download`, { method: "POST" });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("x-content-type-options"), "nosniff");
    assert.equal(download.headers.get("referrer-policy"), "no-referrer");
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment;/);
    assert.equal(await download.text(), "zip-bytes");
    assert.equal(fixture.downloadCount, 1);
  });
});

test("confirmação grava uma vez com IP resumido", async () => {
  const fixture = await createPublicFixture("CONFIRM");
  await fixture.withServer(async (baseUrl) => {
    const url = `${baseUrl}/portal/v1/auctioneer/links/${fixture.issued.envelope}/confirm`;
    assert.equal((await fetch(url, { method: "POST" })).status, 200);
    assert.equal(fixture.confirmCount, 1);
    assert.match(fixture.confirmedIp, /\/24$/);
    assert.equal((await fetch(url, { method: "POST" })).status, 200);
    assert.equal(fixture.confirmCount, 1);
  });
});

test("o formulário da página do link posta na rota certa (download e confirm)", async () => {
  for (const kind of ["DOWNLOAD", "CONFIRM"] as const) {
    const fixture = await createPublicFixture(kind);
    await fixture.withServer(async (baseUrl) => {
      const pageUrl = `${baseUrl}/portal/v1/auctioneer/links/${fixture.issued.envelope}`;
      const page = await (await fetch(pageUrl)).text();
      const action = /<form[^>]*\saction="?([^"\s>]+)"?/.exec(page)?.[1];
      assert.ok(action, "a página tem um formulário com action");
      const target = new URL(action, pageUrl);
      const suffix = kind === "DOWNLOAD" ? "download" : "confirm";
      const posted = await fetch(target, { method: "POST" });
      assert.equal(posted.status, 200, `o botão ${suffix} da página chega à rota`);
      assert.equal(target.pathname, `/portal/v1/auctioneer/links/${fixture.issued.envelope}/${suffix}`);
      await posted.arrayBuffer();
    });
  }
});

test("reenvio revoga os links antigos", async () => {
  const fixture = await createPublicFixture("DOWNLOAD");
  fixture.row.revoked_at = new Date();
  await fixture.withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/portal/v1/auctioneer/links/${fixture.issued.envelope}`);
    assert.deepEqual({ status: response.status, body: await response.json() }, { status: 404, body: { error: { reason: "link_unavailable" } } });
  });
});

test("auditoria e logs do envio não carregam segredo nem PII", async () => {
  const fixture = await createPublicFixture("DOWNLOAD");
  await fixture.withServer(async (baseUrl) => {
    await fetch(`${baseUrl}/portal/v1/auctioneer/links/${fixture.issued.envelope}`);
    assert.doesNotMatch(fixture.audit.join("\n"), /envelope|recipient|email|token|bucket|storage|127\.0\.0\.1/i);
  });
});

async function createPublicFixture(kind: "DOWNLOAD" | "CONFIRM", rateClock?: () => number) {
  const now = new Date();
  const tokenId = "22222222-2222-4222-8222-222222222222";
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const issued = await links.issueLotLink({ tenantId, tokenId, kind, now });
  const row = {
    token_id: tokenId, token_hash: issued.nonceHash, kind, expires_at: issued.expiresAt,
    revoked_at: null as Date | null, used_at: null as Date | null,
    dispatch_id: "33333333-3333-4333-8333-333333333333", artifact_ref: "artifact.zip",
    event_id: "44444444-4444-4444-8444-444444444444", version: 1,
  };
  const state = { downloadCount: 0, confirmCount: 0, lookupCount: 0, confirmedIp: "", audit: [] as string[] };
  const repository = {
    findToken: async (tid: string, lid: string) => {
      state.lookupCount++;
      return tid === tenantId && lid === tokenId ? row : undefined;
    },
    countDownload: async () => { state.downloadCount += 1; state.audit.push("downloaded"); return true; },
    confirm: async (_tid: string, _lid: string, ip: string) => {
      if (row.used_at) return true;
      state.confirmCount += 1; state.confirmedIp = ip; row.used_at = new Date(); state.audit.push("confirmed");
      return true;
    },
  };
  const store = {
    retention: "permanent" as const,
    put: async () => ({ ref: "artifact.zip" }),
    head: async () => ({ bytes: 9 }),
    open: async () => Readable.from(["zip-bytes"]),
    assertPermanentRetention: async () => undefined,
  };
  const router = createAuctioneerLinkRouter(repository, store, rateClock);
  return {
    issued, row, audit: state.audit,
    get lookupCount() { return state.lookupCount; },
    get downloadCount() { return state.downloadCount; },
    get confirmCount() { return state.confirmCount; },
    get confirmedIp() { return state.confirmedIp; },
    async withServer(callback: (baseUrl: string) => Promise<void>) {
      const app = createPortalApp({ auctioneerRouter: router });
      const server = createServer((req, res) => {
        const fakeIp = req.headers["x-test-ip"];
        if (typeof fakeIp === "string") Object.defineProperty(req.socket, "remoteAddress", { value: fakeIp, configurable: true });
        app(req, res);
      }).listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      try { await callback(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
      finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
    },
  };
}


test("F5: resumo de IP (IPv4 /24, IPv4-mapeado, IPv6 /56 e desconhecido) e uso único no HTTP", async () => {
  const { createPortalApp } = await import("../src/portal-app.js");
  const { createAuctioneerLinkRouter } = await import("../src/modules/auction/auction-lot-public.routes.js");
  const { issueLotLink } = await import("../src/modules/auction/auction-lot-link.js");

  const tenantId = "ten-ip";
  const tokenId = "tok-ip";
  const issued = await issueLotLink({ tenantId, tokenId, kind: "CONFIRM", now: new Date() });
  let row: {
    token_id: string; token_hash: string; kind: "DOWNLOAD" | "CONFIRM"; expires_at: Date;
    revoked_at: Date | null; used_at: Date | null; dispatch_id: string; artifact_ref: string | null;
    event_id: string; version: number;
  } = {
    token_id: tokenId, token_hash: issued.nonceHash, kind: "CONFIRM", expires_at: issued.expiresAt,
    revoked_at: null, used_at: null, dispatch_id: "disp-ip", artifact_ref: "zip-ip",
    event_id: "evt-ip", version: 1,
  };

  const capturedIps: string[] = [];
  const repository = {
    findToken: async () => row,
    countDownload: async () => true,
    confirm: async (_tid: string, _lid: string, ip: string) => {
      capturedIps.push(ip);
      if (row.used_at) return true;
      row.used_at = new Date();
      return true;
    },
  };
  const router = createAuctioneerLinkRouter(repository, {
    retention: "permanent",
    put: async () => ({ ref: "zip-ip" }),
    head: async () => ({ bytes: 0 }),
    open: async () => { throw new Error("não abre ZIP em confirm"); },
    assertPermanentRetention: async () => {},
  });

  // Testa diretamente a extração de ipPrefix com remoteAddress simulado no socket HTTP antes do app.
  const server = createServer((req, res) => {
    const fakeIp = req.headers["x-test-ip"];
    if (typeof fakeIp === "string") {
      Object.defineProperty(req.socket, "remoteAddress", { configurable: true, value: fakeIp });
    }
    const app = createPortalApp({ auctioneerRouter: router });
    app(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as { port: number };
    const confirmUrl = `http://127.0.0.1:${port}/portal/v1/auctioneer/links/${issued.envelope}/confirm`;
    const linkUrl = `http://127.0.0.1:${port}/portal/v1/auctioneer/links/${issued.envelope}`;

    // M-11: GET no endpoint de ação (/confirm ou /download) não confirma nem existe; só GET na raiz do envelope mostra formulário.
    const badGetConfirm = await fetch(confirmUrl, { method: "GET" });
    assert.equal(badGetConfirm.status, 404);
    assert.equal(row.used_at, null);

    // GET na página móvel do envelope NÃO consome o token.
    const getPage = await fetch(linkUrl, { method: "GET" });
    assert.equal(getPage.status, 200);
    const html = await getPage.text();
    assert.match(html, /name=viewport content='width=device-width'/);
    assert.equal(row.used_at, null);

    // Loopback real IPv4 -> 127.0.0.0/24; 1ª gravação registra used_at.
    assert.equal((await fetch(confirmUrl, { method: "POST" })).status, 200);
    assert.equal(capturedIps.at(-1), "127.0.0.0/24");
    const firstUsedAt = row.used_at;
    assert.ok(firstUsedAt);

    // IPv4-mapeado em IPv6 ::ffff:203.0.113.42 -> 203.0.113.0/24; reuso não altera used_at.
    assert.equal((await fetch(confirmUrl, { method: "POST", headers: { "x-test-ip": "::ffff:203.0.113.42" } })).status, 200);
    assert.equal(capturedIps.at(-1), "203.0.113.0/24");
    assert.equal(row.used_at, firstUsedAt);

    // IPv6 -> /56
    assert.equal((await fetch(confirmUrl, { method: "POST", headers: { "x-test-ip": "2001:0db8:85a3:0123:4567:89ab:cdef:0001" } })).status, 200);
    assert.equal(capturedIps.at(-1), "2001:0db8:85a3:0123::/56");

    // Endereço ausente/desconhecido -> "unknown"
    assert.equal((await fetch(confirmUrl, { method: "POST", headers: { "x-test-ip": "" } })).status, 200);
    assert.equal(capturedIps.at(-1), "unknown");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});

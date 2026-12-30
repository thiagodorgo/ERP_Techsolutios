import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { Router } from "express";

process.env.PORTAL_AUCTIONEER_LINK_SECRET = "test-secret-with-more-than-thirty-two-bytes";

const { createAuctioneerPortalRouter } = await import("../src/modules/auction/auctioneer-portal-public.routes.js");
const { createPortalApp } = await import("../src/portal-app.js");
const { hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");
type Repository = import("../src/modules/auction/auctioneer-portal.repository.js").AuctioneerPortalRepository;

const { encryptPortalSessionToken } = await import("../src/modules/portal-shared/portal-session.js");
const session = { secret: process.env.PORTAL_AUCTIONEER_LINK_SECRET, audience: "erp-auctioneer-portal", ttlSeconds: 60 };

const TENANT = "11111111-1111-4111-8111-111111111111";
const KEY_A = "22222222-2222-4222-8222-222222222222";
const KEY_B = "33333333-3333-4333-8333-333333333333";
const DISPATCH_A = "44444444-4444-4444-8444-444444444444";
const SECRET = "s".repeat(43);

type Options = { enabled?: boolean; tenantId?: string; clock?: () => number; paused?: boolean; artifact?: boolean };

async function portal(options: Options, run: (ctx: Context) => Promise<void>) {
  const state = {
    live: true, confirmed: null as Date | null,
    trail: [] as Array<{ keyId: string; action: string; outcome: string; dispatchId?: string; ipHash: string }>,
    lookups: [] as string[], logs: [] as string[],
  };
  const owns = (keyId: string, dispatchId: string) => state.live && keyId === KEY_A && dispatchId === DISPATCH_A;
  const repository: Repository = {
    async findKey(tenantId, id) {
      state.lookups.push(id);
      if (tenantId !== TENANT || (id !== KEY_A && id !== KEY_B)) return undefined;
      return { id, auctioneerId: id, auctioneerName: "Leiloeiro <b>Teste</b>", secretHash: hashOpaqueValue(SECRET), live: state.live };
    },
    async recordEntry(_tenant, use, outcome) { state.trail.push({ ...use, action: "ENTER", outcome }); },
    async listDispatches(_tenant, keyId) {
      return keyId !== KEY_A ? [] : [{
        id: DISPATCH_A, version: 2, eventName: "Leilão <script>", auctionOn: new Date("2027-02-10T00:00:00Z"), confirmedAt: state.confirmed,
        lots: [
          { lotNumber: "001", plate: "ABC1D23", model: "Modelo", withdrawn: false },
          { lotNumber: "002", plate: null, model: null, withdrawn: true },
        ],
      }];
    },
    async findPackage(_tenant, keyId, dispatchId) {
      return owns(keyId, dispatchId) ? { artifactRef: "ref", eventId: "evento", version: 2 } : undefined;
    },
    async recordDownload(_tenant, use, dispatchId) {
      if (!owns(use.keyId, dispatchId)) return false;
      state.trail.push({ ...use, dispatchId, action: "DOWNLOAD", outcome: "ALLOWED" });
      return true;
    },
    async confirm(_tenant, use, dispatchId, ipPrefix) {
      if (!owns(use.keyId, dispatchId)) return false;
      assert.match(ipPrefix, /\/(24|56)$/);
      state.trail.push({ ...use, dispatchId, action: "CONFIRM", outcome: "ALLOWED" });
      state.confirmed ??= new Date("2027-01-05T15:00:00Z");
      return true;
    },
  };
  const router = Router();
  router.use("/acesso", createAuctioneerPortalRouter({
    tenantId: options.tenantId ?? TENANT,
    enabled: () => options.enabled ?? true,
    repository,
    store: { open: async () => {
      if (options.artifact === false) throw new Error("caminho interno do arquivo");
      return Readable.from("zip-bytes");
    } } as never,
    rateClock: options.clock,
    cutoverAdmission: { begin: async () => options.paused ? undefined : "recibo", complete: async () => undefined },
  }));
  const logDestination = new Writable({ write(chunk, _encoding, done) { state.logs.push(String(chunk)); done(); } });
  const server = createServer(createPortalApp({ auctioneerRouter: router, logDestination }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/portal/v1/auctioneer/acesso`;
  const post = (path: string, fields: Record<string, string>) =>
    fetch(base + path, { method: "POST", body: new URLSearchParams(fields) });
  const enter = async (id = KEY_A) => {
    const response = await post("", { chave: `${id}.${SECRET}` });
    const page = await response.text();
    return { response, page, sessao: /name="sessao" value="([^"]+)"/.exec(page)?.[1] ?? "" };
  };
  try {
    await run({ base, post, enter, state });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
type Context = {
  base: string;
  post: (path: string, fields: Record<string, string>) => Promise<Response>;
  enter: (id?: string) => Promise<{ response: Response; page: string; sessao: string }>;
  state: { live: boolean; confirmed: Date | null; trail: Array<Record<string, unknown>>; lookups: string[]; logs: string[] };
};

test("desligado ou sem organização, toda porta responde como rota inexistente e nada é lido", async () => {
  for (const options of [{ enabled: false }, { tenantId: "" }]) {
    await portal(options, async ({ base, post, state }) => {
      const unknown = await fetch(base.replace("/acesso", "/nada"));
      const expected = await unknown.json();
      for (const response of [await fetch(base), await post("", { chave: `${KEY_A}.${SECRET}` }), await post("/pacote", {}), await post("/confirmar", {})]) {
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), expected);
      }
      assert.deepEqual(state.lookups, []);
    });
  }
});

test("a chave abre só os lotes do leiloeiro, com texto escapado e sem expor a chave", async () => {
  await portal({}, async ({ base, enter, state }) => {
    const form = await fetch(base);
    assert.equal(form.status, 200);
    assert.equal(form.headers.get("cache-control"), "private, no-store");
    assert.equal(form.headers.get("referrer-policy"), "no-referrer");
    assert.match(await form.text(), /action="\/portal\/v1\/auctioneer\/acesso"/);

    const { response, page, sessao } = await enter();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.ok(sessao);
    assert.match(page, /ABC1D23/);
    assert.match(page, /10\/02\/2027/);
    assert.match(page, /Retirado do leilão/);
    assert.match(page, /Leilão &lt;script&gt;/);
    assert.doesNotMatch(page, /<script|<b>Teste/);
    assert.equal(page.includes(SECRET), false);
    assert.equal(state.logs.join("").includes(SECRET), false);
    assert.equal(state.logs.join("").includes(sessao), false);
    assert.equal(state.trail[0]!.outcome, "ALLOWED");
    assert.match(String(state.trail[0]!.ipHash), /^[0-9a-f]{16,}$/);

    const other = await enter(KEY_B);
    assert.equal(other.response.status, 200);
    assert.match(other.page, /Nenhum lote enviado/);
  });
});

test("chave inexistente, errada, malformada ou sem validade recebe a mesma resposta", async () => {
  await portal({}, async ({ post, state }) => {
    const answers: string[] = [];
    for (const chave of [`99999999-9999-4999-8999-999999999999.${SECRET}`, `${KEY_A}.${"x".repeat(43)}`, "qualquer", ""]) {
      const response = await post("", { chave });
      assert.equal(response.status, 401);
      answers.push(await response.text());
    }
    state.live = false;
    const dead = await post("", { chave: `${KEY_A}.${SECRET}` });
    assert.equal(dead.status, 401);
    answers.push(await dead.text());
    assert.equal(new Set(answers).size, 1);
    assert.deepEqual(state.trail.map(({ keyId, outcome }) => [keyId, outcome]), [[KEY_A, "DENIED"], [KEY_A, "DENIED"]]);
  });
});

test("baixa e confirma o próprio lote; o de outro leiloeiro não existe para ele", async () => {
  await portal({}, async ({ post, enter, state }) => {
    const { sessao } = await enter();
    const file = await post("/pacote", { sessao, envio: DISPATCH_A });
    assert.equal(file.status, 200);
    assert.match(file.headers.get("content-disposition") ?? "", /^attachment;/);
    assert.equal(await file.text(), "zip-bytes");
    const confirmed = await post("/confirmar", { sessao, envio: DISPATCH_A });
    assert.equal(confirmed.status, 200);
    const page = await confirmed.text();
    assert.match(page, /Recebimento confirmado em 05\/01\/2027/);
    assert.doesNotMatch(page, />Confirmar recebimento</);
    assert.deepEqual(state.trail.map(({ action }) => action), ["ENTER", "DOWNLOAD", "CONFIRM"]);

    const sessaoDeOutro = await encryptPortalSessionToken({ tenantId: TENANT, keyId: KEY_B }, session);
    for (const path of ["/pacote", "/confirmar"]) {
      assert.equal((await post(path, { sessao: sessaoDeOutro, envio: DISPATCH_A })).status, 404);
      assert.equal((await post(path, { sessao, envio: "nao-e-um-id" })).status, 404);
    }
    assert.equal(state.trail.length, 3);
  });
});

test("cancelar a chave encerra na hora a sessão já aberta; sessão forjada não entra", async () => {
  await portal({}, async ({ post, enter, state }) => {
    const { sessao } = await enter();
    const forged = await encryptPortalSessionToken({ tenantId: TENANT, keyId: KEY_A }, { ...session, secret: "outro-segredo" });
    const otherOrganization = await encryptPortalSessionToken({ tenantId: KEY_B, keyId: KEY_A }, session);
    for (const wrong of [forged, otherOrganization, `${sessao}x`]) {
      assert.equal((await post("/pacote", { sessao: wrong, envio: DISPATCH_A })).status, 401);
    }
    state.live = false;
    for (const path of ["/pacote", "/confirmar"]) {
      assert.equal((await post(path, { sessao, envio: DISPATCH_A })).status, 401);
      assert.equal((await post(path, { envio: DISPATCH_A })).status, 401);
    }
    assert.deepEqual(state.trail.map(({ action }) => action), ["ENTER"]);
  });
});

test("dez tentativas por origem a cada quinze minutos, antes de ler qualquer chave", async () => {
  let now = 0;
  await portal({ clock: () => now }, async ({ post, state }) => {
    const bad = { chave: `${KEY_A}.${"x".repeat(43)}` };
    for (let attempt = 0; attempt < 10; attempt++) assert.equal((await post("", bad)).status, 401);
    const blocked = await post("", { chave: `${KEY_A}.${SECRET}` });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after"), "90");
    assert.equal(state.lookups.length, 10);
    now += 90_000;
    assert.equal((await post("", { chave: `${KEY_A}.${SECRET}` })).status, 200);
  });
});

test("na virada o portal pausa sem gravar; arquivo indisponível não vira baixa nem mostra o motivo", async () => {
  await portal({ paused: true }, async ({ enter, state }) => {
    assert.equal((await enter()).response.status, 503);
    assert.deepEqual(state.trail, []);
  });
  await portal({ artifact: false }, async ({ post, enter, state }) => {
    const { sessao } = await enter();
    const file = await post("/pacote", { sessao, envio: DISPATCH_A });
    assert.equal(file.status, 503);
    assert.doesNotMatch(await file.text(), /caminho interno/);
    assert.deepEqual(state.trail.map(({ action }) => action), ["ENTER"]);
  });
});

test("o portal nasce desligado e produção exige segredo próprio para ligar", async () => {
  const { envSchema } = await import("../src/config/env.js");
  assert.equal(envSchema.parse({}).AUCTIONEER_PORTAL_ENABLED, false);
  const issues = (extra: Record<string, string>) => {
    const result = envSchema.safeParse({ NODE_ENV: "production", ...extra });
    return result.success ? [] : result.error.issues.map(({ path }) => path.join("."));
  };
  assert.ok(issues({ AUCTIONEER_PORTAL_ENABLED: "true" }).includes("PORTAL_AUCTIONEER_LINK_SECRET"));
  assert.equal(issues({}).includes("PORTAL_AUCTIONEER_LINK_SECRET"), false);
});

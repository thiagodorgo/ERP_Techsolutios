// B-APP-AUTORIDADE-MAPA — endereço a partir da posição do celular (só no portal da autoridade).
// A posição é conferida, não é gravada e não vai a log nem a auditoria; a consulta paga nasce desligada.
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import test from "node:test";

import {
  buildMobileHarness,
  closeServer,
  getBaseUrl,
  mintAuthoritySession,
  request,
  seedCredential,
} from "./b-app-autoridade-a-harness.js";
import { env } from "../src/config/env.js";
import { AmazonLocationClient } from "../src/integrations/amazon-location/index.js";
import {
  AuthorityAddressService,
  createDefaultAuthorityAddressService,
} from "../src/modules/authority/authority-mobile-address.js";
import { createAuthorityMobileRouter } from "../src/modules/authority/authority-mobile.routes.js";
import { createPortalApp } from "../src/portal-app.js";

const PATH = "/portal/v1/authority-mobile/location/address";
const POSITION = { latitude: -23.556789, longitude: -46.654321 };
const PASSWORD = "correct-horse-battery";

type Options = { enabled?: boolean; cap?: boolean; upstream?: () => Promise<unknown> };

async function withRoute(
  options: Options,
  run: (context: {
    post: (body: unknown, session?: string) => ReturnType<typeof request>;
    session: (accepted: boolean) => Promise<string>;
    calls: unknown[];
    caps: string[];
    logs: () => string;
    harness: ReturnType<typeof buildMobileHarness>;
  }) => Promise<void>,
) {
  const harness = buildMobileHarness();
  const calls: unknown[] = [];
  const caps: string[] = [];
  const chunks: string[] = [];
  const address = new AuthorityAddressService({
    enabled: options.enabled ?? true,
    client: {
      reverseGeocode: async (payload: unknown) => {
        calls.push(payload);
        return options.upstream
          ? options.upstream()
          : { ResultItems: [{ Title: "Título", Address: { Street: "Avenida do Porto", AddressNumber: "1240", District: "Centro", Locality: "Santos" } }] };
      },
    },
    consumeCap: async ({ tenantId }) => {
      caps.push(tenantId);
      return options.cap ?? true;
    },
  });
  const logDestination = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(String(chunk));
      done();
    },
  });
  const app = createPortalApp({
    authorityMobileRouter: createAuthorityMobileRouter(async () => harness.service, undefined, undefined, async () => address),
    logDestination,
  });
  const server = app.listen(0);
  try {
    const base = await getBaseUrl(server);
    let seeded = 0;
    await run({
      harness,
      calls,
      caps,
      logs: () => chunks.join(""),
      post: (body, session) =>
        request(base, PATH, { method: "POST", body, headers: session ? { "x-authority-session": session } : {} }),
      session: async (accepted) => {
        seeded += 1;
        const username = `orgao.${seeded}`;
        const id = await seedCredential(harness.repo, harness.tenantId, { username, password: PASSWORD });
        const token = await mintAuthoritySession(harness.service, { username, password: PASSWORD, ip: "203.0.113.9" });
        if (accepted) {
          const { AUTHORITY_LOCATION_NOTICE_VERSION } = await import("../src/modules/authority/authority-location-notice.js");
          await harness.repo.acceptLocationNotice({
            tenantId: harness.tenantId,
            id,
            version: AUTHORITY_LOCATION_NOTICE_VERSION,
            acceptedAt: new Date(),
            logEntry: { tenantId: harness.tenantId, portal: "AUTHORITY", action: "LOCATION_NOTICE_ACCEPTED", outcome: "ACCEPTED", occurredAt: new Date() } as never,
          });
        }
        return token;
      },
    });
  } finally {
    await closeServer(server);
  }
}

test("sem sessão: 401 e nenhuma consulta", async () => {
  await withRoute({}, async ({ post, calls, caps }) => {
    assert.equal((await post(POSITION)).status, 401);
    assert.equal((await post(POSITION, "nada")).status, 401);
    assert.equal(calls.length + caps.length, 0);
  });
});

test("aviso de localização pendente: 403 e nenhuma consulta", async () => {
  await withRoute({}, async ({ post, session, calls, caps }) => {
    const response = await post(POSITION, await session(false));
    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, "LOCATION_NOTICE_REQUIRED");
    assert.equal(calls.length + caps.length, 0);
  });
});

test("credencial suspensa depois do login: 401 e nenhuma consulta", async () => {
  await withRoute({}, async ({ post, session, calls, harness }) => {
    const token = await session(true);
    const [credential] = await harness.repo.list(harness.tenantId);
    await harness.repo.updateStatus(harness.tenantId, credential!.id, "SUSPENDED");
    assert.equal((await post(POSITION, token)).status, 401);
    assert.equal(calls.length, 0);
  });
});

test("posição inválida: 400 e nenhuma consulta", async () => {
  await withRoute({}, async ({ post, session, calls, caps }) => {
    const token = await session(true);
    for (const body of [
      {},
      { latitude: -23.5 },
      { latitude: "-23.5", longitude: "-46.6" },
      { latitude: 91, longitude: 0 },
      { latitude: 0, longitude: 181 },
      { latitude: null, longitude: null },
      { ...POSITION, tenant_id: "outra" },
      [POSITION.latitude, POSITION.longitude],
    ]) {
      assert.equal((await post(body, token)).status, 400, JSON.stringify(body));
    }
    assert.equal(calls.length + caps.length, 0);
  });
});

test("desligada: sem endereço, sem gastar teto e sem chamar o provedor", async () => {
  await withRoute({ enabled: false }, async ({ post, session, calls, caps }) => {
    const response = await post(POSITION, await session(true));
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data, { address: null, reason: "disabled" });
    assert.equal(calls.length + caps.length, 0);
  });
});

test("teto do dia esgotado: sem endereço e sem chamar o provedor", async () => {
  await withRoute({ cap: false }, async ({ post, session, calls }) => {
    const response = await post(POSITION, await session(true));
    assert.deepEqual(response.body.data, { address: null, reason: "daily_cap" });
    assert.equal(calls.length, 0);
  });
});

test("ligada: devolve o endereço, pede guarda ao provedor e usa a organização da sessão", async () => {
  await withRoute({}, async ({ post, session, calls, caps, harness, logs }) => {
    const before = harness.accessLog;
    const response = await post(POSITION, await session(true));
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data, { address: "Avenida do Porto, 1240, Centro, Santos" });
    assert.deepEqual(caps, [harness.tenantId]);
    assert.deepEqual(calls, [
      { QueryPosition: [POSITION.longitude, POSITION.latitude], Language: "pt-BR", MaxResults: 1, IntendedUse: "Storage" },
    ]);
    // Nem a posição nem o endereço vão a log ou à trilha do portal.
    const trail = logs() + JSON.stringify(before);
    for (const secret of ["23.556789", "46.654321", "Avenida do Porto"]) assert.ok(!trail.includes(secret), secret);
    assert.ok(logs().includes(PATH), "o registro do pedido HTTP existe, sem a posição");
  });
});

test("provedor fora: responde sem endereço, sem erro e sem a posição no log", async () => {
  await withRoute(
    { upstream: async () => { throw new Error(`falhou em ${POSITION.latitude}`); } },
    async ({ post, session, logs }) => {
      const response = await post(POSITION, await session(true));
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.data, { address: null, reason: "unavailable" });
      assert.ok(!logs().includes("23.556789"));
    },
  );
});

test("de fábrica: consulta desligada e teto zero", async () => {
  assert.equal(env.AWS_LOCATION_REVERSE_GEOCODE_ENABLED, false);
  assert.equal(env.AWS_LOCATION_CAP_REVERSE_GEOCODE_PER_TENANT_DAY, 0);
  assert.equal(env.AWS_LOCATION_CAP_REVERSE_GEOCODE_GLOBAL_DAY, 0);
  const result = await createDefaultAuthorityAddressService().lookup({ tenantId: "organizacao", credentialId: "credencial" }, POSITION);
  assert.deepEqual(result, { address: null, reason: "disabled" });
});

test("o cliente fala com a consulta de posição do provedor por POST", async () => {
  const seen: { url: string; method?: string; body?: unknown }[] = [];
  const client = new AmazonLocationClient({
    region: "sa-east-1",
    serverKey: "chave-de-teste",
    fetchImpl: async (input, init) => {
      seen.push({ url: String(input), method: init?.method, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ResultItems: [] }), { status: 200 });
    },
  });
  await client.reverseGeocode({ QueryPosition: [1, 2] });
  assert.equal(seen[0]!.method, "POST");
  assert.ok(seen[0]!.url.startsWith("https://places.geo.sa-east-1.amazonaws.com/v2/reverse-geocode?"));
  assert.deepEqual(seen[0]!.body, { QueryPosition: [1, 2] });
});

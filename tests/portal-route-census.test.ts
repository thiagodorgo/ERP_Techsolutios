import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { before } from "node:test";

import { collectPortalRouteCensus } from "../scripts/owner-portal-route-census.mjs";
import { instalarRegistroDeCaminhos, percorrerApp } from "./helpers/route-walk.js";

instalarRegistroDeCaminhos();

const CLOSED_PORTAL_ROTAS: string[] = JSON.parse(
  readFileSync(new URL("./fixtures/owner-portal-routes.json", import.meta.url), "utf8"),
);

const CLOSED_SET = new Set(CLOSED_PORTAL_ROTAS);
let rotas: string[] = [];

before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET;
  const { createPortalApp } = await import("../src/portal-app.js");
  rotas = collectPortalRouteCensus(createPortalApp());
});

test("B-M2: o portal monta exatamente as 57 rotas fechadas", () => {
  assert.equal(rotas.length, 57, `rotas enumeradas: ${rotas.length}`);
  assert.deepEqual(rotas, CLOSED_PORTAL_ROTAS);
});

test("B-M2: /legacy-archive é middleware, nunca rota", async () => {
  const { createPortalApp } = await import("../src/portal-app.js");
  const percurso = percorrerApp(createPortalApp());
  const legacy = percurso.mwComCaminho.filter((item) => item.path === "/portal/v1/authority/legacy-archive");
  assert.equal(legacy.length, 1);
  assert.ok(!rotas.some((route) => route.endsWith("/legacy-archive")));
});

test("B-M2 controle: rota anônima nova sai do censo fechado", async () => {
  const { createPortalApp } = await import("../src/portal-app.js");
  const { createAuthorityMobileRouter } = await import("../src/modules/authority/index.js");
  const router = createAuthorityMobileRouter(undefined);
  router.post("/zz-anonima", (_request: unknown, response: { status: (code: number) => unknown }) =>
    response.status(200),
  );
  const vivas = collectPortalRouteCensus(createPortalApp({ authorityMobileRouter: router }));
  assert.deepEqual(vivas.filter((route) => !CLOSED_SET.has(route)), ["POST /portal/v1/authority-mobile/zz-anonima"]);
});

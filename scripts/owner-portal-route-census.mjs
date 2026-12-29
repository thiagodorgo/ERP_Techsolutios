// Run with node --import tsx scripts/owner-portal-route-census.mjs [--gravar].
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { instalarRegistroDeCaminhos, percorrerApp } from "../tests/helpers/route-walk.ts";

const snapshot = new URL("../tests/fixtures/owner-portal-routes.json", import.meta.url);

export function collectPortalRouteCensus(app) {
  const { rotas, semCaminho } = percorrerApp(app);
  assert.deepEqual(semCaminho, [], "O censo precisa identificar o caminho de todas as rotas e camadas");
  return [...new Set(rotas.map(({ method, path }) => `${method} ${path}`))].sort();
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const gravar = args.length === 1 && args[0] === "--gravar";
  if (args.length !== 0 && !gravar) {
    throw new Error("Uso: node --import tsx scripts/owner-portal-route-census.mjs [--gravar]");
  }

  process.env.NODE_ENV = "test";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  delete process.env.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET;

  instalarRegistroDeCaminhos();
  const { createPortalApp } = await import("../src/portal-app.ts");
  const routes = collectPortalRouteCensus(createPortalApp());
  if (gravar) {
    writeFileSync(snapshot, JSON.stringify(routes, null, 2) + "\n", "utf8");
  } else {
    assert.deepEqual(routes, JSON.parse(readFileSync(snapshot, "utf8")));
  }
  console.log(`${routes.length} rotas do portal`);
}

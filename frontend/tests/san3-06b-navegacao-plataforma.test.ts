import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { getCloudCostSummary } from "../src/modules/platform/cloud-billing/cloud-billing.service";
import { getPlatformTenantById, listPlatformTenants } from "../src/modules/platform/platform.service";
import { platformNavigation } from "../src/navigation/platformNavigation";
import { filterNavigationItems } from "../src/navigation/types";

const FRONTEND = fileURLToPath(new URL("../", import.meta.url));
const REPO = path.dirname(FRONTEND);

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const target = path.join(directory, name);
    return statSync(target).isDirectory() ? filesUnder(target) : [target];
  });
}

test("T38 navegação da plataforma usa rótulos de negócio e libera telas ligadas", () => {
  const labels = platformNavigation.map((item) => item.label);
  assert.equal(labels.includes("Visão Geral"), true);
  assert.equal(labels.includes("Organizações"), true);
  assert.equal(labels.includes("Planos e Módulos"), true);
  assert.equal(labels.includes("Saúde do Sistema"), true);
  assert.equal(labels.some((label) => label.includes("Tenant") || label.includes("Health")), false);
  assert.equal(platformNavigation.find((item) => item.path === "/platform/overview")?.status, undefined);
  assert.equal(platformNavigation.find((item) => item.path === "/platform/health")?.status, undefined);
  const visible = filterNavigationItems({ roles: ["Super Admin"], permissions: [], mode: "platform", scope: "platform" }, platformNavigation).map((item) => item.path);
  assert.equal(visible.includes("/platform/overview"), true);
  assert.equal(visible.includes("/platform/health"), true);
});

test("T39 modo demonstração é vazio e só config/env.ts lê o interruptor", async () => {
  process.env.VITE_USE_MOCKS = "true";
  try {
    assert.deepEqual(await listPlatformTenants(), []);
    await assert.rejects(() => getPlatformTenantById("x"), /Ação indisponível no modo demonstração/);
    const summary = await getCloudCostSummary();
    assert.equal(summary.source, "mock");
    assert.equal(summary.data, null);
    const hits = filesUnder(path.join(FRONTEND, "src"))
      .filter((file) => /\.(ts|tsx)$/.test(file))
      .filter((file) => readFileSync(file, "utf8").includes('readFrontendEnv("VITE_USE_MOCKS"'))
      .map((file) => path.relative(FRONTEND, file).replace(/\\/g, "/"));
    assert.deepEqual(hits, ["src/config/env.ts"]);
  } finally {
    process.env.VITE_USE_MOCKS = "";
  }
});

test("T40 módulos não vaza código interno e inventário registra os 105 endpoints", () => {
  const source = readFileSync(path.join(FRONTEND, "src/modules/platform/pages/PlatformTenantModulesPage.tsx"), "utf8");
  assert.match(source, /Módulos não encontrados/);
  assert.match(source, /Plano: \{planName\}/);
  assert.match(source, /subscription === null \? null/);
  assert.doesNotMatch(source, /P0\d|planLabel|tenant\.plan|["']starter["']/);
  const output = execFileSync(process.execPath, [path.join(REPO, "scripts/san3-06b-endpoints-de-plataforma.mjs"), REPO], { encoding: "utf8", timeout: 120_000 });
  // B-ASS-09 (F6): 53 → 63, as 10 rotas da visão de custo, do câmbio e dos grupos (`/api/v1/platform/billing/overview`, `/fx-rates`, `/economic-groups`).
  // B-ASS-08c2 (F11): 70 → 72, as 2 rotas novas (`POST …/statements/:statementId/invoice` e `GET …/invoices/backlog`).
  // B-ASS-08c3 (F-I1): 72 → 77, as 4 rotas do provedor e a confirmação do cancelamento conferido.
  // B-GRUPO-GESTOR-1a (FM): 77 → 80, as 3 rotas de gestores do grupo (GET/POST `…/economic-groups/:groupId/managers`, DELETE `…/managers/:managerId`).
  // B-LEG-M05-11 F2: 80 → 85, GET/POST de tarifas, GET/listagem e GET/detalhe de reconciliação, POST de decisão. 85 → 86, reenvio do convite do administrador.
  // 86 → 92, acesso à frota da organização (GET, PUT, DELETE) e serviços adicionais da cobrança (GET, POST, PATCH).
  // B-LEG-M05-01, EF2-06 e EF2-07: 92 → 97 com as cinco rotas de configuração comercial.
  // 97 → 98, a margem por veículo da plataforma (GET `/api/v1/platform/vehicle-margins`, `platform:billing:read`).
  // 98 → 101, os confirmadores de troca de provedor da organização (GET, POST e POST de revogação).
  // 101 → 103, a configuração do Connect de veículos (GET e o POST do teste de conexão).
  // 103 → 105, o mapa do app por grupo econômico (GET e PUT /platform/mobile-navigation).
  assert.match(output, /^# endpoints sob \/api\/v1\/platform = 105$/m);
  const confirmers = output.split(/\r?\n/).filter((line) => line.includes("/provider-change-confirmers")).map((line) => {
    const [endpoint, permission] = line.split("|");
    return `${endpoint!.trim().replace(/\s+/g, " ")} | ${permission!.trim()}`;
  });
  assert.deepEqual(confirmers, [
    "GET /api/v1/platform/tenants/:tenantId/provider-change-confirmers | platform:tenants:read",
    "POST /api/v1/platform/tenants/:tenantId/provider-change-confirmers | platform:users:create_admin",
    "POST /api/v1/platform/tenants/:tenantId/provider-change-confirmers/:confirmerId/revoke | platform:users:create_admin",
  ]);
  const rate = "/api/v1/platform/tenants/:tenantId/payout-share-rate";
  const rateRoutes = output.split(/\r?\n/).filter((line) => line.includes(rate)).map((line) => {
    const [endpoint, permission] = line.split("|");
    assert.equal(permission?.trim(), "platform:payout-share:manage");
    return endpoint!.trim().replace(/\s+/g, " ");
  });
  assert.deepEqual(rateRoutes.sort(), [
    `GET ${rate}`,
    `GET ${rate}/versions`,
    `POST ${rate}/versions`,
    `POST ${rate}/versions/:rateId/activate`,
    `POST ${rate}/versions/:rateId/contract-approval`,
  ]);
});

import { seedMemoryDailyPricing } from "./helpers/daily-pricing.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M03-03a — T-08/A-08 do plano v3: o perfil normativo LÊ e GRAVA o modelo DATE_BASED e as duas regras de
// data da R-6, pelas rotas reais (memória), com as duas recusas do validador:
//   422 daily_date_rules_require_date_model          — regra de data ligada com modelo que não é DATE_BASED;
//   422 daily_date_rules_combination_not_supported   — as duas regras ligadas juntas (combinação NÃO medida no
//                                                      legado, §11 do plano: o perfil não aceita gravar).
// O PATCH valida a combinação RESULTANTE (entrada explícita ?? valor atual), então trocar o modelo sem desligar a
// regra também é recusado. Completam o T-08 o 403 sem a permissão da ação e o 404 de perfil de outra organização.

const READ = "jurisdiction:read";
const CREATE = "jurisdiction:create";
const UPDATE = "jurisdiction:update";
const PROFILE_PATH = "/api/v1/jurisdiction-profiles";

test("T-08/A-08 (POST+GET): DATE_BASED com a regra de meia-noite grava e volta na leitura, com rótulo próprio", async () => {
  await withProfileApi(async ({ baseUrl, tenantA }) => {
    const created = await postProfile(baseUrl, tenantA, [CREATE, READ], {
      daily_model: "DATE_BASED",
      daily_date_midnight_rule: true,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.dailyModel, "DATE_BASED");
    assert.equal(created.body.data.dailyModelLabel, "Por data");
    assert.equal(created.body.data.dailyDateMidnightRule, true);
    assert.equal(created.body.data.dailyDateOvernightRule, false);

    const read = await requestJson(baseUrl, `${PROFILE_PATH}/${created.body.data.id}`, {
      headers: headers(tenantA, [READ]),
    });
    assert.equal(read.status, 200);
    assert.equal(read.body.data.dailyModel, "DATE_BASED");
    assert.equal(read.body.data.dailyDateMidnightRule, true);
    assert.equal(read.body.data.dailyDateOvernightRule, false);
  });
});

test("T-08/A-08 (POST): a regra de pernoite grava sozinha; as duas desligadas vêm falsas (nada retroage, A-05)", async () => {
  await withProfileApi(async ({ baseUrl, tenantA }) => {
    const overnight = await postProfile(baseUrl, tenantA, [CREATE, READ], {
      daily_model: "DATE_BASED",
      daily_date_overnight_rule: true,
    });
    assert.equal(overnight.status, 201, JSON.stringify(overnight.body));
    assert.equal(overnight.body.data.dailyDateOvernightRule, true);
    assert.equal(overnight.body.data.dailyDateMidnightRule, false);

    const semRegras = await postProfile(baseUrl, tenantA, [CREATE, READ], { daily_model: "ROLLING_24H" });
    assert.equal(semRegras.status, 201, JSON.stringify(semRegras.body));
    assert.equal(semRegras.body.data.dailyModel, "ROLLING_24H");
    assert.equal(semRegras.body.data.dailyDateMidnightRule, false);
    assert.equal(semRegras.body.data.dailyDateOvernightRule, false);
  });
});

test("T-08/R-6 (POST): regra de data com modelo que não é DATE_BASED → 422 daily_date_rules_require_date_model", async () => {
  await withProfileApi(async ({ baseUrl, tenantA }) => {
    for (const model of ["ROLLING_24H", "CALENDAR"]) {
      for (const rule of ["daily_date_midnight_rule", "daily_date_overnight_rule"]) {
        const refused = await postProfile(baseUrl, tenantA, [CREATE, READ], { daily_model: model, [rule]: true });
        assert.equal(refused.status, 422, `${model} + ${rule}: ${JSON.stringify(refused.body)}`);
        assert.equal(refused.body.error.code, "JURISDICTION_INVALID");
        assert.equal(refused.body.error.reason, "daily_date_rules_require_date_model");
      }
    }
  });
});

test("T-08/R-6 (POST): as duas regras ligadas → 422 daily_date_rules_combination_not_supported", async () => {
  await withProfileApi(async ({ baseUrl, tenantA }) => {
    const refused = await postProfile(baseUrl, tenantA, [CREATE, READ], {
      daily_model: "DATE_BASED",
      daily_date_midnight_rule: true,
      daily_date_overnight_rule: true,
    });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(refused.body.error.reason, "daily_date_rules_combination_not_supported");
  });
});

test("T-08/R-6 (PATCH): valida a combinação RESULTANTE — trocar o modelo sem desligar a regra é recusado", async () => {
  await withProfileApi(async ({ baseUrl, tenantA }) => {
    const profileId = await createProfile(baseUrl, tenantA, { daily_model: "DATE_BASED", daily_date_midnight_rule: true });

    const refused = await requestJson(baseUrl, `${PROFILE_PATH}/${profileId}`, {
      method: "PATCH",
      headers: headers(tenantA, [UPDATE, READ]),
      body: { daily_model: "CALENDAR" },
    });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(refused.body.error.reason, "daily_date_rules_require_date_model");

    const untouched = await requestJson(baseUrl, `${PROFILE_PATH}/${profileId}`, { headers: headers(tenantA, [READ]) });
    assert.equal(untouched.body.data.dailyModel, "DATE_BASED", "a edição recusada não mudou nada");
    assert.equal(untouched.body.data.dailyDateMidnightRule, true);
  });
});

test("T-08/R-6 (PATCH): desligar a regra e trocar o modelo na mesma edição passa; ligar as duas é recusado", async () => {
  await withProfileApi(async ({ baseUrl, tenantA }) => {
    const profileId = await createProfile(baseUrl, tenantA, { daily_model: "DATE_BASED", daily_date_midnight_rule: true });

    const accepted = await requestJson(baseUrl, `${PROFILE_PATH}/${profileId}`, {
      method: "PATCH",
      headers: headers(tenantA, [UPDATE, READ]),
      body: { daily_model: "CALENDAR", daily_date_midnight_rule: false },
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.data.dailyModel, "CALENDAR");
    assert.equal(accepted.body.data.dailyDateMidnightRule, false);

    const backToDate = await requestJson(baseUrl, `${PROFILE_PATH}/${profileId}`, {
      method: "PATCH",
      headers: headers(tenantA, [UPDATE, READ]),
      body: { daily_model: "DATE_BASED", daily_date_overnight_rule: true },
    });
    assert.equal(backToDate.status, 200, JSON.stringify(backToDate.body));

    const refused = await requestJson(baseUrl, `${PROFILE_PATH}/${profileId}`, {
      method: "PATCH",
      headers: headers(tenantA, [UPDATE, READ]),
      body: { daily_date_midnight_rule: true },
    });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(refused.body.error.reason, "daily_date_rules_combination_not_supported");
  });
});

test("T-08/A-32 (403): POST sem jurisdiction:create e PATCH sem jurisdiction:update → 403 permission_required", async () => {
  await withProfileApi(async ({ baseUrl, tenantA }) => {
    const post = await postProfile(baseUrl, tenantA, [READ], { daily_model: "DATE_BASED" });
    assert.equal(post.status, 403, JSON.stringify(post.body));
    assert.equal(post.body.error.reason, "permission_required");

    const profileId = await createProfile(baseUrl, tenantA, { daily_model: "DATE_BASED" });
    const patch = await requestJson(baseUrl, `${PROFILE_PATH}/${profileId}`, {
      method: "PATCH",
      headers: headers(tenantA, [READ]),
      body: { daily_date_midnight_rule: true },
    });
    assert.equal(patch.status, 403, JSON.stringify(patch.body));
    assert.equal(patch.body.error.reason, "permission_required");

    const stillThere = await requestJson(baseUrl, `${PROFILE_PATH}/${profileId}`, { headers: headers(tenantA, [READ]) });
    assert.equal(stillThere.body.data.dailyDateMidnightRule, false, "o 403 não gravou nada");
  });
});

test("T-08/A-32 (404): perfil de outra organização não é lido nem editado", async () => {
  await withProfileApi(async ({ baseUrl, tenantA, tenantB }) => {
    const profileId = await createProfile(baseUrl, tenantB, { daily_model: "DATE_BASED", daily_date_midnight_rule: true });

    const read = await requestJson(baseUrl, `${PROFILE_PATH}/${profileId}`, { headers: headers(tenantA, [READ]) });
    assert.equal(read.status, 404, JSON.stringify(read.body));
    assert.equal(read.body.error.reason, "not_found");

    const patch = await requestJson(baseUrl, `${PROFILE_PATH}/${profileId}`, {
      method: "PATCH",
      headers: headers(tenantA, [UPDATE, READ]),
      body: { daily_date_overnight_rule: true },
    });
    assert.equal(patch.status, 404, JSON.stringify(patch.body));

    const list = await requestJson(baseUrl, PROFILE_PATH, { headers: headers(tenantA, [READ]) });
    assert.equal(list.status, 200);
    const ids = (list.body.data?.items ?? list.body.data ?? []) as { id?: string }[];
    assert.equal(
      (Array.isArray(ids) ? ids : []).some((item) => item?.id === profileId),
      false,
      "a lista da organização A não mostra o perfil da B",
    );
  });
});

// ---------- harness (molde de tests/leg-m04-02a-title-access-routes.test.ts) ----------

type ProfileApiContext = {
  readonly baseUrl: string;
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
};

async function withProfileApi(callback: (context: ProfileApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [{ createApp }, { resetJurisdictionRuntimeForTests }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] =
    await Promise.all([
      import("../src/app.js"),
      import("../src/modules/jurisdiction/jurisdiction.service.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);

  resetJurisdictionRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização M03 03a A", modules: ["dashboard"] });
  const tenantB = core.createTenant({ name: "Organização M03 03a B", modules: ["dashboard"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);

  try {
    await seedMemoryDailyPricing(tenantA.id);
    await seedMemoryDailyPricing(tenantB.id);
    await callback({ baseUrl: await getBaseUrl(server), tenantA, tenantB });
  } finally {
    await closeServer(server);
    resetJurisdictionRuntimeForTests();
  }
}

function profileBody(extra: Record<string, unknown>): Record<string, unknown> {
  // O nome do perfil é único por organização (409 duplicate_name): cada criação recebe um nome próprio.
  return { name: `Perfil diária por data ${randomUUID()}`, appliesToAllYards: true, scope: "PUBLIC_AGREEMENT", ...extra };
}

function headers(tenant: Tenant, permissions: readonly string[]): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": randomUUID(),
    "x-role": "tenant_admin",
    "x-permissions": permissions.join(","),
  };
}

async function postProfile(baseUrl: string, tenant: Tenant, permissions: readonly string[], extra: Record<string, unknown>) {
  return requestJson(baseUrl, PROFILE_PATH, { method: "POST", headers: headers(tenant, permissions), body: profileBody(extra) });
}

async function createProfile(baseUrl: string, tenant: Tenant, extra: Record<string, unknown>): Promise<string> {
  const created = await postProfile(baseUrl, tenant, [CREATE, READ], extra);
  assert.equal(created.status, 201, `criação do perfil falhou: ${JSON.stringify(created.body)}`);
  return created.body.data.id as string;
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as any) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
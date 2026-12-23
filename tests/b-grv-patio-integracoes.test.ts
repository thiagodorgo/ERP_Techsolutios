// B-GRV-PATIO-INTEGRACOES (sem banco, job `backend`) — no MVP o pátio só recebe por baixa manual auditada
// (maquininha). A configuração livre da organização (`tenant_settings`) não guarda credencial nem integração
// de pagamento: gestor e auditor leem tudo o que está ali (RBAC_MATRIX), e a API própria por pátio é pós-MVP.
//   GRV-PI-01 — chave de credencial/integração recusa 422 `integration_credential_not_supported` e nada é gravado;
//   GRV-PI-02 — as chaves em uso seguem aceitas; a recusa vem antes da validação do valor; a rota HTTP responde igual.
// ORÁCULO INDEPENDENTE (errata E-04 da crítica): as listas abaixo são LITERAIS deste teste. Ele NÃO importa os
// conjuntos da implementação, para que tirar um termo da implementação deixe este teste vermelho.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import {
  createMemoryTenantSettingService,
  resetTenantSettingRuntimeForTests,
} from "../src/modules/tenant-settings/tenant-setting.service.js";
import { TenantSettingError, type TenantSettingActorContext } from "../src/modules/tenant-settings/tenant-setting.types.js";

const SEGMENTOS_DE_CREDENCIAL = [
  "secret",
  "secrets",
  "token",
  "tokens",
  "password",
  "passwd",
  "senha",
  "credential",
  "credentials",
  "apikey",
  "privatekey",
  "webhook",
  "certificate",
  "certificado",
] as const;
const PARES_DE_CREDENCIAL = [
  ["api", "key"],
  ["private", "key"],
  ["access", "key"],
  ["client", "secret"],
] as const;
const NAMESPACES_DE_INTEGRACAO = ["payment", "payments", "gateway", "integration", "integrations", "provider"] as const;

const EXEMPLOS_DO_PLANO = [
  "payment.api_key",
  "yard.patio_sul.gateway_token",
  "integration.nfse.password",
  "fiscal.certificado",
  "organization.client_secret",
  "provider.stripe",
] as const;

const CHAVES_EM_USO = [
  "organization.theme",
  "organization.currency",
  "organization.timezone",
  "organization.business_name",
  "finance.unreconcile_delegated_to_finance",
  "reports.stock_valuation_daily_cap_days",
] as const;

const VALOR_DAS_CHAVES_EM_USO: Readonly<Record<string, string>> = {
  "finance.unreconcile_delegated_to_finance": "true",
  "reports.stock_valuation_daily_cap_days": "31",
};

function actor(tenantId = randomUUID()): TenantSettingActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["tenant_admin"],
    permissions: ["tenant_settings:read", "tenant_settings:update"],
  };
}

function service() {
  resetTenantSettingRuntimeForTests();
  return createMemoryTenantSettingService();
}

function isCredentialRefusal(error: unknown): boolean {
  return (
    error instanceof TenantSettingError &&
    error.statusCode === 422 &&
    error.code === "TENANT_SETTING_INVALID" &&
    error.reason === "integration_credential_not_supported"
  );
}

function isNotFound(error: unknown): boolean {
  return error instanceof TenantSettingError && error.statusCode === 404 && error.reason === "not_found";
}

// Gera, a partir das listas literais, uma chave por termo em posições diferentes (início, meio, fim; com `.` e `_`).
function chavesGeradas(): string[] {
  const keys: string[] = [...EXEMPLOS_DO_PLANO];
  for (const segment of SEGMENTOS_DE_CREDENCIAL) {
    keys.push(`organization.${segment}`, `yard.patio_a.${segment}_value`, `x_${segment}.z`);
  }
  for (const [first, second] of PARES_DE_CREDENCIAL) {
    keys.push(`organization.${first}_${second}`, `x.${first}.${second}`, `${first}_${second}.y`);
  }
  for (const namespace of NAMESPACES_DE_INTEGRACAO) {
    keys.push(namespace, `${namespace}.mode`, `${namespace}_x.mode`);
  }
  return keys;
}

test("GRV-PI-01 chave de credencial ou de integração de pagamento recusa 422 e nada é gravado", async () => {
  const svc = service();
  const ctx = actor();
  const keys = chavesGeradas();
  assert.ok(keys.length >= 6 + 14 * 3 + 4 * 3 + 6 * 3, "todas as entradas das listas literais geraram chave");
  for (const key of keys) {
    await assert.rejects(() => svc.upsert(ctx, key, { value: "sk_live_valor_que_nao_pode_ficar_aqui" }), isCredentialRefusal, `PUT ${key} deveria recusar 422`);
    await assert.rejects(() => svc.get(ctx, key), isNotFound, `GET ${key} deveria continuar 404`);
  }
  const listed = await svc.list(ctx, {});
  assert.equal(listed.total, 0, "nenhuma chave recusada ficou gravada");
});

test("GRV-PI-02 chaves em uso seguem aceitas e a recusa vem antes do valor", async () => {
  const svc = service();
  const ctx = actor();
  for (const key of CHAVES_EM_USO) {
    const saved = await svc.upsert(ctx, key, { value: VALOR_DAS_CHAVES_EM_USO[key] ?? "valor" });
    assert.equal(saved.key, key);
  }
  // Termos parecidos que NÃO são segmento inteiro continuam aceitos (o corte é por segmento, não por substring).
  for (const key of ["organization.tokenized_layout", "reports.passwordless_hint", "organization.keyboard_layout", "fleet.provider_name"]) {
    const saved = await svc.upsert(ctx, key, { value: "v" });
    assert.equal(saved.key, key);
  }
  // A recusa por chave vem ANTES do valor: valor vazio ou ausente dá 422, não 400 required_value.
  for (const body of [{ value: "" }, {}, { value: 42 }]) {
    await assert.rejects(() => svc.upsert(ctx, "payment.api_key", body), isCredentialRefusal);
  }
  // Formato inválido continua 400 invalid_key (a recusa nova vem DEPOIS do parseKey).
  await assert.rejects(
    () => svc.upsert(ctx, "Payment.api_key", { value: "v" }),
    (error: unknown) => error instanceof TenantSettingError && error.statusCode === 400 && error.reason === "invalid_key",
  );

  await withTenantSettingsApi(async ({ baseUrl, headers }) => {
    const put = await requestJson(baseUrl, "/api/v1/tenant-settings/payment.api_key", {
      method: "PUT",
      headers,
      body: { value: "sk_live_valor_que_nao_pode_ficar_aqui" },
    });
    assert.equal(put.status, 422);
    assert.equal(put.body?.error?.code ?? put.body?.code, "TENANT_SETTING_INVALID");
    assert.equal(put.body?.error?.reason ?? put.body?.reason, "integration_credential_not_supported");
    assert.ok(!JSON.stringify(put.body).includes("sk_live_valor_que_nao_pode_ficar_aqui"), "a resposta não ecoa o valor");
    assert.ok(!JSON.stringify(put.body).includes("payment.api_key"), "a resposta não ecoa a chave");
    const get = await requestJson(baseUrl, "/api/v1/tenant-settings/payment.api_key", { headers });
    assert.equal(get.status, 404);
    const ok = await requestJson(baseUrl, "/api/v1/tenant-settings/organization.theme", {
      method: "PUT",
      headers,
      body: { value: "enterprise_blue" },
    });
    assert.equal(ok.status, 200);
  });
});

async function withTenantSettingsApi(
  callback: (context: { readonly baseUrl: string; readonly headers: Record<string, string> }) => Promise<void>,
): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetTenantSettingRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "GRV PI" });
  const admin = core.createUser({ tenantId: tenant.id, name: "Admin", email: "grv-pi-admin@example.com", roles: ["tenant_admin"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address() as AddressInfo;
    await callback({
      baseUrl: `http://127.0.0.1:${address.port}`,
      headers: { "x-tenant-id": tenant.id, "x-user-id": admin.id, "x-role": "tenant_admin" },
    });
  } finally {
    await closeServer(server);
    resetTenantSettingRuntimeForTests();
  }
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
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

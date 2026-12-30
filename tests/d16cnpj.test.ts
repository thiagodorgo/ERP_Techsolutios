import test from "node:test";
import assert from "node:assert/strict";
import { lookupReceita, usage, project } from "../src/modules/branches/branch-receita.js";

test("T-R4 invalid DV and T-R7 missing configuration", async () => {
  assert.equal((await lookupReceita({tenantId:"test",userId:"test"}, "00000000000000")).status, 422);
  assert.equal((await lookupReceita({tenantId:"test",userId:"test"}, "11222333000181", {})).status, 503);
});
test("T-R7: sem cada configuração exigida o provedor dublado recebe zero chamadas", async () => {
  const required = ["SERPRO_CNPJ_API_KEY", "SERPRO_CNPJ_BASE_URL"] as const;
  const previous = required.map((name) => [name, process.env[name]] as const);
  let calls = 0;
  try {
    for (const missing of required) {
      process.env.SERPRO_CNPJ_API_KEY = "credencial-sintetica";
      process.env.SERPRO_CNPJ_BASE_URL = "https://example.invalid";
      delete process.env[missing];
      const response = await lookupReceita({ tenantId: "test", userId: "test" }, "11222333000181", {
        provider: async () => { calls += 1; return { status: 503 }; },
      });
      assert.deepEqual(response, {
        status: 503,
        body: { error: { code: "RECEITA_UNAVAILABLE", reason: "provider_not_configured" } },
      });
    }
    assert.equal(calls, 0);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("T-R9 projection and T-R10 threshold", () => {
  assert.deepEqual(project({
    legalName: "Empresa sintética",
    tradeName: "Exemplo",
    qsa: [{ cpf: "dado fora do contrato" }],
    capitalSocial: "dado fora do contrato",
    address: { street: "Rua Exemplo", postalCode: "01000000", token: "dado fora do contrato" },
    primaryCnae: { code: "5223100", description: "Estacionamento", tenant_id: "dado fora do contrato" },
    situation: { status: "BAIXADA", statusDate: "2026-12-27", path: "dado fora do contrato" },
  }), {
    legalName: "Empresa sintética",
    tradeName: "Exemplo",
    address: { street: "Rua Exemplo", number: null, complement: null, district: null, city: null, state: null, postalCode: "01000000", ibgeCode: null },
    primaryCnae: { code: "5223100", description: "Estacionamento" },
    situation: { status: "BAIXADA", statusDate: "2026-12-27" },
  });
  assert.equal(usage(8,10).nearLimit, true);
  assert.equal(usage(7,10).nearLimit, false);
});

import { receitaInput } from "../src/modules/branches/branch-receita-apply.js";

test("T-R16 recusa situação enviada pelo cliente", () => {
  for (const key of ["receitaStatus", "receitaStatusDate", "receitaCheckedAt"]) {
    assert.throws(() => receitaInput({ [key]: "ATIVA" }), { reason: "field_not_accepted" });
  }
  assert.equal(receitaInput({}), undefined);
});

import { receitaFields } from "../src/modules/branches/branch-receita-apply.js";

test("A14/A15 aplica somente FOUND do CNPJ gravado", async () => {
  const cnpj = "11222333000181";
  const row = { status: "FOUND", cnpj, situation_status: "ATIVA",
    situation_status_date: new Date("2026-12-01"), created_at: new Date() };
  const client = { $queryRaw: async () => [row] } as unknown as Parameters<typeof receitaFields>[0];
  const apply = (value: string) => receitaFields(client, "tenant", "id", value);
  assert.equal((await apply(cnpj)).receita_status, "ATIVA");
  await assert.rejects(apply("01020304000183"), { reason: "receita_lookup_mismatch" });
  for (const status of ["PENDING", "FAILED", "NOT_FOUND"]) {
    row.status = status;
    await assert.rejects(apply(cnpj), { reason: "receita_lookup_mismatch" });
  }
});

import { receitaConfig } from "../src/modules/branches/branch-receita.js";

test("configuração de consumo sem ativar provedor externo", () => {
  const cfg = receitaConfig({ SERPRO_CNPJ_MONTHLY_LIMIT: "17", SERPRO_CNPJ_CACHE_TTL_HOURS: "6" });
  assert.equal(cfg.limit, 17);
  assert.equal(cfg.ttlHours, 6);
  assert.equal(cfg.provider, undefined);
  assert.equal(receitaConfig({}).ttlHours, 0);
});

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

test("T-R19 recusa situação enviada pelo cliente", () => {
  for (const key of ["receitaStatus", "receitaStatusDate", "receitaCheckedAt"]) {
    assert.throws(() => receitaInput({ [key]: "ATIVA" }), { reason: "field_not_accepted" });
  }
  assert.equal(receitaInput({}), undefined);
});

import { receitaFields } from "../src/modules/branches/branch-receita-apply.js";

test("T-R17 aplica somente FOUND do CNPJ gravado", async () => {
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

for (const operation of ["create", "update"] as const) {
  test(`T-R18 memória: ${operation} recusa consulta inexistente sem gravar a filial`, async () => {
    const { BranchService } = await import("../src/modules/branches/branch.service.js");
    const { InMemoryBranchRepository } = await import("../src/modules/branches/branch.repository.js");
    const { FILIAL_COMPLETA } = await import("./helpers/filial-completa.js");
    const service = new BranchService(new InMemoryBranchRepository());
    const actor = { tenantId: "organizacao-sintetica", userId: "pessoa-sintetica", roles: [], permissions: [] };
    const original = await service.create(actor, { ...FILIAL_COMPLETA, name: "Filial gravada", code: "GRAVADA" });
    const receitaLookupId = "00000000-0000-4000-8000-000000000005";

    const request = operation === "create"
      ? service.create(actor, { ...FILIAL_COMPLETA, receitaLookupId, name: "Outra filial", code: "OUTRA" })
      : service.update(actor, original.id, { receitaLookupId, name: "Nome que não deve ser salvo" });

    await assert.rejects(request, { statusCode: 404, reason: "not_found" });
    assert.equal((await service.list(actor, {})).total, 1);
    assert.deepEqual(await service.get(actor, original.id), original);
  });
}

test("T-R20 memória (A17): sem receitaLookupId o comportamento anterior fica byte a byte e as colunas novas são NULL", async () => {
  const { BranchService } = await import("../src/modules/branches/branch.service.js");
  const { InMemoryBranchRepository } = await import("../src/modules/branches/branch.repository.js");
  const { FILIAL_COMPLETA } = await import("./helpers/filial-completa.js");
  const service = new BranchService(new InMemoryBranchRepository());
  const actor = { tenantId: "organizacao-sintetica", userId: "pessoa-sintetica", roles: [], permissions: [] };

  const created = await service.create(actor, { ...FILIAL_COMPLETA, name: "Filial legada", code: "LEGADA" });
  // Campos antigos: round-trip byte a byte (o acréscimo das colunas da Receita não altera o que já existia).
  assert.equal(created.name, "Filial legada");
  assert.equal(created.code, "LEGADA");
  assert.equal(created.cnpj, FILIAL_COMPLETA.cnpj);
  assert.equal(created.postalCode, FILIAL_COMPLETA.postalCode);
  assert.equal(created.street, FILIAL_COMPLETA.street);
  assert.equal(created.city, FILIAL_COMPLETA.city);
  assert.equal(created.state, FILIAL_COMPLETA.state);
  // Colunas novas ausentes/neutras na criação sem consulta.
  assert.ok(created.receitaStatus === undefined || created.receitaStatus === null);
  assert.ok(created.receitaStatusDate === undefined || created.receitaStatusDate === null);
  assert.ok(created.receitaCheckedAt === undefined || created.receitaCheckedAt === null);

  // Update sem receitaLookupId também conserva o comportamento anterior.
  const updated = await service.update(actor, created.id, { name: "Filial renomeada" });
  assert.equal(updated.name, "Filial renomeada");
  assert.equal(updated.cnpj, FILIAL_COMPLETA.cnpj);
  assert.ok(updated.receitaStatus === undefined || updated.receitaStatus === null);
  assert.ok(updated.receitaStatusDate === undefined || updated.receitaStatusDate === null);
  assert.ok(updated.receitaCheckedAt === undefined || updated.receitaCheckedAt === null);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";
import { novaPessoa } from "./helpers/work-order-yard.js";
import { lookupReceita } from "../src/modules/branches/branch-receita.js";

test("T-R1/R3/R5/R6 reserva, estorno, cache e teto mensal", async () => {
  const h = await montarSessaoReal(process.env.DATABASE_URL!);
  const saved = { ...process.env };
  try {
    process.env.SERPRO_CNPJ_API_KEY = "fake";
    process.env.SERPRO_CNPJ_BASE_URL = "https://example.invalid";
    const { tenantId } = await novaOrganizacao(h, "d16cnpj");
    const { userId } = await novaPessoa(h, tenantId, "tenant_admin", "empresa");
    const actor = { tenantId, userId };
    const cnpj = "11222333000181";
    let calls = 0;
    const config = {
      limit: 1, ttlHours: 24,
      provider: async () => {
        calls++;
        if (calls === 1) return { status: 503 };
        return { status: 200, result: { cnpj, situation: { status: "ATIVA", statusDate: "2026-10-01" } } };
      },
    };
    assert.equal((await lookupReceita(actor, cnpj, config)).status, 503);
    assert.equal((await lookupReceita(actor, cnpj, config)).status, 200);
    assert.equal((await lookupReceita(actor, cnpj, config)).status, 200);
    assert.equal((await lookupReceita(actor, cnpj, { ...config, ttlHours: 0 })).status, 429);
    assert.equal(calls, 2);
  } finally {
    process.env = saved;
    await desmontarSessaoReal(h);
  }
});

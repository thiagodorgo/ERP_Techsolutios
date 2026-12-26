import assert from "node:assert/strict";
import test from "node:test";
import { CashOutLimitService } from "../src/modules/financial-cash-sessions/cash-out-limit.js";

function harness() {
  const values = new Map<string, string>();
  let writes = 0;
  const uow = { run: async (_tenant: string, work: (ctx: any) => Promise<unknown>) => work({
    lockLimit: async () => {},
    readLimit: async (tenant: string) => values.get(tenant),
    writeLimit: async (tenant: string, _user: string, value: number) => { values.set(tenant, String(value)); writes++; },
  }) };
  return { service: new CashOutLimitService(uow as never), values, getWrites: () => writes };
}
const actor = { tenantId: "a", userId: "u", roles: [], permissions: [] } as const;

test("valor ausente ou inválido usa padrão sem gravar configuração", async () => {
  const h = harness();
  assert.equal(await h.service.read(actor), 5000);
  h.values.set("a", "inválido");
  assert.equal(await h.service.read(actor), 5000);
  assert.equal(h.getWrites(), 0);
});

test("alteração de limite respeita intervalo e separa organizações", async () => {
  const h = harness();
  for (const limit_cents of [99, 1000001, 100.5, -1, "5000"]) {
    await assert.rejects(h.service.write(actor, { limit_cents }), (error: unknown) => (error as { reason?: string }).reason === "cash_out_limit_invalid");
  }
  assert.equal(h.getWrites(), 0);
  assert.equal(await h.service.write(actor, { limit_cents: 100 }), 100);
  assert.equal(await h.service.read(actor), 100);
  assert.equal(await h.service.read({ ...actor, tenantId: "b" }), 5000);
  assert.equal(await h.service.write(actor, { limit_cents: 1000000 }), 1000000);
});

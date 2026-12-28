import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { FineService } from "../src/modules/fines/fine.service.js";
import { InMemoryFineRepository } from "../src/modules/fines/fine.repository.js";
import { DamageService } from "../src/modules/damages/damage.service.js";
import { InMemoryDamageRepository } from "../src/modules/damages/damage.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { UsersReach } from "../src/modules/core-saas/access-scope/user-target-reach.js";

const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [] as const, permissions: [] as const };
const workOrderId = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const scope = (...yards: string[]) => ({ ...resolveUserAccessScope([]), yardIds: new Set(yards) });
const a = randomUUID();
const b = randomUUID();
const both = randomUUID();
const owners = new Map([[a, randomUUID()], [b, randomUUID()], [both, randomUUID()]]);
const body = (id: string) => ({
  vehicle_id: randomUUID(), work_order_id: workOrderId, numero_auto: randomUUID().slice(0, 8), valor: 150, orgao: "DETRAN",
  data_infracao: "2026-06-01T10:00:00.000Z", data: "2026-06-01T10:00:00.000Z",
  gravidade: "moderada", descricao: "Dano na lateral", responsible_operator_profile_id: id,
});

for (const kind of ["multa", "dano"] as const) {
  test(kind === "multa" ? "T-USR-63 multa" : "T-USR-64 dano", async () => {
    const effects: string[] = [];
    const failure = new Error("falha de alcance");
    let broken = false;
    let calls = 0;
    const references = {
      resolveVehicle: async () => true,
      resolveWorkOrder: async (ctx: { tenantId: string }, id: string) => ctx.tenantId === actor.tenantId && id === workOrderId,
      responsibleOwners: async (tenantId: string, ids: readonly string[]) => {
        assert.equal(tenantId, actor.tenantId);
        return ids.flatMap(id => owners.has(id) ? [{ id, userId: owners.get(id)! }] : []);
      },
      reachUsers: async ({ userIds }: { userIds: readonly string[] }): Promise<UsersReach> => {
        calls++;
        if (broken) throw failure;
        return {
          actorScope: scope(yardA),
          scopeOf: id => {
            assert.ok(userIds.includes(id));
            if (id === owners.get(b)) return scope(yardB);
            return id === owners.get(both) ? scope(yardA, yardB) : scope(yardA);
          },
        };
      },
      createResponsibleStatementDebit: async (_: unknown, input: { operatorProfileId: string }) => {
        effects.push(input.operatorProfileId);
      },
      removeResponsibleStatementDebit: async () => { effects.push("remove"); },
    };
    const service = kind === "multa"
      ? new FineService(new InMemoryFineRepository(), references)
      : new DamageService(new InMemoryDamageRepository(), references);
    const missing = { statusCode: 400, reason: "invalid_operator_profile_reference" };
    const denied = { statusCode: 403, reason: "target_not_manageable" };
    await assert.rejects(service.create(actor, body(b)), missing);
    await assert.rejects(service.create(actor, body(randomUUID())), missing);
    await assert.rejects(service.create(actor, body(both)), denied);
    assert.deepEqual(effects, []);
    const record = await service.create(actor, body(a));
    assert.equal(record.responsibleOperatorProfileId, a);
    const expected = kind === "multa" ? [a] : [];
    assert.deepEqual(effects, expected);
    const change = (id: string | null) => service.update(actor, record.id, { responsible_operator_profile_id: id });
    calls = 0;
    await assert.rejects(change(b), missing);
    assert.equal(calls, 1);
    const original = owners.get(a)!;
    owners.set(a, owners.get(both)!);
    try {
      const other = randomUUID();
      owners.set(other, original);
      await assert.rejects(change(other), denied);
      await assert.rejects(change(null), denied);
      broken = true;
      await assert.rejects(change(other), failure);
      await service.update(actor, record.id, { descricao: "Registro atualizado", orgao: "DETRAN-SP" });
      assert.deepEqual(effects, expected);
    } finally {
      owners.set(a, original);
    }
  });
}

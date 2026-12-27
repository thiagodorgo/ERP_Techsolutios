import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryEconomicGroupManagersRepository } from "../src/modules/subscription-billing/economic-groups/economic-group-managers.repository.js";
import { EconomicGroupManagersService } from "../src/modules/subscription-billing/economic-groups/economic-group-managers.service.js";

const GROUP = "00000000-0000-4000-8000-000000000001";
const ORG = "00000000-0000-4000-8000-000000000002";
const USER = "00000000-0000-4000-8000-000000000003";
const IDENTITY = "00000000-0000-4000-8000-000000000004";

function fixture(options: { active?: boolean; inGroup?: boolean } = {}) {
  const repository = new InMemoryEconomicGroupManagersRepository(
    (groupId) => groupId === GROUP,
    async () => options.inGroup === false ? [] : [{
      tenantId: ORG, userId: USER, identityId: IDENTITY, name: "Gestor", organizationName: "Pátio A",
      status: options.active === false ? "inactive" : "active", organizationWideAdmin: true,
      createdAt: new Date("2026-01-01"), memberSince: new Date("2026-01-01"),
    }],
  );
  return { repository, service: new EconomicGroupManagersService(repository, () => new Date("2026-11-22T12:00:00.000Z")) };
}

const initial = { groupId: GROUP, actorUserId: USER };

test("GM-1 · marca e lista pela identidade; a marca única não pode ser revogada", async () => {
  const { service } = fixture();
  const manager = await service.grant(initial);
  assert.equal(manager.identityId, IDENTITY);
  assert.deepEqual(manager.accounts, [{ organizationId: ORG, organizationName: "Pátio A", userId: USER, userName: "Gestor" }]);
  assert.equal((await service.list(GROUP)).length, 1);
  await assert.rejects(service.revoke(GROUP, manager.id, USER), { statusCode: 409, reason: "group_manager_required" });
  assert.deepEqual((await service.list(GROUP)).map((row) => row.id), [manager.id]);
});

test("GM-2 · a mesma identidade não recebe duas marcas ativas no grupo", async () => {
  const { service } = fixture();
  await service.grant(initial);
  await assert.rejects(service.grant(initial), { statusCode: 409, reason: "already_group_manager" });
});

test("GM-3 · pátio fora do grupo e usuário inativo são inelegíveis na sucessão", async () => {
  for (const options of [{ inGroup: false }, { active: false }]) {
    const { service, repository } = fixture(options);
    const selection = { organizationId: ORG, userId: USER, reason: "Regularização" };
    await assert.rejects(service.grant({ ...initial, selection }), { statusCode: 409, reason: "group_manager_origin_invalid" });
    assert.deepEqual(repository.listMarks(GROUP), []);
  }
});

test("GM-4 · grupo ou marca inexistente devolvem 404 sem revelar outro recurso", async () => {
  const { service } = fixture();
  await assert.rejects(service.list("00000000-0000-4000-8000-000000000099"), (error: any) => error?.statusCode === 404);
  await assert.rejects(service.revoke(GROUP, "00000000-0000-4000-8000-000000000098", USER), (error: any) => error?.statusCode === 404);
});

import assert from "node:assert/strict";
import test from "node:test";
import { YardGroupService, type YardGroupRepository } from "../src/modules/yard/yard-group.service.js";

const viaAdapter = (constraint: unknown) => ({ modelName: "YardGroup", driverAdapterError: { cause: { originalCode: "23505", constraint } } });

function serviceFailingWith(meta: unknown): YardGroupService {
  const group = { id: "g", tenantId: "t", name: "antigo", active: true, createdAt: new Date(), updatedAt: new Date() };
  const duplicate = Object.assign(new Error("unique"), { code: "P2002", meta });
  return new YardGroupService({
    findActiveByName: async () => undefined,
    findById: async () => group,
    create: async () => { throw duplicate; },
    rename: async () => { throw duplicate; },
  } as unknown as YardGroupRepository);
}

const actor = { tenantId: "t" };
const actions = (service: YardGroupService) => [() => service.create(actor, { name: "novo" }), () => service.update(actor, "g", { name: "novo" })];

for (const [label, meta] of [
  ["target em lista", { target: ["tenant_id", "name"] }],
  ["adaptador do driver, por campos", viaAdapter({ fields: ["tenant_id", "name"] })],
  ["adaptador do driver, por índice", viaAdapter({ index: "yard_groups_tenant_id_name_active_key" })],
] as const) {
  test(`grupo: corrida de nome único devolve conflito ao criar e renomear (${label})`, async () => {
    for (const action of actions(serviceFailingWith(meta))) {
      await assert.rejects(action, (error: any) => error.statusCode === 409 && error.reason === "duplicate_name");
    }
  });
}

test("grupo: outra restrição única não vira conflito de nome", async () => {
  for (const action of actions(serviceFailingWith(viaAdapter({ fields: ["tenant_id", "id"] })))) {
    await assert.rejects(action, (error: any) => error.code === "P2002");
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { YardGroupService, type YardGroupRepository } from "../src/modules/yard/yard-group.service.js";

test("grupo: corrida de nome único devolve conflito ao criar e renomear", async () => {
  const group = { id: "g", tenantId: "t", name: "antigo", active: true, createdAt: new Date(), updatedAt: new Date() };
  const duplicate = Object.assign(new Error("unique"), { code: "P2002", meta: { target: ["tenant_id", "name"] } });
  const repository = {
    findActiveByName: async () => undefined,
    findById: async () => group,
    create: async () => { throw duplicate; },
    rename: async () => { throw duplicate; },
  } as unknown as YardGroupRepository;
  const service = new YardGroupService(repository);
  const actor = { tenantId: "t" };
  for (const action of [() => service.create(actor, { name: "novo" }), () => service.update(actor, "g", { name: "novo" })]) {
    await assert.rejects(action, (error: any) => error.statusCode === 409 && error.reason === "duplicate_name");
  }
});

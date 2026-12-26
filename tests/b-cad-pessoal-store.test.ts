import assert from "node:assert/strict";
import test from "node:test";
import { MemoryPersonalDataStore } from "../src/modules/account/personal-data.store.js";

test("persistência pessoal isola organização e rejeita CPF repetido", async () => {
  const store = new MemoryPersonalDataStore();
  store.seed({ tenantId: "a", userId: "1", name: "Pessoa Um", email: "um@example.invalid", origin: "legacy" });
  store.seed({ tenantId: "a", userId: "2", name: "Pessoa Dois", email: "dois@example.invalid", origin: "legacy" });
  store.seed({ tenantId: "b", userId: "3", name: "Pessoa Três", email: "tres@example.invalid", origin: "legacy" });
  const data = { cpf: "52998224725", phone: "11999999999", name: "Pessoa Um", email: "um@example.invalid" };
  const saved = await store.patch({ tenantId: "a", userId: "1" }, data);
  assert.equal(saved?.cpf, data.cpf);
  assert.ok(saved?.completedAt);
  await assert.rejects(store.patch({ tenantId: "a", userId: "2" }, data), /cpf_already_used/);
  assert.equal((await store.patch({ tenantId: "b", userId: "3" }, data))?.cpf, data.cpf);
});

test("CPF e telefone não completam cadastro sem confirmação de nome e email", async () => {
  const store = new MemoryPersonalDataStore();
  store.seed({ tenantId: "a", userId: "1", name: "Pessoa Um", email: "um@example.invalid", origin: "legacy" });
  const partial = await store.patch({ tenantId: "a", userId: "1" }, { cpf: "52998224725", phone: "11999999999" });
  assert.equal(partial?.completedAt, null);
});

test("relógio começa uma vez apenas para origem antiga e bloqueia exatamente em 48 horas", async () => {
  const store = new MemoryPersonalDataStore();
  store.seed({ tenantId: "a", userId: "1", name: "Pessoa", email: "um@example.invalid", origin: "legacy" });
  const first = new Date("2026-12-01T12:00:00Z");
  assert.equal((await store.beginSession({ tenantId: "a", userId: "1" }, first))?.bloqueado, false);
  const due = await store.beginSession({ tenantId: "a", userId: "1" }, new Date("2026-12-03T12:00:00Z"));
  assert.equal(due?.prazoEm, "2026-12-03T12:00:00.000Z");
  assert.equal(due?.bloqueado, true);
});

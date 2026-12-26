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

test("falha ao preparar sessão preserva dados antes da conclusão", async () => {
  const store = new MemoryPersonalDataStore();
  store.seed({ tenantId: "a", userId: "1", name: "Pessoa", email: "um@example.invalid", origin: "legacy" });
  const complete = { cpf: "52998224725", phone: "11999999999", name: "Pessoa", email: "um@example.invalid" };
  await assert.rejects(store.patch({ tenantId: "a", userId: "1" }, complete, async () => { throw new Error("assinatura_indisponivel"); }), /assinatura_indisponivel/);
  const after = await store.patch({ tenantId: "a", userId: "1" }, { phone: "11888888888" });
  assert.equal(after?.cpf, null);
  assert.equal(after?.completedAt, null);
});

test("conclusão devolve sessão preparada na mesma operação", async () => {
  const { PersonalDataService } = await import("../src/modules/account/personal-data.service.js");
  const store = new MemoryPersonalDataStore();
  store.seed({ tenantId: "a", userId: "1", name: "Pessoa", email: "um@example.invalid", origin: "legacy" });
  const service = new PersonalDataService(store, async () => ({ accessToken: "nova-sessao", access_token: "nova-sessao", expiresIn: 900, roles: ["tenant_admin"], permissions: [], must_change_password: false }));
  const result = await service.patch({ tenantId: "a", userId: "1" }, { cpf: "52998224725", phone: "11999999999", name: "Pessoa", email: "um@example.invalid" });
  assert.equal(result.completed, true);
  assert.equal(result.session?.accessToken, "nova-sessao");
});

test('violação concorrente do índice de CPF é distinguida da de email', async () => {
  const { isCpfUniqueViolation } = await import('../src/modules/account/personal-data.store.js');
  assert.equal(isCpfUniqueViolation({ code: 'P2002', meta: { modelName: 'User', target: ['tenant_id', 'document_key'] } }), true);
  assert.equal(isCpfUniqueViolation({ code: 'P2002', meta: { modelName: 'User', target: ['tenant_id', 'email'] } }), false);
  assert.equal(isCpfUniqueViolation({ code: 'P2002', meta: { modelName: 'User', driverAdapterError: { cause: { originalMessage: 'duplicate key users_tenant_id_document_key_key' } } } }), true);
});

test('primeiro bloqueio grava auditoria sem dados pessoais', async () => {
  const { personalDataStatusInTransaction } = await import('../src/modules/account/personal-data.store.js');
  const audits: unknown[] = [];
  let queries = 0;
  const tx = { $queryRaw: async () => (++queries === 1 ? [{ origin: 'legacy', cpf: null, phone: null, started_at: new Date('2026-12-01T00:00:00Z'), completed_at: null, name_at: null, email_at: null, blocked_at: null }] : [{ id: '1' }]), auditLog: { create: async (row: unknown) => { audits.push(row); } } };
  const result = await personalDataStatusInTransaction(tx as never, { tenantId: 'a', userId: '1' }, new Date('2026-12-03T00:00:00Z'), false);
  assert.equal(result?.bloqueado, true);
  assert.equal(audits.length, 1);
  assert.equal((audits[0] as { data: { action: string } }).data.action, 'account.personal_data_restricted');
  assert.deepEqual((audits[0] as { data: { metadata: unknown } }).data.metadata, {});
});

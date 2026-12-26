import assert from "node:assert/strict";
import { test } from "node:test";
import { EmailChangeService } from "../src/modules/auth/services/email-change.service.js";

test("endereço inválido produz erro de entrada com status 400", async () => {
  const service = new EmailChangeService({ replace: async () => {}, cancel: async () => {}, confirm: async () => false }, { sendConfirmation: async () => true }, "test-secret-with-at-least-32-characters");
  await assert.rejects(service.request({ tenantId: "org", userId: "other", actorUserId: "admin", newEmail: "inválido" }), (error: any) => error.statusCode === 400 && error.reason === "invalid_email");
});

// O contrato devolve erro de entrada antes de tentar gravar o pedido.

test("pedido próprio é recusado antes de gravar ou enviar", async () => {
  let writes = 0;
  const service = new EmailChangeService({
    replace: async () => { writes++; },
    cancel: async () => {},
    confirm: async () => false,
  }, { sendConfirmation: async () => true }, "test-secret-with-at-least-32-characters");
  await assert.rejects(service.request({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "user", actorUserId: "user", newEmail: "new@example.test" }), /self_change_forbidden/);
  assert.equal(writes, 0);
});

test("pedido grava hash e preserva estado quando entrega está desligada", async () => {
  let saved: any;
  let issued = "";
  const service = new EmailChangeService({
    replace: async (input) => { saved = input; },
    cancel: async () => {},
    confirm: async () => false,
  }, { sendConfirmation: async (input) => { issued = input.token; return false; } }, "test-secret-with-at-least-32-characters");
  const result = await service.request({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "other", actorUserId: "admin", newEmail: " NEW@EXAMPLE.TEST " });
  assert.equal(result.delivery, "not_sent");
  assert.equal(saved.newEmail, "new@example.test");
  assert.equal(saved.tokenHash.length, 64);
  assert.notEqual(saved.tokenHash, issued);
});


test("falha de entrega não desfaz o pedido e retorna envio pendente", async () => {
  let saved = false;
  const service = new EmailChangeService({
    replace: async () => { saved = true; },
    cancel: async () => {},
    confirm: async () => false,
  }, { sendConfirmation: async () => { throw new Error("delivery failed"); } }, "test-secret-with-at-least-32-characters");
  const result = await service.request({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "other", actorUserId: "admin", newEmail: "new@example.test" });
  assert.equal(saved, true);
  assert.equal(result.delivery, "not_sent");
});

test("pedido encaminha aviso ao endereço anterior mesmo quando envio do link falha", async () => {
  const notices: Array<{ email: string; changeId: string }> = [];
  const service = new EmailChangeService({
    replace: async () => ({ previousEmail: "old@example.test", changeId: "change-1" }),
    cancel: async () => {},
    confirm: async () => false,
  }, {
    sendConfirmation: async () => { throw new Error("unavailable"); },
    sendPreviousNotice: async (input: { email: string; changeId: string }) => { notices.push({ email: input.email, changeId: input.changeId }); },
  } as never, "test-secret-with-at-least-32-characters");
  const result = await service.request({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "other", actorUserId: "admin", newEmail: "new@example.test" });
  assert.equal(result.delivery, "not_sent");
  assert.deepEqual(notices, [{ email: "old@example.test", changeId: "change-1" }]);
});

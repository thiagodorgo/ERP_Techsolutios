// B-USUARIO-TROCA-EMAIL (conserto, item 5) — auditoria do pedido e do cancelamento, e de quem pediu na
// confirmação, SEM e-mail inteiro nem token; o pedido devolve o id da linha para o aviso ao e-mail antigo ser
// enfileirado pela fila existente (job auth.email-change-notice), e o aviso enfileirado marca a linha uma vez só.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaEmailChangeRepository } from "../src/modules/auth/repositories/email-change.repository.js";
import { EmailChangeService } from "../src/modules/auth/services/email-change.service.js";

const TENANT = "00000000-0000-4000-8000-000000000001";
const TOKEN_HASH = "x".repeat(64);

test("pedido gera auditoria sem e-mail nem token e devolve o id da linha para a fila do aviso", async () => {
  const audits: Array<Record<string, unknown>> = [];
  let reads = 0;
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [{ id: "change-1" }],
    user: { findFirst: async () => (++reads === 1 ? null : { email: "old@example.test" }) },
    auditLog: { create: async (args: { data: Record<string, unknown> }) => { audits.push(args.data); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {});
  const out = await repo.replace({ tenantId: TENANT, userId: "person", actorUserId: "admin", newEmail: "new@example.test", tokenHash: TOKEN_HASH, expiresAt: new Date() });
  assert.deepEqual(out, { previousEmail: "old@example.test", changeId: "change-1" });
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.action, "auth.email_change.requested");
  assert.equal(audits[0]!.actor_user_id, "admin");
  assert.equal(audits[0]!.entity_id, "person");
  const serializado = JSON.stringify(audits[0]);
  assert.ok(!serializado.includes("new@example.test") && !serializado.includes("old@example.test") && !serializado.includes(TOKEN_HASH), serializado);
});

test("cancelamento gera auditoria sem e-mail nem token", async () => {
  const audits: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [],
    auditLog: { create: async (args: { data: Record<string, unknown> }) => { audits.push(args.data); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {});
  await repo.cancel(TENANT, "person", "admin");
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.action, "auth.email_change.cancelled");
  assert.equal(audits[0]!.actor_user_id, "admin");
  assert.equal(audits[0]!.entity_id, "person");
  assert.ok(!JSON.stringify(audits[0]).includes(TOKEN_HASH));
});

test("confirmação registra quem pediu na auditoria, sem e-mail nem token", async () => {
  const audits: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray) => parts.join("?").includes("SET used_at")
      ? [{ user_id: "person", new_email: "new@example.test", requested_by: "admin" }]
      : [{ user_id: "person", requested_by: "admin" }],
    user: { updateMany: async () => ({ count: 1 }) },
    localAuthCredential: { updateMany: async () => ({ count: 1 }) },
    authSession: { updateMany: async () => ({ count: 1 }) },
    auditLog: { create: async (args: { data: Record<string, unknown> }) => { audits.push(args.data); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const links = { lockFamilyAndOpenLinks: async () => [{ tenantId: TENANT, userId: "person" }], revokeFamilyLinks: async () => {} };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {}, links);
  assert.equal(await repo.confirm({ tenantId: TENANT, tokenHash: TOKEN_HASH, now: new Date() }), true);
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.action, "auth.email_change.confirmed");
  assert.equal(audits[0]!.actor_user_id, "admin");
  const serializado = JSON.stringify(audits[0]);
  assert.ok(!serializado.includes("new@example.test") && !serializado.includes(TOKEN_HASH), serializado);
});

test("serviço encaminha o aviso ao endereço anterior com o id do pedido para a fila existente", async () => {
  const notices: Array<Record<string, unknown>> = [];
  const service = new EmailChangeService({
    replace: async () => ({ previousEmail: "old@example.test", changeId: "change-1" }),
    cancel: async () => {},
    confirm: async () => false,
  }, {
    sendConfirmation: async () => true,
    sendPreviousNotice: async (input) => { notices.push(input as unknown as Record<string, unknown>); },
  }, "test-secret-with-at-least-32-characters");
  await service.request({ tenantId: TENANT, userId: "person", actorUserId: "admin", newEmail: "new@example.test" });
  assert.deepEqual(notices, [{ tenantId: TENANT, userId: "person", email: "old@example.test", changeId: "change-1" }]);
});

test("aviso enfileirado marca a linha uma vez só e limpa o destino", async () => {
  const { markEmailChangeNoticeSent } = await import("../src/modules/auth/services/email-change-notice-recovery.js");
  const sql: string[] = [];
  const tx = { $executeRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => { sql.push(parts.join("?") + "|" + values.join(",")); return 1; } };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  await markEmailChangeNoticeSent(client as never, { tenantId: TENANT, changeId: "change-1" });
  const marca = sql.find((s) => s.includes("notice_sent_at = now()"));
  assert.ok(marca, sql.join("\n"));
  assert.match(marca!, /previous_email = NULL/);
  assert.match(marca!, /notice_sent_at IS NULL/);
  assert.match(marca!, /id = \?::uuid/);
  assert.ok(marca!.includes(TENANT) && marca!.includes("change-1"));
});

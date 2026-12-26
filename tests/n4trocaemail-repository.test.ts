import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaEmailChangeRepository } from "../src/modules/auth/repositories/email-change.repository.js";

test("confirmação inválida não altera usuário nem revoga sessões", async () => {
  const operations: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [],
    user: { updateMany: async () => { operations.push("user"); return { count: 1 }; } },
    authSession: { updateMany: async () => { operations.push("sessions"); return { count: 1 }; } },
    auditLog: { create: async () => { operations.push("audit"); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never);
  assert.equal(await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() }), false);
  assert.deepEqual(operations, []);
});

test("confirmação válida altera conta, revoga sessões e registra auditoria", async () => {
  const calls: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [{ user_id: "person", new_email: "new@example.test" }],
    user: { updateMany: async () => { calls.push("user"); return { count: 1 }; } },
    localAuthCredential: { updateMany: async () => { calls.push("credential"); return { count: 1 }; } },
    authSession: { updateMany: async () => { calls.push("sessions"); return { count: 1 }; } },
    auditLog: { create: async () => { calls.push("audit"); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never);
  assert.equal(await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() }), true);
  assert.deepEqual(calls, ["user", "credential", "sessions", "audit"]);
});

test("pedido rejeita endereço usado antes de invalidar pedido anterior", async () => {
  const calls: string[] = [];
  const tx = {
    $executeRaw: async () => { calls.push("write"); return 1; },
    user: { findFirst: async () => ({ id: "existing" }) },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never);
  await assert.rejects(repo.replace({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "person", actorUserId: "admin", newEmail: "used@example.test", tokenHash: "x".repeat(64), expiresAt: new Date() }), /email_already_used/);
  assert.deepEqual(calls, ["write", "write"]);
});

test("confirmação só consome pedido de conta e organização ativas", async () => {
  let sql = "";
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray) => { sql = parts.join("?"); return []; },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never);
  assert.equal(await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() }), false);
  assert.match(sql, /account\.status\s*=\s*'active'/);
  assert.match(sql, /organization\.status\s*=\s*'active'/);
});

test("confirmação obtém a mesma trava por usuário antes de consumir o pedido", async () => {
  const sql: string[] = [];
  const tx = {
    $executeRaw: async (parts: TemplateStringsArray) => { sql.push(parts.join("?")); return 1; },
    $queryRaw: async (parts: TemplateStringsArray) => { sql.push(parts.join("?")); return []; },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never);
  await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() });
  const lock = sql.findIndex((s) => s.includes("pg_advisory_xact_lock") && s.includes("user_email_changes"));
  const consume = sql.findIndex((s) => s.includes("UPDATE user_email_changes SET used_at"));
  assert.ok(lock >= 0 && lock < consume, `trava=${lock}, consumo=${consume}`);
});

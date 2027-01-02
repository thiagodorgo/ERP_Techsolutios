import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaEmailChangeRepository } from "../src/modules/auth/repositories/email-change.repository.js";

test("endereço já usado é recusado com conflito sem identificar titular", async () => {
  const tx = { $executeRaw: async () => 1, $queryRaw: async () => [], user: { findFirst: async () => ({ id: "other-user" }) } };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {});
  await assert.rejects(repo.replace({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "person", actorUserId: "admin", newEmail: "used@example.test", tokenHash: "x".repeat(64), expiresAt: new Date() }), (error: any) => error.statusCode === 409 && error.reason === "email_already_used" && !error.message.includes("other-user"));
});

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
  const repo = new PrismaEmailChangeRepository(client as never, async () => {});
  assert.equal(await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() }), false);
  assert.deepEqual(operations, []);
});

// A confirmação toma as travas da família e revoga os links abertos pelo guard injetado (o padrão reutiliza as
// funções reais da conclusão de convite/recuperação); a ordem completa é provada em n5trocaemaild-repositorio-guarda.
const guard = { lockFamilyAndOpenLinks: async () => [{ tenantId: "00000000-0000-4000-8000-000000000001", userId: "person" }], revokeFamilyLinks: async () => {} };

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
  const repo = new PrismaEmailChangeRepository(client as never, async () => {}, guard);
  assert.equal(await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() }), true);
  assert.deepEqual(calls, ["user", "credential", "sessions", "audit"]);
});

test("pedido rejeita endereço usado antes de invalidar pedido anterior", async () => {
  const calls: string[] = [];
  const tx = {
    $executeRaw: async () => { calls.push("write"); return 1; },
    $queryRaw: async () => [],
    user: { findFirst: async () => ({ id: "existing" }) },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {});
  await assert.rejects(repo.replace({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "person", actorUserId: "admin", newEmail: "used@example.test", tokenHash: "x".repeat(64), expiresAt: new Date() }), /email_already_used/);
  // Contexto da organização, trava do pedido e trava da família de senha: nenhuma delas grava.
  assert.deepEqual(calls, ["write", "write", "write"]);
});

test("confirmação só consome pedido de conta e organização ativas", async () => {
  let sql = "";
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray) => { sql = parts.join("?"); return sql.includes("SET used_at") ? [] : [{ user_id: "person" }]; },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {}, guard);
  assert.equal(await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() }), false);
  assert.match(sql, /account\.status\s*=\s*'active'/);
  assert.match(sql, /organization\.status\s*=\s*'active'/);
});

test("confirmação obtém a mesma trava por usuário antes de consumir o pedido", async () => {
  const sql: string[] = [];
  const tx = {
    // A emissão de pg_advisory mora só em financial-period-lock.ts (guard de varredura): a trava nomeada vem
    // como parâmetro, então o fake registra também os valores interpolados (a chave `:email-change`).
    $executeRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => { sql.push(`${parts.join("?")} ${values.map(String).join(" ")}`); return 1; },
    $queryRaw: async (parts: TemplateStringsArray) => { const s = parts.join("?"); sql.push(s); return s.includes("SET used_at") ? [] : [{ user_id: "person" }]; },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {}, guard);
  await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() });
  const lock = sql.findIndex((s) => s.includes("pg_advisory_xact_lock") && s.includes(":email-change"));
  const consume = sql.findIndex((s) => s.includes("UPDATE user_email_changes SET used_at"));
  assert.ok(lock >= 0 && lock < consume, `trava=${lock}, consumo=${consume}`);
});

test("pedido não grava quando a autorização transacional recusa o alvo", async () => {
  const writes: string[] = [];
  const tx = {
    $executeRaw: async (parts: TemplateStringsArray) => { writes.push(parts.join("?")); return 1; },
    $queryRaw: async () => [],
    user: { findFirst: async () => null },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new (PrismaEmailChangeRepository as unknown as new (client: never, authorize: () => Promise<void>) => PrismaEmailChangeRepository)(client as never, async () => { throw new Error("target_not_manageable"); });
  await assert.rejects(repo.replace({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", actorUserId: "00000000-0000-4000-8000-000000000003", newEmail: "new@example.test", tokenHash: "x".repeat(64), expiresAt: new Date() }), /target_not_manageable/);
  assert.ok(writes.every((sql) => !/INSERT INTO user_email_changes|UPDATE user_email_changes/.test(sql)));
});

test("cancelamento não grava quando a autorização transacional recusa o alvo", async () => {
  const writes: string[] = [];
  const tx = { $queryRaw: async () => [], $executeRaw: async (parts: TemplateStringsArray) => { writes.push(parts.join("?")); return 1; } };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new (PrismaEmailChangeRepository as unknown as new (client: never, authorize: () => Promise<void>) => PrismaEmailChangeRepository)(client as never, async () => { throw new Error("target_not_manageable"); });
  await assert.rejects(repo.cancel("00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"), /target_not_manageable/);
  assert.ok(writes.every((sql) => !sql.includes("UPDATE user_email_changes")));
});

test("pedido persiste destino do aviso na mesma transação, audita sem e-mail e devolve o id da linha", async () => {
  let insert = "";
  let params: unknown[] = [];
  let reads = 0;
  const audits: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => { const sql = parts.join("?"); if (sql.includes("INSERT INTO user_email_changes")) { insert = sql; params = values; } return [{ id: "change-1" }]; },
    user: { findFirst: async () => ++reads === 1 ? null : { email: "old@example.test" } },
    auditLog: { create: async (args: { data: Record<string, unknown> }) => { audits.push(args.data); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {});
  const out = await repo.replace({ tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", actorUserId: "00000000-0000-4000-8000-000000000003", newEmail: "new@example.test", tokenHash: "a".repeat(64), expiresAt: new Date() });
  assert.match(insert, /previous_email/);
  assert.match(insert, /RETURNING id/);
  assert.ok(params.includes("old@example.test"));
  assert.deepEqual(out, { previousEmail: "old@example.test", changeId: "change-1" });
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.action, "auth.email_change.requested");
  assert.equal(audits[0]!.actor_user_id, "00000000-0000-4000-8000-000000000003");
  const serializado = JSON.stringify(audits[0]);
  assert.ok(!serializado.includes("new@example.test") && !serializado.includes("old@example.test") && !serializado.includes("a".repeat(64)), serializado);
});

test("aviso persistido é repetido após falha de envio e só então marcado", async () => {
  const { recoverEmailChangeNotices } = await import("../src/modules/auth/services/email-change-notice-recovery.js");
  let marked = false;
  let fail = true;
  const tx = {
    $executeRaw: async (parts: TemplateStringsArray) => { if (parts.join("?").includes("notice_sent_at = now()")) marked = true; return 1; },
    $queryRaw: async () => marked ? [] : [{ id: "00000000-0000-4000-8000-000000000002", previous_email: "old@example.test" }],
  };
  const client = { tenant: { findMany: async () => [{ id: "00000000-0000-4000-8000-000000000001" }] }, $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const sender = { enabled: true, send: async () => { if (fail) throw new Error("offline"); } };
  await recoverEmailChangeNotices(client as never, sender);
  assert.equal(marked, false);
  fail = false;
  await recoverEmailChangeNotices(client as never, sender);
  assert.equal(marked, true);
});

test("confirmação de endereço ocupado retorna conflito sem expor o titular", async () => {
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [{ user_id: "person", new_email: "used@example.test" }],
    user: { updateMany: async () => { throw Object.assign(new Error("unique constraint"), { code: "P2002", meta: { target: ["tenant_id", "email"] } }); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {}, guard);
  await assert.rejects(repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() }), (error: any) => error.statusCode === 409 && error.reason === "email_already_used" && !error.message.includes("used@example.test"));
});

test("consumo exige pedido ainda não utilizado", async () => {
  let consume = "";
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray) => { consume = parts.join("?"); return consume.includes("SET used_at") ? [] : [{ user_id: "person" }]; },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {}, guard);
  assert.equal(await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() }), false);
  assert.match(consume, /used_at IS NULL/);
});

test("administrador fora do pátio não solicita troca", async () => {
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const actorUserId = "00000000-0000-4000-8000-000000000002";
  const userId = "00000000-0000-4000-8000-000000000003";
  const writes: string[] = [];
  const tx = {
    $executeRaw: async (parts: TemplateStringsArray) => { writes.push(parts.join("?")); return 1; },
    $queryRaw: async (parts: TemplateStringsArray) => parts.join("?").includes("FROM tenants") ? [{ status: "active" }] : [],
    user: { findFirst: async (args: any) => {
      if (args.select?.role_assignments) return { role_assignments: args.where.id === actorUserId ? [{ role: { key: "tenant_admin", role_permissions: [] } }] : [], permission_grants: [] };
      if (args.select?.email) return { email: "old@example.test" };
      return null;
    } },
    userAccessScope: { findMany: async (args: any) => [{ id: args.where.user_id, scope_type: "YARD", yard_id: args.where.user_id === actorUserId ? "yard-a" : "yard-b", branch_id: null, team_id: null, jurisdiction_profile_id: null }] },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never);
  await assert.rejects(repo.replace({ tenantId, userId, actorUserId, newEmail: "new@example.test", tokenHash: "x".repeat(64), expiresAt: new Date() }), (error: any) => error.statusCode === 404 && error.reason === "user_not_found");
  assert.ok(writes.every((sql) => !/INSERT INTO user_email_changes|UPDATE user_email_changes/.test(sql)));
});

// B-USUARIO-TROCA-EMAIL (conserto, item 3) — prova sem banco: a confirmação re-confere se QUEM PEDIU ainda pode
// administrar o alvo, ANTES de consumir o pedido; na recusa, devolve falso e nada é escrito. A prova com banco e
// pela rota pública mora em n5trocaemaild-hierarquia-db.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaEmailChangeRepository } from "../src/modules/auth/repositories/email-change.repository.js";
import { CoreSaasError } from "../src/modules/core-saas/types/core-saas.types.js";

const TENANT = "00000000-0000-4000-8000-000000000001";
const TOKEN_HASH = "x".repeat(64);

function cenario(authorizeThrows: boolean) {
  const events: string[] = [];
  const sql: string[] = [];
  const authorizeCalls: Array<{ tenantId: string; userId: string; actorUserId: string }> = [];
  const tx = {
    $executeRaw: async (parts: TemplateStringsArray) => { sql.push(parts.join("?")); return 1; },
    $queryRaw: async (parts: TemplateStringsArray) => {
      const text = parts.join("?");
      sql.push(text);
      if (text.includes("SET used_at")) { events.push("consume"); return [{ user_id: "person", new_email: "new@example.test", requested_by: "admin" }]; }
      return [{ user_id: "person", requested_by: "admin" }];
    },
    user: { updateMany: async () => { events.push("user"); return { count: 1 }; } },
    localAuthCredential: { updateMany: async () => { events.push("credential"); return { count: 1 }; } },
    authSession: { updateMany: async () => { events.push("sessions"); return { count: 1 }; } },
    auditLog: { create: async () => { events.push("audit"); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const authorize = async (_tx: unknown, tenantId: string, userId: string, actorUserId: string) => {
    authorizeCalls.push({ tenantId, userId, actorUserId });
    if (authorizeThrows) throw new CoreSaasError(403, "FORBIDDEN", "target_not_manageable", "target_not_manageable");
  };
  const links = {
    lockFamilyAndOpenLinks: async () => [{ tenantId: TENANT, userId: "person" }],
    revokeFamilyLinks: async () => {},
  };
  return { repo: new PrismaEmailChangeRepository(client as never, authorize, links), events, sql, authorizeCalls };
}

test("confirmação re-confere quem pediu: sem hierarquia o pedido não vale e nada muda", async () => {
  const { repo, events, sql, authorizeCalls } = cenario(true);
  assert.equal(await repo.confirm({ tenantId: TENANT, tokenHash: TOKEN_HASH, now: new Date() }), false);
  assert.deepEqual(authorizeCalls, [{ tenantId: TENANT, userId: "person", actorUserId: "admin" }]);
  assert.ok(!events.includes("consume"), "o pedido foi consumido mesmo sem valer");
  assert.ok(!events.includes("user") && !events.includes("credential") && !events.includes("sessions") && !events.includes("audit"), "algo mudou com o pedido inválido");
  assert.ok(sql.every((s) => !s.includes("SET used_at")), "houve escrita de consumo");
});

test("confirmação válida re-confere e segue: quem pediu é o ator da auditoria", async () => {
  const { repo, events, authorizeCalls } = cenario(false);
  assert.equal(await repo.confirm({ tenantId: TENANT, tokenHash: TOKEN_HASH, now: new Date() }), true);
  assert.deepEqual(authorizeCalls, [{ tenantId: TENANT, userId: "person", actorUserId: "admin" }]);
  assert.deepEqual(events, ["consume", "user", "credential", "sessions", "audit"]);
});

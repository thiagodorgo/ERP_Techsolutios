import assert from "node:assert/strict";
import test from "node:test";

import { SessionAdminService } from "../src/modules/auth/services/session-admin.service.js";

test("sessões e histórico omitem usuários fora do alcance antes de resolver rótulos", async () => {
  const now = new Date();
  const rows = ["visivel", "oculto"].map((user_id) => ({
    id: user_id, user_id, user_agent: null, ip_address: null, created_at: now,
    updated_at: now, revoked_at: null, expires_at: new Date(now.getTime() + 60_000),
  }));
  const requested: string[][] = [];
  const tx = {
    authSession: {
      findMany: async () => rows,
      groupBy: async () => rows.map((row) => ({ user_id: row.user_id, _max: { created_at: now } })),
    },
    user: { findMany: async ({ where }: any) => {
      requested.push(where.id.in);
      return where.id.in.map((id: string) => ({ id, name: id, email: id }));
    } },
  };
  const service = new SessionAdminService(
    async (_tenant, work) => work(tx as never),
    undefined,
    async (_tx: unknown, _actor: unknown, userId: string) => ({ read: userId === "visivel", manage: userId === "visivel" }),
  );
  const actor = { tenantId: "org", userId: "autor" };
  assert.deepEqual((await service.listActiveSessions(actor)).map((row) => row.userLabel), ["visivel"]);
  assert.deepEqual((await service.accessHistory(actor)).map((row) => row.userLabel), ["visivel"]);
  assert.deepEqual(requested, [["visivel"], ["visivel"]]);
});

test("revogação não altera sessão de usuário invisível ou fora da alçada", async () => {
  let writes = 0;
  // A trava da pessoa vem antes da decisão; a recusa não chega à confiança do navegador.
  const tx = { $queryRaw: async (parts: TemplateStringsArray) => {
    assert.match(parts.join("?"), /FROM users .* FOR NO KEY UPDATE/);
    return [];
  }, authSession: {
    findFirst: async () => ({ user_id: "alvo" }),
    updateMany: async () => { writes += 1; return { count: 1 }; },
  } };
  for (const read of [false, true]) {
    const service = new SessionAdminService(
      async (_tenant, work) => work(tx as never),
      undefined,
      async () => ({ read, manage: false }),
    );
    await assert.rejects(
      service.revokeSession({ tenantId: "org", userId: "autor" }, "sessao"),
      (error: any) => error.statusCode === (read ? 403 : 404),
    );
  }
  assert.equal(writes, 0);
});

// B-USUARIO-TROCA-EMAIL (conserto do GRAVE do voto jtrocaemail-2612), prova sem banco com dados simulados:
// a confirmação toma as MESMAS travas da conclusão de convite/recuperação ANTES de consumir o pedido e revoga os
// links abertos e os desafios de segundo fator da família DEPOIS de atualizar conta e credencial, na mesma ordem
// de applyPersonPassword (2º fator antes de sessões). O guard padrão reutiliza lockPasswordFamily,
// readFamilyPairs, lockOpenLinks, revokeOpenLinks e revokeOpenLoginChallengesForPairs — nenhuma consulta nova.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaEmailChangeRepository } from "../src/modules/auth/repositories/email-change.repository.js";

const TENANT = "00000000-0000-4000-8000-000000000001";
const TOKEN_HASH = "x".repeat(64);

test("confirmação trava a família antes de consumir e revoga os links abertos depois de atualizar a conta", async () => {
  const events: string[] = [];
  const sql: string[] = [];
  const guardCalls: Array<{ own: unknown; family: unknown; now?: Date }> = [];
  const tx = {
    // A emissão de pg_advisory mora só em financial-period-lock.ts (guard de varredura): a trava nomeada vem
    // como parâmetro, então o fake registra também os valores interpolados (a chave `:email-change`).
    $executeRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => { sql.push(`${parts.join("?")} ${values.map(String).join(" ")}`); return 1; },
    $queryRaw: async (parts: TemplateStringsArray) => {
      const text = parts.join("?");
      sql.push(text);
      if (text.includes("SET used_at")) { events.push("consume"); return [{ user_id: "person", new_email: "new@example.test" }]; }
      return [{ user_id: "person" }];
    },
    user: { updateMany: async () => { events.push("user"); return { count: 1 }; } },
    localAuthCredential: { updateMany: async () => { events.push("credential"); return { count: 1 }; } },
    authSession: { updateMany: async () => { events.push("sessions"); return { count: 1 }; } },
    auditLog: { create: async () => { events.push("audit"); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const links = {
    lockFamilyAndOpenLinks: async (_tx: unknown, own: unknown) => { events.push("trava-familia"); guardCalls.push({ own, family: undefined }); return [{ tenantId: TENANT, userId: "person" }]; },
    revokeFamilyLinks: async (_tx: unknown, own: unknown, family: unknown, now: Date) => { events.push("revoga-links"); guardCalls.push({ own, family, now }); },
  };
  const repo = new PrismaEmailChangeRepository(client as never, async () => {}, links);
  assert.equal(await repo.confirm({ tenantId: TENANT, tokenHash: TOKEN_HASH, now: new Date() }), true);
  assert.deepEqual(events, ["trava-familia", "consume", "user", "credential", "revoga-links", "sessions", "audit"]);
  const trava = sql.findIndex((s) => s.includes("pg_advisory_xact_lock") && s.includes(":email-change"));
  const consume = sql.findIndex((s) => s.includes("SET used_at"));
  assert.ok(trava >= 0 && trava < consume, `trava=${trava}, consumo=${consume}`);
  const revoke = guardCalls.find((c) => c.family !== undefined);
  assert.deepEqual(revoke?.family, [{ tenantId: TENANT, userId: "person" }]);
  assert.ok(revoke?.now instanceof Date);
});

test("guard padrão reutiliza as funções reais da conclusão de convite/recuperação", async () => {
  // Prova textual do reuso (o mesmo lar único): o guard padrão chama lockPasswordFamily + readFamilyPairs +
  // lockOpenLinks e revokeOpenLoginChallengesForPairs + revokeOpenLinks, todas importadas dos módulos existentes.
  const source = await import("node:fs").then((fs) => fs.readFileSync(new URL("../src/modules/auth/repositories/email-change.repository.ts", import.meta.url), "utf8"));
  assert.match(source, /from "\.\/open-link-revocation\.js"/);
  assert.match(source, /from "\.\/mfa-login-challenge-revocation\.js"/);
  assert.match(source, /lockPasswordFamily/);
  assert.match(source, /revokeOpenLoginChallengesForPairs\(tx, family, now\)/);
  assert.match(source, /revokeOpenLinks\(tx, own, family, \["invitation", "recovery"\]\)/);
});

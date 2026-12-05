import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261205000000_m09_02_portal_queue_log_actions";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

// B-LEG-M09-02 (E3 da Emenda 1) — a migração reescreve o CHECK portal_access_logs_action_chk com a lista
// COMPLETA: os 14 valores vigentes (medidos em 20261204100000_add_portal_repair_photo_actions) + QUEUE_LISTED
// e DASHBOARD_VIEWED. Valor ANTIGO ausente quebra o job backend-postgres em qualquer INSERT de ação antiga.
const PREVIOUS_ACTIONS = [
  "CHALLENGE_ISSUED", "LOOKUP", "DOSSIER_VIEWED", "RELEASE_REQUESTED", "LOGIN", "REMOVAL_REQUESTED",
  "RELEASE_DECIDED", "PHOTO_VIEWED", "CUSTODY_DOCUMENT_UPLOADED", "CUSTODY_DOCUMENT_LISTED",
  "CUSTODY_DOCUMENT_DOWNLOADED", "REPAIR_PHOTO_LISTED", "REPAIR_PHOTO_UPLOADED", "REPAIR_PHOTO_DOWNLOADED",
] as const;
const QUEUE_ACTIONS = ["QUEUE_LISTED", "DASHBOARD_VIEWED"] as const;

test("B-LEG-M09-02 drill: migração é transacional e reescreve o CHECK com os 14 valores vigentes + 2 novos", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(executable.filter((line) => /^(BEGIN|COMMIT|START TRANSACTION|END|ROLLBACK)\b/i.test(line.trim())).length, 2);
  const body = executable.join("\n");
  for (const action of [...PREVIOUS_ACTIONS, ...QUEUE_ACTIONS]) assert.match(body, new RegExp(`'${action}'`));
  assert.doesNotMatch(body, /(?:DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM|ALTER COLUMN)/i);
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M09-02 drill DB requires DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  // T-028-db — o CHECK alargado aceita as 2 ações NOVAS e CONTINUA aceitando TODAS as 14 antigas (E3);
  // ação inválida é rejeitada. MU-15 (remover valor ANTIGO da lista) e MU-16 (remover QUEUE_LISTED de
  // PORTAL_ACTIONS) ficam vermelhas AQUI: o teste compara a allowlist do app contra o predicado do banco.
  test("B-LEG-M09-02 drill DB (T-028-db): CHECK aceita 14+2 ações, rejeita inválida e casa com PORTAL_ACTIONS", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const { PORTAL_ACTIONS } = await import("../src/modules/portal-shared/index.js");
    const client = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let tenantId: string | undefined;
    try {
      // (1) O predicado do banco contém TODAS as ações do app (PORTAL_ACTIONS ⊆ CHECK) — guarda MU-16.
      const checks = await client.$queryRawUnsafe<Array<{ definition: string }>>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname='portal_access_logs_action_chk'`,
      );
      assert.equal(checks.length, 1);
      for (const action of [...PREVIOUS_ACTIONS, ...QUEUE_ACTIONS]) {
        assert.match(checks[0].definition, new RegExp(`'${action}'`), `CHECK aceita ${action}`);
      }
      for (const action of PORTAL_ACTIONS) {
        assert.match(checks[0].definition, new RegExp(`'${action}'`), `PORTAL_ACTIONS ⊆ CHECK: ${action}`);
      }
      // IGUALDADE nos dois sentidos: ação no CHECK ausente da allowlist do app (ou vice-versa) é divergência
      // entre o predicado do banco e o catálogo da aplicação — mata MU-16 (remover QUEUE_LISTED da lista) por NOME.
      const constraintActions = (checks[0].definition.match(/'[A-Z_]+'/g) ?? []).map((value) => value.slice(1, -1));
      assert.deepEqual(new Set(constraintActions), new Set([...PORTAL_ACTIONS]));

      // (2) INSERT real de cada ação (14 antigas + 2 novas) sob RLS — todas aceitas; inválida rejeitada.
      const tenant = await client.tenant.create({ data: { name: `Queue log drill ${suffix}`, slug: `queue-log-drill-${suffix}` } });
      tenantId = tenant.id;
      const seededTenant = tenant.id;
      await withTenantRls(client, seededTenant, async (tx) => {
        for (const action of [...PREVIOUS_ACTIONS, ...QUEUE_ACTIONS]) {
          await tx.$executeRaw`
            INSERT INTO portal_access_logs (tenant_id, portal, action, outcome, ip_hash, occurred_at)
            VALUES (${seededTenant}::uuid, 'AUTHORITY', ${action}::text, 'AUTHORIZED', 'hmac-ip-drill', now())
          `;
        }
      });
      // O INSERT rejeitado roda em OUTRA transação: dentro da mesma tx o 1º erro ABORTA tudo e o COMMIT
      // vira ROLLBACK (25P02 — lição #659), apagando as 16 ações válidas (medido: inserted.length 0 !== 16).
      await assert.rejects(
        () => withTenantRls(client, seededTenant, (tx) => tx.$executeRaw`
          INSERT INTO portal_access_logs (tenant_id, portal, action, outcome, ip_hash, occurred_at)
          VALUES (${seededTenant}::uuid, 'AUTHORITY', 'ACAO_NAO_EXISTE'::text, 'AUTHORIZED', 'hmac-ip-drill', now())
        `),
        /portal_access_logs_action_chk/,
        "ação fora da allowlist é rejeitada pelo CHECK",
      );
      const inserted = await withTenantRls(client, seededTenant, (tx) =>
        tx.$queryRaw<Array<{ action: string }>>`
          SELECT action FROM portal_access_logs WHERE tenant_id = ${seededTenant}::uuid ORDER BY action
        `,
      );
      assert.equal(inserted.length, PREVIOUS_ACTIONS.length + QUEUE_ACTIONS.length);
    } finally {
      if (tenantId) {
        const cleanup = tenantId;
        await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM portal_access_logs WHERE tenant_id = ${cleanup}::uuid`;
          await tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ${cleanup}::uuid`;
        });
        await client.tenant.deleteMany({ where: { id: cleanup } });
      }
      await client.$disconnect();
    }
  });
}

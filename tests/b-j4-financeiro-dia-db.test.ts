import { withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";
// B-J4-FINANCEIRO-DIA (plano-B-J4-FINANCEIRO-DIA, EMENDA R2) — T-01 (camada -db, job backend-postgres).
// Regra (decisoes-dono.md:1204-1206 "Só Admin da org mantém"): a permissão `financial_entries:reverse`
// (Estornar) é REVOGADA de super_admin e platform_admin, mas MANTIDA para tenant_admin, finance e
// legacy_finance. Aqui o mecanismo é a migration DELETE pós-seed (prisma), que corta SOMENTE a linha global
// do super_admin (`tenant_id IS NULL AND key='super_admin'`). O teste forja papéis de org com o MESMO
// conjunto de permissões (reverse vs. reverse+update), pois o gate de rota não depende da key do papel; o
// WHERE global real (`tenant_id IS NULL AND key='super_admin'`) é provado por T-07 na forma e no drill.
// platform_admin nunca é semeado como papel global (R-1866) — coberto apenas como flag do catálogo (T-08).
import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL?.trim();
const migrationPath = new URL(
  "../prisma/migrations/20261220025405_j4_financeiro_dia_reverse_only_org_admin/migration.sql",
  import.meta.url,
);

if (!connectionString) {
  test("[CA-01] super_admin toma 403 no estorno (prisma pós-seed); tenant_admin estorna com contra-lançamento único; 2º estorno 409", {
    skip: "Defina DATABASE_URL (PostgreSQL migrado).",
  });
} else {
  test("[CA-01] super_admin toma 403 no estorno (prisma pós-seed); tenant_admin estorna com contra-lançamento único; 2º estorno 409", async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const admin = createPrismaClient(connectionString!);
    const role = await createEphemeralRole(admin, connectionString!);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const tenantIdA = randomUUID();
    const tenantIdB = randomUUID();
    const superLikeRoleId = randomUUID();
    const adminLikeRoleId = randomUUID();
    const financeLikeRoleId = randomUUID();
    const adminBRoleId = randomUUID();
    let server: Server | undefined;
    try {
      // Selo de terreno: o papel efêmero é NOSUPERUSER NOBYPASSRLS e fala como ele mesmo.
      const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      await withPlatformAdminFixtureLock(admin, async () => {
        assert.equal(
          Number((await admin.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM roles WHERE key='platform_admin' AND tenant_id IS NULL"))[0]?.n),
          0,
          "platform_admin não é papel global semeado",
        );
      });

      const reversePerm = (await ensurePermission(admin, "financial_entries:reverse")).id;
      const updatePerm = (await ensurePermission(admin, "financial_entries:update")).id;

      // Dois tenants (A é o dono do lançamento; B é o intruso cross-org).
      for (const [tid, label] of [[tenantIdA, "t01a"], [tenantIdB, "t01b"]] as const) {
        await admin.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", tid, `j4d-${label}-${tid.slice(0, 8)}`);
      }

      // Papéis forjados deste teste — TODOS com scope 'tenant' (tenant_id NÃO nulo, presos às orgs A/B), chave
      // VÁLIDA do catálogo (super_admin / tenant_admin / finance). Por quê o tenant-scope: o guard de paridade
      // `permission-catalog-db-parity` roda no MESMO pool paralelo `postgres` (concurrency 4) e reprova (a) papel
      // global DUPLICADO (count>1 por key com tenant_id IS NULL) e (b) papel global cuja key não existe no
      // catálogo; um papel global temporário aqui flakearia esse guard. As consultas do guard são de papéis
      // GLOBAIS apenas (tenant_id IS NULL), então papéis de org com as mesmas chaves não colidem (UNIQUE é
      // (key, tenant_id), e NULL é distinto de UUID). Por quê a chave VÁLIDA: o resolvedor persistente filtra
      // `validRoles` por `isValidRole` (persistent-authorization.service), e o middleware de RBAC devolve 403
      // `role_required` quando `tenantContext.roles` fica vazio — chave própria (ex.: t01_*) não é role válida e
      // zeraria o gate. As permissões, porém, vêm de role_permissions de TODA atribuição (não só das válidas),
      // então o que define reverse vs. não é o GRANT. Os papéis reais GLOBAIS super_admin/tenant_admin (o WHERE
      // global da migration) são provados por T-07 (forma + drill) e pela paridade P2. ENVENENADOS de propósito:
      // o papel "super_admin" de A recebe reverse (estado pré-migration) e é cortado; tenant_admin e finance
      // conservam reverse (+ update); tenant_admin de B conserva só reverse.
      await admin.$executeRawUnsafe(
        "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, 'super_admin', 'Super Admin (org)', 'tenant')",
        superLikeRoleId,
        tenantIdA,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, 'tenant_admin', 'Tenant Admin (org)', 'tenant')",
        adminLikeRoleId,
        tenantIdA,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, 'finance', 'Finance (org)', 'tenant')",
        financeLikeRoleId,
        tenantIdA,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, 'tenant_admin', 'Tenant Admin (org B)', 'tenant')",
        adminBRoleId,
        tenantIdB,
      );
      for (const roleId of [superLikeRoleId, adminLikeRoleId, financeLikeRoleId, adminBRoleId]) {
        await admin.$executeRawUnsafe(
          "INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)",
          roleId,
          reversePerm,
        );
      }
      // "admin-like" e "finance-like" também mantêm update (o estorno conserva quem tem update na 03b).
      for (const roleId of [adminLikeRoleId, financeLikeRoleId]) {
        await admin.$executeRawUnsafe(
          "INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)",
          roleId,
          updatePerm,
        );
      }

      const makeUser = async (tenantId: string, label: string, roleId: string): Promise<string> => {
        const userId = randomUUID();
        await admin.$executeRawUnsafe(
          "INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, $3, $4, 'active')",
          userId,
          tenantId,
          label,
          `${label}-${userId}@example.invalid`,
        );
        await admin.$executeRawUnsafe(
          "INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)",
          tenantId,
          userId,
          roleId,
        );
        await concederOrganizacao(admin, tenantId, userId); // B-J4: dinheiro sem pátio (D-DONO-2112, item 17)
        return userId;
      };
      const superAId = await makeUser(tenantIdA, "super-a", superLikeRoleId);
      const tenantAdminAId = await makeUser(tenantIdA, "tenant-admin-a", adminLikeRoleId);
      const financeAId = await makeUser(tenantIdA, "finance-a", financeLikeRoleId);
      const tenantAdminBId = await makeUser(tenantIdB, "tenant-admin-b", adminBRoleId);

      // RED-CONTROL do estado persistido — antes da migration, o papel envenenado CONSERVA a linha de
      // role_permissions. O resolvedor de produção ja aplica o born-block final e, corretamente, nao pode servir
      // como controle do estado cru que a migration deve limpar.
      const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
      const resolver = createPersistentAuthorizationResolver(role.client);
      const preCut = await admin.$queryRawUnsafe<Array<{ n: bigint }>>(
        "SELECT count(*) AS n FROM role_permissions WHERE role_id = $1::uuid AND permission_id = $2::uuid",
        superLikeRoleId,
        reversePerm,
      );
      assert.equal(Number(preCut[0]?.n), 1, "RED-CONTROL: a linha reverse envenenada existe ANTES do corte");

      // EXECUTA o efeito pós-seed da migration (prisma) sobre o estado envenenado. ISOLAMENTO DE BASE
      // COMPARTILHADA: o runner CI `postgres` roda até 4 arquivos `-db` EM PARALELO contra o mesmo banco.
      // A migration real tem WHERE GLOBAL (`tenant_id IS NULL AND key='super_admin'`). O corte COMITADO aqui é
      // ESCOPADO ao PRÓPRIO papel forjado (r.id = superLikeRoleId), que é de org (nunca global) e tem key única
      // — não colide com o guard de paridade nem é alcançado pelo WHERE global de nenhum teste concorrente. A
      // forma exata e o WHERE global são provados por T-07 (censo+forma e drill em ROLLBACK, nunca commitados)
      // e pela `migrate deploy` do CI.
      const migrationSql = readFileSync(migrationPath, "utf8");
      assert.ok(migrationSql.includes("r.tenant_id IS NULL"));
      assert.ok(migrationSql.includes("r.key = 'super_admin'"));
      assert.ok(migrationSql.includes("p.key = 'financial_entries:reverse'"));
      await admin.$executeRawUnsafe(
        `DELETE FROM role_permissions rp
          USING roles r, permissions p
         WHERE rp.role_id = r.id
           AND rp.permission_id = p.id
           AND r.id = $1::uuid
           AND p.key = 'financial_entries:reverse'`,
        superLikeRoleId,
      );

      const postSuperA = await resolver({ tenantId: tenantIdA, userId: superAId });
      assert.equal(postSuperA.permissions.includes("financial_entries:reverse"), false, "super-like perde reverse APÓS o corte");
      const postTenantAdminA = await resolver({ tenantId: tenantIdA, userId: tenantAdminAId });
      assert.equal(postTenantAdminA.permissions.includes("financial_entries:reverse"), true, "admin-like conserva reverse após o corte");
      const postFinanceA = await resolver({ tenantId: tenantIdA, userId: financeAId });
      assert.equal(postFinanceA.permissions.includes("financial_entries:reverse"), true, "finance-like conserva reverse após o corte");

      // Lançamento avulso (title_id NULL, reversal_of NULL, reconciled=false) da org A — reversível por
      // construção (REVERSE_UNDO_ORDER exige só reversal_pair/cheque_link em cadeia, e não há).
      const accountId = randomUUID();
      await admin.$executeRawUnsafe(
        "INSERT INTO financial_accounts (id, tenant_id, name, kind, currency) VALUES ($1::uuid, $2::uuid, 'Caixa t01', 'cash', 'BRL')",
        accountId,
        tenantIdA,
      );
      const entryId = randomUUID();
      await admin.$executeRawUnsafe(
        `INSERT INTO financial_entries (id, tenant_id, account_id, direction, amount, currency, payment_method, occurred_at, competencia, description, reconciled)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'in', 1500.00, 'BRL', 'cash', now(), to_char(now(), 'YYYY-MM'), 'avulso estornável', false)`,
        entryId,
        tenantIdA,
        accountId,
      );

      // Rota: app com o resolvedor de produção (singleton injetado) e o ator JWT simulado (tenant e usuário
      // comutáveis — o cross-org troca AMBOS).
      const [{ default: express }, { createFinancialEntryRouter }] = await Promise.all([
        import("express"),
        import("../src/modules/financial-entries/financial-entry.routes.js"),
      ]);
      let currentUser = superAId as string | undefined;
      let currentTenant = tenantIdA;
      const app = express();
      app.use(express.json());
      app.use((request, _response, next) => {
        request.actor = { tenantId: currentTenant, userId: currentUser, email: `t01-${currentUser}@example.invalid`, authType: "jwt", roles: ["manager"], permissions: [] } as typeof request.actor;
        next();
      });
      app.use("/api/v1", createFinancialEntryRouter());
      server = app.listen(0);
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
      const postReverse = async (userId: string, tenantId: string): Promise<{ status: number; json: any }> => {
        currentUser = userId;
        currentTenant = tenantId;
        const response = await fetch(`${base}/financial-entries/${entryId}/reverse`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        return { status: response.status, json: (await response.json().catch(() => undefined)) as any };
      };
      const contraCount = async () =>
        Number(
          (await admin.$queryRawUnsafe<Array<{ n: bigint }>>(
            "SELECT count(*) AS n FROM financial_entries WHERE tenant_id=$1::uuid AND reversal_of IS NOT NULL",
            tenantIdA,
          ))[0]?.n,
        );

      // super-like (org A) — 403: o corte removeu a chave e o resolvedor persistente não a devolve.
      const deniedSuper = await postReverse(superAId, tenantIdA);
      assert.equal(deniedSuper.status, 403, `super-like -> ${JSON.stringify(deniedSuper.json)}`);
      assert.equal(await contraCount(), 0, "nenhum contra-lançamento após 403 do super-like");

      // admin-like (org A) — 201 com UM único contra-lançamento.
      const okTenantAdmin = await postReverse(tenantAdminAId, tenantIdA);
      assert.equal(okTenantAdmin.status, 201, `admin-like -> ${JSON.stringify(okTenantAdmin.json)}`);
      assert.equal(await contraCount(), 1, "estorno do admin-like grava exatamente 1 contra-lançamento");

      // 2º estorno do mesmo lançamento — 409 (imutabilidade por already_reversed).
      const secondReverse = await postReverse(tenantAdminAId, tenantIdA);
      assert.equal(secondReverse.status, 409, `2º estorno -> ${JSON.stringify(secondReverse.json)}`);
      assert.equal(await contraCount(), 1, "2º estorno não grava novo contra-lançamento");

      // Cross-org — admin-like de B tenta estornar lançamento de A: conserva a chave mas morre no getWritable
      // com 404 (404 precede e não vaza a existência cross-org).
      const crossOrg = await postReverse(tenantAdminBId, tenantIdB);
      assert.equal(crossOrg.status, 404, `cross-org -> ${JSON.stringify(crossOrg.json)}`);
      assert.equal(await contraCount(), 1, "cross-org não grava contra-lançamento na org A");
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
      await admin.$executeRawUnsafe("DELETE FROM financial_entries WHERE tenant_id=$1::uuid", tenantIdA).catch(() => undefined);
      for (const tenantId of [tenantIdA, tenantIdB]) await limparMontagem(admin, tenantId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM financial_accounts WHERE tenant_id=$1::uuid", tenantIdA).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM user_role_assignments WHERE tenant_id IN ($1::uuid, $2::uuid)", tenantIdA, tenantIdB).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN ($1::uuid, $2::uuid, $3::uuid, $4::uuid)", superLikeRoleId, adminLikeRoleId, financeLikeRoleId, adminBRoleId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM roles WHERE id IN ($1::uuid, $2::uuid, $3::uuid, $4::uuid)", superLikeRoleId, adminLikeRoleId, financeLikeRoleId, adminBRoleId).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM users WHERE tenant_id IN ($1::uuid, $2::uuid)", tenantIdA, tenantIdB).catch(() => undefined);
      await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id IN ($1::uuid, $2::uuid)", tenantIdA, tenantIdB).catch(() => undefined);
      await role.drop();
      await admin.$disconnect();
    }
  });
}

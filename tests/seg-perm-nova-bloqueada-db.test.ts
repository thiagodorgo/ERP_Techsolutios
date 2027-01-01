import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";

// B-SEG-PERM-NOVA-BLOQUEADA (F1, plano R7 + EMENDA R5) — provas em PostgreSQL:
//   T-403-REV     rota real com RBAC persistente: super/platform 403 mesmo com allow individual (a linha do
//                 allow segue gravada); tenant_admin e finance 201.
//   T-403-DBROLE  o portão de fonte filtra a linha de papel admin gravada no banco (global e por organização);
//                 papel não-admin preservado (E6); chave pós-marco real negada ao tenant_admin (purchase_quotes:read; auction:send_lot ganhou decisão :1963).
//   T-404-ORG     reverse de lançamento de OUTRA organização = 404, por barreira:
//                 (a)  papel NOSUPERUSER NOBYPASSRLS (RLS) — roda num processo filho com a URL desse papel;
//                 (b1) superusuário, lançamento conciliado: B1 (FPR findFirst com tenant_id) segura o 404;
//                 (b2) superusuário, lançamento comum: B1+B2 seguram, nada é escrito;
//                 (b3) a trava FOR UPDATE da organização A não pega a linha de B (B2), provado por NOWAIT.
const connectionString = process.env.DATABASE_URL;
const THIS_FILE = fileURLToPath(import.meta.url);
const CHILD = process.env.SEG_PERM_RLS_CHILD;

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";

type Scene = {
  tenantA: string;
  tenantB: string;
  users: Record<string, string>;
  ownEntries: Record<string, string>;
  lComum: string;
  lConc: string;
};

async function buildApp() {
  const express = (await import("express")).default;
  const { createFinancialEntryRouter } = await import("../src/modules/financial-entries/financial-entry.routes.js");
  const app = express();
  app.use(express.json());
  // Simula o ator autenticado por JWT (o que o app real faz antes do roteador): com `request.actor`
  // presente, o RBAC persistente lê papéis e concessões do BANCO, não dos cabeçalhos.
  app.use((request, _response, next) => {
    const tenantId = request.header("x-tenant-id");
    const userId = request.header("x-user-id");
    if (tenantId && userId) {
      (request as unknown as { actor: unknown }).actor = { tenantId, userId, roles: [], authType: "jwt" };
    }
    next();
  });
  app.use("/api/v1", createFinancialEntryRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    async reverse(tenantId: string, userId: string, entryId: string) {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/financial-entries/${entryId}/reverse`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId },
        body: "{}",
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : undefined };
    },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

if (!connectionString) {
  test("B-SEG-PERM-NOVA-BLOQUEADA -db exige DATABASE_URL e PostgreSQL migrado", { skip: "Defina DATABASE_URL." });
} else if (CHILD) {
  // ---------- processo filho: caso (a), conexão do papel NOSUPERUSER NOBYPASSRLS ----------
  const scene = JSON.parse(CHILD) as Scene;
  test("T-404-ORG (a): sob papel sem bypass, reverse de outra organização = 404; o próprio = 201", async () => {
    const { prisma } = await import("../src/database/prisma.js");
    const attributes = await prisma.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user",
    );
    assert.deepEqual(attributes, [{ rolsuper: false, rolbypassrls: false }]);
    const app = await buildApp();
    try {
      for (const actor of ["tenant_admin", "finance"]) {
        for (const entry of [scene.lComum, scene.lConc]) {
          const reply = await app.reverse(scene.tenantA, scene.users[actor], entry);
          assert.equal(reply.status, 404, `${actor} → ${entry}: ${JSON.stringify(reply.body)}`);
        }
      }
      const own = await app.reverse(scene.tenantA, scene.users.tenant_admin, scene.ownEntries.rls);
      assert.equal(own.status, 201, `controle positivo: ${JSON.stringify(own.body)}`);
    } finally {
      await app.close();
      await prisma.$disconnect();
    }
  });
} else {
  const ROLE_SQL = (key: string, tenantId: string | null) =>
    tenantId === null ? `SELECT id FROM roles WHERE key='${key}' AND tenant_id IS NULL` : `SELECT id FROM roles WHERE key='${key}' AND tenant_id='${tenantId}'`;

  test("B-SEG-PERM-NOVA-BLOQUEADA -db: 403 de admin, portão de fonte e 404 entre organizações", async (t) => {
    // A própria suíte provisiona o RBAC global que usa: o job `backend` só roda `prisma migrate deploy`
    // (sem seed), então os papéis globais (super_admin/tenant_admin/finance) e os grants do catálogo não
    // existem no banco do job. Mesmo padrão de `bapporg2s_concessao-db` — provision-rbac é idempotente e
    // lockado (trava 20260863), então rodar aqui não colide com outra suíte.
    const ROOT = path.resolve(path.dirname(THIS_FILE), "..");
    execFileSync(process.execPath, ["--import", "tsx", path.join(ROOT, "scripts", "provision-rbac.ts")], {
      cwd: ROOT,
      env: { ...process.env },
      stdio: "pipe",
      timeout: 900_000,
    });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
    const { createPersistentAuthorizationResolver } = await import(
      "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"
    );
    const { PrismaFinancialEntryRepository } = await import("../src/modules/financial-entries/financial-entry-prisma.repository.js");
    const db = createPrismaClient(connectionString);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const users: Record<string, string> = {};
    const ownEntries: Record<string, string> = {};
    const app = await buildApp();
    try {
      await db.tenant.createMany({ data: [
        { id: tenantA, name: "SEG-PERM A", slug: `segperm-a-${tenantA}` },
        { id: tenantB, name: "SEG-PERM B", slug: `segperm-b-${tenantB}` },
      ] });
      const globalRole = async (key: string) => (await db.$queryRawUnsafe<Array<{ id: string }>>(ROLE_SQL(key, null)))[0]?.id;
      // platform_admin não é papel global provisionado (scripts/provision-rbac.ts); entra como papel por organização.
      for (const key of ["super_admin", "tenant_admin", "finance"]) {
        assert.ok(await globalRole(key), `papel global ${key} provisionado`);
      }
      for (const key of ["super_admin", "platform_admin", "tenant_admin", "finance", "org_super_admin", "org_platform_admin", "org_finance", "org_tenant_admin"]) {
        users[key] = randomUUID();
        await db.user.create({ data: { id: users[key], tenant_id: tenantA, name: `SEG-PERM ${key}`, email: `segperm-${key}-${tenantA}@example.invalid` } });
        await concederOrganizacao(db, tenantA, users[key]!); // B-J4: dinheiro sem pátio (D-DONO-2112, item 17)
      }
      for (const key of ["super_admin", "tenant_admin", "finance"]) {
        await db.$executeRawUnsafe(
          `INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ('${tenantA}','${users[key]}','${await globalRole(key)}')`,
        );
      }
      // Papéis POR ORGANIZAÇÃO com chave de administrador e de finance, carregando linhas que o portão julga.
      const orgRoles: Record<string, string> = {};
      for (const [user, key, permissions] of [
        ["org_super_admin", "super_admin", ["financial_entries:reverse", "financial_entries:update", "financial_entries:read"]],
        ["org_platform_admin", "platform_admin", ["financial_entries:reverse", "financial_entries:update", "financial_entries:read"]],
        ["org_finance", "finance", ["financial_entries:reverse", "financial_entries:read"]],
        ["org_tenant_admin", "tenant_admin", ["mobile:tow:intake", "financial_entries:read"]],
      ] as const) {
        orgRoles[user] = randomUUID();
        await db.$executeRawUnsafe(
          `INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ('${orgRoles[user]}','${tenantA}','${key}','SEG-PERM ${key}','tenant')`,
        );
        await db.$executeRawUnsafe(`
          INSERT INTO role_permissions (role_id, permission_id)
          SELECT '${orgRoles[user]}', id FROM permissions WHERE key = ANY(ARRAY[${permissions.map((p) => `'${p}'`).join(",")}])`);
        await db.$executeRawUnsafe(
          `INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ('${tenantA}','${users[user]}','${orgRoles[user]}')`,
        );
      }
      // O usuário platform_admin da rota usa o papel platform_admin por organização (com reverse e update gravados).
      await db.$executeRawUnsafe(
        `INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ('${tenantA}','${users.platform_admin}','${orgRoles.org_platform_admin}')`,
      );
      // Allow individual de reverse para super e platform: a linha fica gravada e não reabre a chave.
      for (const key of ["super_admin", "platform_admin"]) {
        await db.$executeRawUnsafe(`
          INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,expires_at,reason,created_by,updated_by)
          SELECT '${tenantA}'::uuid,'${users[key]}'::uuid,id,'allow',now()+interval '1 day','SEG-PERM allow individual','${users[key]}'::uuid,'${users[key]}'::uuid
          FROM permissions WHERE key='financial_entries:reverse'`);
      }

      const accountA = await db.financialAccount.create({ data: { tenant_id: tenantA, name: "SEG-PERM A", kind: "cash", currency: "BRL", is_active: true } });
      const accountB = await db.financialAccount.create({ data: { tenant_id: tenantB, name: "SEG-PERM B", kind: "cash", currency: "BRL", is_active: true } });
      const entry = async (tenantId: string, accountId: string, reconciled = false) =>
        (await db.financialEntry.create({ data: {
          tenant_id: tenantId,
          account_id: accountId,
          direction: "in",
          amount: 10,
          currency: "BRL",
          payment_method: "pix",
          occurred_at: new Date("2027-02-05T12:00:00.000Z"),
          competencia: "2027-02",
          reconciled,
        } })).id;
      for (const key of ["super_admin", "platform_admin", "tenant_admin", "finance", "rls"]) ownEntries[key] = await entry(tenantA, accountA.id);
      const lComum = await entry(tenantB, accountB.id);
      const lConc = await entry(tenantB, accountB.id, true);

      await t.test("T-403-REV (-db): super/platform 403 com allow individual gravado; tenant_admin e finance 201", async () => {
        for (const key of ["super_admin", "platform_admin"]) {
          const reply = await app.reverse(tenantA, users[key], ownEntries[key]);
          assert.equal(reply.status, 403, `${key}: ${JSON.stringify(reply.body)}`);
          const counter = await db.$queryRawUnsafe<Array<{ n: number }>>(
            `SELECT count(*)::int AS n FROM financial_entries WHERE reversal_of='${ownEntries[key]}'`,
          );
          assert.equal(counter[0]?.n, 0, `${key}: nada escrito`);
          const grants = await db.$queryRawUnsafe<Array<{ n: number }>>(
            `SELECT count(*)::int AS n FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id
              WHERE g.user_id='${users[key]}' AND p.key='financial_entries:reverse' AND g.effect='allow' AND g.revoked_at IS NULL`,
          );
          assert.equal(grants[0]?.n, 1, `${key}: a linha do allow segue gravada`);
        }
        for (const key of ["tenant_admin", "finance"]) {
          const reply = await app.reverse(tenantA, users[key], ownEntries[key]);
          assert.equal(reply.status, 201, `${key}: ${JSON.stringify(reply.body)}`);
        }
      });

      await t.test("T-403-DBROLE: portão de fonte sobre papel global e por organização; E6 preserva não-admin", async () => {
        const resolve = createPersistentAuthorizationResolver(db);
        // (a) super_admin: papel GLOBAL (estado do banco) e papel por organização com a linha antiga de reverse
        // gravada. A linha antiga entra num papel do cenário, nunca no papel global: suítes -db rodam em paralelo
        // no mesmo banco da CI e a paridade do catálogo lê os papéis globais.
        for (const key of ["super_admin", "org_super_admin", "platform_admin"]) {
          const result = await resolve({ tenantId: tenantA, userId: users[key] });
          assert.equal(result.permissions.includes("financial_entries:reverse"), false, `(a) ${key}`);
          assert.equal(result.permissions.includes("financial_entries:update"), true, `(a) ${key} segue com update`);
        }
        // (b) papel POR ORGANIZAÇÃO com chave platform_admin.
        const orgAdmin = await resolve({ tenantId: tenantA, userId: users.org_platform_admin });
        assert.equal(orgAdmin.permissions.includes("financial_entries:reverse"), false, "(b) platform_admin por organização");
        assert.equal(orgAdmin.permissions.includes("financial_entries:update"), true, "(b) a chave da baseline passa");
        // (c) papel não-admin por organização preserva reverse (E6).
        const orgFinance = await resolve({ tenantId: tenantA, userId: users.org_finance });
        assert.equal(orgFinance.permissions.includes("financial_entries:reverse"), true, "(c) finance por organização");
        // (d) chave pós-marco sem concessão ao tenant_admin: mobile:tow:intake gravada no papel; Cotação recebeu concessão nominal em 01/01.
        const orgTenant = await resolve({ tenantId: tenantA, userId: users.org_tenant_admin });
        assert.equal(orgTenant.permissions.includes("mobile:tow:intake"), false, "(d) mobile:tow:intake no tenant_admin");
        assert.equal(orgTenant.permissions.includes("financial_entries:read"), true);
      });

      await t.test("T-404-ORG (b1): superusuário, lançamento conciliado de B = 404 (B1)", async () => {
        for (const key of ["tenant_admin", "finance"]) {
          const reply = await app.reverse(tenantA, users[key], lConc);
          assert.equal(reply.status, 404, `${key}: ${JSON.stringify(reply.body)}`);
        }
      });

      await t.test("T-404-ORG (b2): superusuário, lançamento comum de B = 404 e nada é escrito (B1+B2)", async () => {
        const before = await db.$queryRawUnsafe<Array<{ reconciled: boolean; deleted_at: Date | null; updated_at: Date }>>(
          `SELECT reconciled, deleted_at, updated_at FROM financial_entries WHERE id='${lComum}'`,
        );
        for (const key of ["tenant_admin", "finance"]) {
          const reply = await app.reverse(tenantA, users[key], lComum);
          assert.equal(reply.status, 404, `${key}: ${JSON.stringify(reply.body)}`);
        }
        const counter = await db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM financial_entries WHERE reversal_of='${lComum}'`);
        assert.equal(counter[0]?.n, 0);
        const after = await db.$queryRawUnsafe(`SELECT reconciled, deleted_at, updated_at FROM financial_entries WHERE id='${lComum}'`);
        assert.deepEqual(after, before, "a linha de B fica intacta");
      });

      await t.test("T-404-ORG-LOCK (b3): a trava de A não pega a linha de B (B2)", async () => {
        const db2 = createPrismaClient(connectionString);
        try {
          await db.$transaction(async (tx) => {
            const found = await new PrismaFinancialEntryRepository(tx as never).findByIdForUpdate(tenantA, lComum);
            assert.equal(found, undefined, "B não é visível para A");
            const rows = await db2.$queryRawUnsafe<Array<{ id: string }>>(
              `SELECT id FROM financial_entries WHERE id = '${lComum}'::uuid FOR UPDATE NOWAIT`,
            );
            assert.equal(rows.length, 1, "nenhuma trava alheia sobre a linha de B");
          });
        } finally {
          await db2.$disconnect();
        }
      });

      await t.test("T-404-ORG (a): papel NOSUPERUSER NOBYPASSRLS, num processo filho", async () => {
        let roleUrl = "";
        const ephemeral = await createEphemeralRole(db, connectionString, (url) => {
          roleUrl = url;
          return createPrismaClient(url);
        });
        try {
          const scene: Scene = { tenantA, tenantB, users, ownEntries, lComum, lConc };
          // Processo novo (o cliente Prisma do app lê DATABASE_URL no primeiro import); sem herdar o contexto do runner.
          const childEnv: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: roleUrl, SEG_PERM_RLS_CHILD: JSON.stringify(scene) };
          delete childEnv.NODE_TEST_CONTEXT;
          const result = spawnSync(process.execPath, ["--test-reporter=tap", "--import", "tsx", THIS_FILE], {
            env: childEnv,
            encoding: "utf8",
            timeout: 300_000,
          });
          const tap = `${result.stdout ?? ""}${result.stderr ?? ""}`;
          assert.equal(result.status, 0, tap.slice(-4000));
          assert.match(tap, /# pass 1\b/);
          assert.match(tap, /# fail 0\b/);
        } finally {
          await ephemeral.drop();
        }
      });
    } finally {
      await app.close();
      // Limpa o RBAC do cenário (papéis, vínculos e concessões das organizações descartáveis): outras suítes -db
      // contam papéis por chave no mesmo banco.
      for (const tenantId of [tenantA, tenantB]) {
        await db.$executeRawUnsafe(`DELETE FROM user_permission_grants WHERE tenant_id='${tenantId}'`);
        await db.$executeRawUnsafe(`DELETE FROM user_role_assignments WHERE tenant_id='${tenantId}'`);
        await db.$executeRawUnsafe(`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id='${tenantId}')`);
        await db.$executeRawUnsafe(`DELETE FROM roles WHERE tenant_id='${tenantId}'`);
      }
      await db.$disconnect();
      const { prisma } = await import("../src/database/prisma.js");
      await prisma.$disconnect();
    }
  });
}

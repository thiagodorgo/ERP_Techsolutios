import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// PR #995 (B-LEG-M08-10b-1, administrar tetos de consulta externa) — isolamento entre organizações e permissão real
// das rotas `GET /parties/external-lookups/limits` e `PUT /parties/external-lookups/limits/:userId`, no PostgreSQL REAL.
// (Não existe `GET /limits/:userId`; a leitura é a lista da organização, e é ela que se prova aqui.)
//
// CAMADA 1 (a forma de produção): o app inteiro fala como o papel efêmero do arnês (`createEphemeralRole`:
// NOSUPERUSER NOBYPASSRLS, só DML), com a postura ASSERIDA; `CORE_SAAS_PERSISTENCE=prisma`, RBAC persistente e JWT.
//   - A, com `tenant_settings:update`, NÃO lista o teto do usuário de B e o PUT no usuário de B dá 404 igual ao de um
//     id que não existe, sem inserir nem alterar nada em A nem em B (fotos das tabelas pela conexão administrativa);
//   - sem `tenant_settings:update`, GET e PUT dão 403 e nada muda; com ela, 200.
//
// CAMADA 2 (o filtro do repositório, sozinho): `PrismaExternalLookupRepository` sobre a conexão administrativa, que
// CONTORNA o RLS (postura asserida). O único muro é o `tenant_id` no `where`. Sob o papel sem bypass, o RLS FORCE das
// tabelas isola mesmo sem o filtro; sem esta camada, retirar o filtro do repositório não deixaria teste vermelho.
//
// Sem DATABASE_URL, o arquivo declara o pulo (forma canônica do runner).

const connectionString = process.env.DATABASE_URL;

type Resp = { s: number; j: any; text: string };

if (!connectionString) {
  test("tetos de consulta externa: isolamento e permissão exigem DATABASE_URL", {
    skip: "Defina DATABASE_URL (banco migrado) para executar este teste.",
  });
} else {
  test("PR #995 — tetos de consulta externa: A não lê nem altera B; 403 sem tenant_settings:update (papel NOSUPERUSER NOBYPASSRLS)", { timeout: 300_000 }, async (t) => {
    process.env.LOG_LEVEL = "silent";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.JWT_SECRET = process.env.JWT_SECRET ?? "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "15m";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString) as unknown as PrismaClient;
    const efemera = await createEphemeralRole(admin, connectionString);
    (globalThis as { prisma?: unknown }).prisma = efemera.client;
    const tenants: string[] = [];
    let server: Server | undefined;

    try {
      const postura = await efemera.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(postura, [{ rolsuper: false, rolbypassrls: false }], "o papel efêmero tem de ser NOSUPERUSER NOBYPASSRLS");

      const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
      const sql = <T = Record<string, unknown>>(texto: string, ...p: unknown[]) => admin.$queryRawUnsafe<T[]>(texto, ...p);
      const sufixo = randomUUID().slice(0, 8);
      const novaOrg = async (tag: string) => {
        const [{ id }] = await sql<{ id: string }>(
          "INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']::text[]) RETURNING id",
          `fi995-db-${tag}-${sufixo}`,
        );
        tenants.push(id);
        return id;
      };
      const A = await novaOrg("a");
      const B = await novaOrg("b");

      // Papéis DA ORGANIZAÇÃO (tenant_id = org): nenhum papel global nasce nem muda (banco compartilhado entre suítes).
      const COM = { key: "tenant_admin", perms: ["tenant_settings:read", "tenant_settings:update"] } as const;
      const SEM = { key: "auditor", perms: ["tenant_settings:read"] } as const;
      for (const papel of [COM, SEM]) {
        for (const p of papel.perms) {
          assert.ok((ROLE_PERMISSIONS as Record<string, readonly string[]>)[papel.key].includes(p), `o papel ${papel.key} do catálogo tem ${p}`);
        }
      }
      const papelDaOrg = async (tenantId: string, papel: { key: string; perms: readonly string[] }): Promise<string> => {
        const [{ id: roleId }] = await sql<{ id: string }>(
          "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $3, 'tenant') RETURNING id",
          tenantId,
          papel.key,
          `${papel.key} (sonda fi995)`,
        );
        for (const permissao of papel.perms) {
          await sql("INSERT INTO permissions (key, description) VALUES ($1, $1) ON CONFLICT (key) DO NOTHING", permissao);
          await sql(
            "INSERT INTO role_permissions (role_id, permission_id) SELECT $1::uuid, id FROM permissions WHERE key = $2 ON CONFLICT (role_id, permission_id) DO NOTHING",
            roleId,
            permissao,
          );
        }
        return roleId;
      };
      const roles = new Map<string, string>();
      const papel = async (tenantId: string, def: typeof COM | typeof SEM) => {
        const k = `${tenantId}:${def.key}`;
        if (!roles.has(k)) roles.set(k, await papelDaOrg(tenantId, def));
        return roles.get(k)!;
      };
      const novoUsuario = async (tenantId: string, tag: string, def?: typeof COM | typeof SEM) => {
        const email = `fi995-db-${tag}-${sufixo}@example.com`;
        const [{ id }] = await sql<{ id: string }>(
          "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id",
          tenantId,
          `Usuário ${tag} ${sufixo}`,
          email,
        );
        if (def) await sql("INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)", tenantId, id, await papel(tenantId, def));
        return { id, email, tenantId, key: def?.key ?? "" };
      };
      const adminA = await novoUsuario(A, "adm-a", COM);
      const semA = await novoUsuario(A, "aud-a", SEM);
      const alvoA = await novoUsuario(A, "alvo-a");
      const adminB = await novoUsuario(B, "adm-b", COM);
      const alvoB = await novoUsuario(B, "alvo-b");
      await admin.userAccessScope.createMany({
        data: [adminA, adminB].map(({ id: user_id, tenantId: tenant_id }) => ({
          tenant_id, user_id, scope_type: "ORGANIZATION" as const, created_by: user_id, updated_by: user_id,
        })),
      });

      const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos, { signAccessToken }] = await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
        import("../src/modules/auth/index.js"),
      ]);
      const client = efemera.client;
      const core = new PrismaCoreSaasService(
        new PrismaCoreSaasStore(
          client,
          new repos.TenantRepository(client),
          new repos.UserRepository(client),
          new repos.RoleRepository(client),
          new repos.UserRoleRepository(client),
          new repos.AuditLogRepository(client),
        ),
      );
      server = createApp(core).listen(0, "127.0.0.1");
      await new Promise<void>((r) => server!.once("listening", () => r()));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const http = async (method: string, rota: string, token: string, body?: unknown): Promise<Resp> => {
        const res = await fetch(`${base}${rota}`, {
          method,
          headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        let j: any;
        try {
          j = JSON.parse(text);
        } catch {
          j = undefined;
        }
        return { s: res.status, j, text };
      };
      const tok = (u: { id: string; tenantId: string; email: string; key: string }) =>
        signAccessToken({ user_id: u.id, tenant_id: u.tenantId, email: u.email, roles: [u.key] as never });
      const tokAdmA = await tok(adminA);
      const tokSemA = await tok(semA);
      const tokAdmB = await tok(adminB);
      const LIMITS = "/api/v1/parties/external-lookups/limits";

      // Sementes pela própria API: cada organização com o teto do seu alvo.
      const putA = await http("PUT", `${LIMITS}/${alvoA.id}`, tokAdmA, { daily_limit: 30 });
      assert.equal(putA.s, 200, `controle: A define o teto do próprio usuário: ${putA.text}`);
      const putB = await http("PUT", `${LIMITS}/${alvoB.id}`, tokAdmB, { daily_limit: 15 });
      assert.equal(putB.s, 200, `controle: B define o teto do próprio usuário: ${putB.text}`);
      const listaB = await http("GET", `${LIMITS}?limit=200`, tokAdmB);
      assert.equal(listaB.s, 200, listaB.text);
      assert.ok(listaB.text.includes(alvoB.id), "controle: B lista o teto do próprio usuário");

      // Foto das tabelas de teto e uso das DUAS organizações e do total, pela conexão administrativa (vê tudo).
      const foto = async () =>
        sql<{ org: string; linhas: string | null; usos: number }>(
          `SELECT t.id::text AS org,
                  (SELECT json_agg(row_to_json(l) ORDER BY l.user_id)::text FROM external_lookup_limits l WHERE l.tenant_id = t.id) AS linhas,
                  (SELECT count(*)::int FROM external_lookup_daily_usages d WHERE d.tenant_id = t.id) AS usos
             FROM tenants t WHERE t.id = ANY($1::uuid[]) ORDER BY t.id`,
          [A, B],
        );
      const total = async () => (await sql<{ n: number }>("SELECT count(*)::int AS n FROM external_lookup_limits"))[0].n;
      const antes = await foto();
      const totalAntes = await total();
      assert.equal(antes.length, 2);
      assert.ok(antes.every((o) => o.linhas), "as duas organizações têm teto antes das sondas");

      const semId = (r: Resp) => ({ s: r.s, error: r.j?.error ?? r.j });
      const inexistente = randomUUID();

      await t.test("CAMADA 1 · GET: A não lista o teto do usuário de B", async () => {
        const lista = await http("GET", `${LIMITS}?limit=200`, tokAdmA);
        assert.equal(lista.s, 200, lista.text);
        assert.ok(lista.text.includes(alvoA.id), "controle: A lista o próprio teto");
        assert.ok(!lista.text.includes(alvoB.id), "VAZAMENTO: a lista de A traz o teto do usuário de B");
        assert.ok(!lista.text.includes(`alvo-b ${sufixo}`), "VAZAMENTO: a lista de A traz o nome do usuário de B");
        assert.ok(
          (lista.j.data.items as Array<{ userId: string }>).every((i) => i.userId === alvoA.id),
          "VAZAMENTO: a lista de A traz teto de outra organização",
        );
      });

      await t.test("CAMADA 1 · PUT: A no usuário de B dá 404 igual ao de um id que não existe; nada muda em A nem em B", async () => {
        for (const body of [{ daily_limit: 999 }, { daily_limit: null }]) {
          const deB = await http("PUT", `${LIMITS}/${alvoB.id}`, tokAdmA, body);
          const nada = await http("PUT", `${LIMITS}/${inexistente}`, tokAdmA, body);
          assert.equal(deB.s, 404, `PUT ${JSON.stringify(body)} no usuário de B por A: ${deB.s} ${deB.text}`);
          assert.deepEqual(semId(deB), semId(nada), "o 404 do usuário de B difere do 404 de um id inexistente");
        }
        assert.deepEqual(await foto(), antes, "o banco mudou: teto de A ou de B inserido, alterado ou removido");
        assert.equal(await total(), totalAntes, "a contagem total de tetos mudou");
      });

      await t.test("CAMADA 1 · permissão: sem tenant_settings:update GET e PUT dão 403 e nada muda; com ela, 200", async () => {
        const get = await http("GET", `${LIMITS}?limit=200`, tokSemA);
        assert.equal(get.s, 403, `GET sem a permissão: ${get.s} ${get.text}`);
        assert.ok(!get.text.includes(alvoA.id), "o 403 traz dado de teto");
        for (const alvo of [alvoA.id, alvoB.id]) {
          const put = await http("PUT", `${LIMITS}/${alvo}`, tokSemA, { daily_limit: 7 });
          assert.equal(put.s, 403, `PUT sem a permissão (${alvo === alvoA.id ? "A" : "B"}): ${put.s} ${put.text}`);
        }
        assert.deepEqual(await foto(), antes, "o banco mudou com o PUT negado");
        const getOk = await http("GET", `${LIMITS}?limit=200`, tokAdmA);
        assert.equal(getOk.s, 200, `GET com a permissão: ${getOk.text}`);
        const putOk = await http("PUT", `${LIMITS}/${alvoA.id}`, tokAdmA, { daily_limit: 30 });
        assert.equal(putOk.s, 200, `PUT com a permissão: ${putOk.text}`);
        assert.deepEqual(putOk.j, { data: { userId: alvoA.id, dailyLimit: 30 } });
      });

      await t.test("CAMADA 2 · o filtro de organização do repositório isola sozinho (conexão que contorna o RLS)", async () => {
        const [pAdmin] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
          "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
        );
        assert.ok(pAdmin.rolsuper || pAdmin.rolbypassrls, "a camada 2 exige a conexão administrativa com bypass de RLS");
        const { PrismaExternalLookupRepository } = await import("../src/modules/parties/external-lookup/external-lookup-prisma.repository.js");
        const repo = new PrismaExternalLookupRepository(admin);
        const agora = new Date();
        // O PUT legítimo do item anterior regravou o teto de A (updated_at); a régua desta camada é a foto de agora.
        const antes2 = await foto();
        // Controle: sem RLS, a linha de B é visível por B.
        assert.ok((await repo.listLimits(B, agora, { limit: 200 })).items.some((i) => i.userId === alvoB.id), "controle: B lista o próprio teto");
        const lista = await repo.listLimits(A, agora, { limit: 200 });
        assert.deepEqual(lista.items.map((i) => i.userId), [alvoA.id], "VAZAMENTO: listLimits(A) traz teto de outra organização");
        const quota = await repo.getQuotaState(A, alvoB.id, agora);
        assert.equal(quota.dailyLimit, null, "VAZAMENTO: getQuotaState(A, usuário de B) devolve o teto de B");
        for (const valor of [999, null]) {
          await assert.rejects(
            repo.setDailyLimit(A, alvoB.id, valor, adminA.id),
            (e: { status?: number; statusCode?: number }) => (e.status ?? e.statusCode) === 404,
            `VAZAMENTO: setDailyLimit(A, usuário de B, ${valor}) não deu 404`,
          );
        }
        assert.deepEqual(await foto(), antes2, "o banco mudou pela camada 2");
        assert.equal(await total(), totalAntes, "a contagem total de tetos mudou pela camada 2");
      });
    } finally {
      if (server) await new Promise<void>((r) => server!.close(() => r()));
      try {
        const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
        await drainCloudUsageBestEffortForTests();
      } catch {
        // sem uso de nuvem pendente
      }
      for (const tenantId of tenants) await teardown(admin, tenantId);
      await efemera.drop();
      await admin.$disconnect();
    }
  });
}

// Teardown ESCOPADO às organizações descartáveis (idioma de `wo-leitura-scope-db.test.ts`); nunca curinga.
async function teardown(admin: PrismaClient, tenantId: string): Promise<void> {
  const tabelas: Array<{ table_name: string }> = await admin.$queryRawUnsafe(
    `SELECT c.table_name FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name`,
  );
  await admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenantId);
    for (const { table_name } of tabelas) await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
    await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
    // Mesmo prazo do teardown do #984: um DELETE por tabela com tenant_id estoura os 5 s padrão sob a carga da CI.
  }, { maxWait: 10_000, timeout: 120_000 });
  for (const { table_name } of tabelas) {
    const [{ n }]: Array<{ n: number }> = await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
    assert.equal(n, 0, `teardown deixou ${n} linha(s) em ${table_name} da organização descartável`);
  }
}

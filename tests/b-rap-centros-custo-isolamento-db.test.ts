import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// PR #987 (cadastro web de centros de custo) — T-08-db: isolamento entre organizações no PostgreSQL REAL.
//
// CAMADA 1 (a forma de produção): o app inteiro fala como o papel efêmero do arnês (`createEphemeralRole`:
// NOSUPERUSER NOBYPASSRLS, só DML), com a postura ASSERIDA por execução; `CORE_SAAS_PERSISTENCE=prisma`, RBAC
// persistente e JWT. A organização A, com permissão de ler e alterar centros de custo, NÃO lista, NÃO lê e NÃO altera
// o centro de custo da organização B: 404 uniforme (status e corpo iguais aos de um id que não existe) e o banco
// inalterado (contagem e conteúdo da linha de B antes e depois, lidos pela conexão administrativa).
//
// CAMADA 2 (o filtro do repositório, sozinho): `PrismaCostCenterRepository` direto sobre a conexão administrativa,
// que CONTORNA o RLS (postura asserida: superusuário ou BYPASSRLS). Aqui o único muro é o `tenant_id` no `where` do
// repositório. Existe porque, sob o papel sem bypass, o RLS FORCE de `cost_centers` isola mesmo sem o filtro do
// repositório (defesa em profundidade): sem esta camada, retirar o filtro (M-08) não deixaria teste nenhum vermelho.
//
// Sem DATABASE_URL, o arquivo declara o pulo (forma canônica do runner).

const connectionString = process.env.DATABASE_URL;

type Resp = { s: number; j: any; text: string };

if (!connectionString) {
  test("T-08-db: isolamento dos centros de custo entre organizações exige DATABASE_URL", {
    skip: "Defina DATABASE_URL (banco migrado) para executar o T-08-db.",
  });
} else {
  test("T-08-db — centros de custo: A não lista, não lê e não altera o de B (papel NOSUPERUSER NOBYPASSRLS)", { timeout: 300_000 }, async (t) => {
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
          "INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['finance']::text[]) RETURNING id",
          `iso987-db-${tag}-${sufixo}`,
        );
        tenants.push(id);
        return id;
      };
      const A = await novaOrg("a");
      const B = await novaOrg("b");

      // Papel DA ORGANIZAÇÃO (tenant_id = org), só com as três permissões de centro de custo: nenhum papel global nasce
      // nem muda (o banco é compartilhado com outras suítes; o ratchet `db-shared-system-role-delete-guard` vigia).
      const PERMS = ["cost_centers:read", "cost_centers:create", "cost_centers:update"] as const;
      const PAPEL = "finance";
      for (const p of PERMS) {
        assert.ok((ROLE_PERMISSIONS as Record<string, readonly string[]>)[PAPEL].includes(p), `o papel ${PAPEL} do catálogo tem ${p}`);
      }
      const papelDaOrg = async (tenantId: string): Promise<string> => {
        const [{ id: roleId }] = await sql<{ id: string }>(
          "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $3, 'tenant') RETURNING id",
          tenantId,
          PAPEL,
          "Financeiro (sonda iso987)",
        );
        for (const permissao of PERMS) {
          await sql("INSERT INTO permissions (key, description) VALUES ($1, $1) ON CONFLICT (key) DO NOTHING", permissao);
          await sql(
            "INSERT INTO role_permissions (role_id, permission_id) SELECT $1::uuid, id FROM permissions WHERE key = $2 ON CONFLICT (role_id, permission_id) DO NOTHING",
            roleId,
            permissao,
          );
        }
        return roleId;
      };
      const novoUsuario = async (tenantId: string, tag: string) => {
        const email = `iso987-db-${tag}-${sufixo}@example.com`;
        const [{ id }] = await sql<{ id: string }>(
          "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id",
          tenantId,
          `Usuário ${tag}`,
          email,
        );
        await sql("INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)", tenantId, id, await papelDaOrg(tenantId));
        // A trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) só abre esta rota para quem vê a empresa inteira.
        await sql("INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)", tenantId, id);
        return { id, email, tenantId };
      };
      const uA = await novoUsuario(A, "fin-a");
      const uB = await novoUsuario(B, "fin-b");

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
      const tokA = await signAccessToken({ user_id: uA.id, tenant_id: A, email: uA.email, roles: [PAPEL] as never });
      const tokB = await signAccessToken({ user_id: uB.id, tenant_id: B, email: uB.email, roles: [PAPEL] as never });

      // Sementes pela própria API, cada organização com o seu centro de custo.
      const criar = async (tok: string, nome: string) => {
        const r = await http("POST", "/api/v1/cost-centers", tok, { name: nome, description: `descrição ${nome}` });
        assert.equal(r.s, 201, `criar ${nome}: ${r.text}`);
        return r.j.data.id as string;
      };
      const ccA = await criar(tokA, `Centro A ${sufixo}`);
      const ccB = await criar(tokB, `Centro B ${sufixo}`);
      const NOME_B = `Centro B ${sufixo}`;

      // Controle positivo: B enxerga o próprio centro (a sonda mede algo que existe).
      const propria = await http("GET", `/api/v1/cost-centers/${ccB}`, tokB);
      assert.equal(propria.s, 200, `controle: B lê o próprio centro: ${propria.text}`);
      const listaB = await http("GET", "/api/v1/cost-centers?limit=100", tokB);
      assert.equal(listaB.s, 200);
      assert.ok(JSON.stringify(listaB.j).includes(ccB), "controle: B lista o próprio centro");

      const fotoB = async () =>
        sql<{ n: number; linha: string }>(
          `SELECT (SELECT count(*)::int FROM cost_centers WHERE tenant_id = $1::uuid) AS n,
                  (SELECT row_to_json(cc)::text FROM cost_centers cc WHERE cc.id = $2::uuid) AS linha`,
          B,
          ccB,
        );
      const [antes] = await fotoB();
      assert.ok(antes.linha, "a linha de B existe antes");
      const [{ total: totalAntes }] = await sql<{ total: number }>("SELECT count(*)::int AS total FROM cost_centers");

      const semId = (r: Resp) => ({ s: r.s, error: r.j?.error ?? r.j });
      const inexistente = randomUUID();

      await t.test("CAMADA 1 · A não lista o centro de B (lista, busca pelo nome e uso agregado)", async () => {
        const lista = await http("GET", "/api/v1/cost-centers?limit=100", tokA);
        assert.equal(lista.s, 200, lista.text);
        assert.ok(lista.text.includes(ccA), "controle: A lista o próprio centro");
        assert.ok(!lista.text.includes(ccB), "VAZAMENTO: a lista de A traz o centro de B");
        const busca = await http("GET", `/api/v1/cost-centers?search=${encodeURIComponent(NOME_B)}`, tokA);
        assert.equal(busca.s, 200, busca.text);
        assert.ok(!busca.text.includes(ccB) && !busca.text.includes(NOME_B), "VAZAMENTO: a busca pelo nome de B devolve o centro de B");
        const uso = await http("GET", "/api/v1/cost-centers/usage", tokA);
        assert.ok(uso.s === 200, `uso agregado: ${uso.text}`);
        assert.ok(!uso.text.includes(ccB) && !uso.text.includes(NOME_B), "VAZAMENTO: o uso agregado de A traz o centro de B");
      });

      await t.test("CAMADA 1 · A não lê o centro de B: 404 igual ao de um id que não existe", async () => {
        const deB = await http("GET", `/api/v1/cost-centers/${ccB}`, tokA);
        const nada = await http("GET", `/api/v1/cost-centers/${inexistente}`, tokA);
        assert.equal(deB.s, 404, `GET do centro de B por A: ${deB.s} ${deB.text}`);
        assert.deepEqual(semId(deB), semId(nada), "o 404 do centro de B difere do 404 de um id inexistente");
        assert.ok(!deB.text.includes(NOME_B), "o corpo do 404 traz o nome de B");
      });

      await t.test("CAMADA 1 · A não altera o centro de B: 404 igual e o banco inalterado", async () => {
        const deB = await http("PATCH", `/api/v1/cost-centers/${ccB}`, tokA, { name: `Invadido ${sufixo}`, is_active: false });
        const nada = await http("PATCH", `/api/v1/cost-centers/${inexistente}`, tokA, { name: `Invadido ${sufixo}`, is_active: false });
        assert.equal(deB.s, 404, `PATCH do centro de B por A: ${deB.s} ${deB.text}`);
        assert.deepEqual(semId(deB), semId(nada), "o 404 do PATCH no centro de B difere do 404 de um id inexistente");
        const [depois] = await fotoB();
        assert.deepEqual(depois, antes, "o banco mudou: contagem ou conteúdo da linha de B");
      });

      await t.test("CAMADA 2 · o filtro de organização do repositório isola sozinho (conexão que contorna o RLS)", async () => {
        const [pAdmin] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
          "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
        );
        assert.ok(pAdmin.rolsuper || pAdmin.rolbypassrls, "a camada 2 exige a conexão administrativa com bypass de RLS");
        const { PrismaCostCenterRepository } = await import(
          "../src/modules/registry/financial-classifications/financial-classifications-prisma.repository.js"
        );
        const repo = new PrismaCostCenterRepository(admin);
        // Controle: sem RLS, a linha de B é visível por B.
        assert.equal((await repo.findById(B, ccB))?.id, ccB, "controle: o repositório acha o centro de B pela organização B");
        assert.equal(await repo.findById(A, ccB), undefined, "VAZAMENTO: findById(A, centro de B) devolve o centro");
        assert.equal(await repo.findByName(A, NOME_B), undefined, "VAZAMENTO: findByName(A, nome de B) devolve o centro");
        const lista = await repo.list({ tenantId: A, limit: 500, offset: 0 } as never);
        assert.ok(!lista.items.some((i: { id: string }) => i.id === ccB), "VAZAMENTO: list(A) traz o centro de B");
        assert.ok(lista.items.every((i: { tenantId: string }) => i.tenantId === A), "VAZAMENTO: list(A) traz centro de outra organização");
        const alterado = await repo.update({ tenantId: A, costCenterId: ccB, name: `Invadido ${sufixo}`, isActive: false, updatedBy: uA.id } as never);
        assert.equal(alterado, undefined, "VAZAMENTO: update(A, centro de B) alterou");
        const [depois] = await fotoB();
        assert.deepEqual(depois, antes, "o banco mudou pela camada 2: contagem ou conteúdo da linha de B");
      });

      const [{ total: totalDepois }] = await sql<{ total: number }>("SELECT count(*)::int AS total FROM cost_centers");
      assert.equal(totalDepois, totalAntes, "a contagem total de centros de custo mudou durante as sondas");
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

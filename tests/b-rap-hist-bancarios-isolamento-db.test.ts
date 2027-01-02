import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// PR #984 (cadastro de históricos bancários, F1) — isolamento entre organizações no PostgreSQL REAL, para o recurso
// `financial-categories` com kind HISTORICO: listar, ler por id, criar, editar e desativar.
//
// CAMADA 1 (a forma de produção): o app inteiro fala como o papel efêmero do arnês (`createEphemeralRole`:
// NOSUPERUSER NOBYPASSRLS, só DML), com a postura ASSERIDA por execução; `CORE_SAAS_PERSISTENCE=prisma`, RBAC
// persistente e JWT. A organização A, com permissão de ler, criar e alterar categorias, NÃO lista, NÃO lê, NÃO edita
// e NÃO desativa o histórico da organização B, nem altera o histórico GLOBAL (catálogo comum, `tenant_id IS NULL`):
// 404 uniforme (status e corpo iguais aos de um id que não existe) e o banco inalterado (contagem e conteúdo das
// linhas de B e da global, lidos pela conexão administrativa). Criar com `tenant_id` de B no corpo grava em A.
//
// CAMADA 2 (o filtro do repositório, sozinho): `PrismaFinancialCategoryRepository` direto sobre a conexão
// administrativa, que CONTORNA o RLS (postura asserida: superusuário ou BYPASSRLS). Aqui o único muro é o escopo de
// organização no `where` do repositório. Existe porque, sob o papel sem bypass, o RLS FORCE de `financial_categories`
// isola mesmo sem o filtro do repositório (defesa em profundidade): sem esta camada, retirar o filtro não deixaria
// teste nenhum vermelho.
//
// Nenhum papel global é tocado: cada organização ganha um papel PRÓPRIO (tenant_id = org) só com as três permissões.
// Sem DATABASE_URL, o arquivo declara o pulo (forma canônica do runner).

const connectionString = process.env.DATABASE_URL;

type Resp = { s: number; j: any; text: string };

if (!connectionString) {
  test("isolamento dos históricos bancários entre organizações exige DATABASE_URL", {
    skip: "Defina DATABASE_URL (banco migrado) para executar o teste de isolamento dos históricos bancários.",
  });
} else {
  test("históricos bancários: A não lista, não lê, não edita e não desativa o de B (papel NOSUPERUSER NOBYPASSRLS)", { timeout: 300_000 }, async (t) => {
    process.env.LOG_LEVEL = "silent";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.JWT_SECRET = process.env.JWT_SECRET ?? "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "15m";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString) as unknown as PrismaClient;
    const efemera = await createEphemeralRole(admin, connectionString);
    (globalThis as { prisma?: unknown }).prisma = efemera.client;
    const tenants: string[] = [];
    let globalId: string | undefined;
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
          `iso984-db-${tag}-${sufixo}`,
        );
        tenants.push(id);
        return id;
      };
      const A = await novaOrg("a");
      const B = await novaOrg("b");

      const PERMS = ["financial_categories:read", "financial_categories:create", "financial_categories:update"] as const;
      const PAPEL = "finance";
      for (const p of PERMS) {
        assert.ok((ROLE_PERMISSIONS as Record<string, readonly string[]>)[PAPEL].includes(p), `o papel ${PAPEL} do catálogo tem ${p}`);
      }
      const papelDaOrg = async (tenantId: string): Promise<string> => {
        const [{ id: roleId }] = await sql<{ id: string }>(
          "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $3, 'tenant') RETURNING id",
          tenantId,
          PAPEL,
          "Financeiro (sonda iso984)",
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
        const email = `iso984-db-${tag}-${sufixo}@example.com`;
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

      // Histórico GLOBAL (catálogo comum), semeado pela conexão administrativa: visível a todos, editável por ninguém daqui.
      globalId = randomUUID();
      const NOME_GLOBAL = `Histórico global iso984 ${sufixo}`;
      await sql(
        "INSERT INTO financial_categories (id, tenant_id, kind, name) VALUES ($1::uuid, NULL, 'HISTORICO', $2)",
        globalId,
        NOME_GLOBAL,
      );

      // Sementes pela própria API, cada organização com o seu histórico.
      const criar = async (tok: string, nome: string, extra: Record<string, unknown> = {}) => {
        const r = await http("POST", "/api/v1/financial-categories", tok, { kind: "HISTORICO", name: nome, description: `descrição ${nome}`, ...extra });
        assert.equal(r.s, 201, `criar ${nome}: ${r.text}`);
        return r.j.data.id as string;
      };
      const NOME_A = `Histórico A ${sufixo}`;
      const NOME_B = `Histórico B ${sufixo}`;
      const hA = await criar(tokA, NOME_A);
      const hB = await criar(tokB, NOME_B);

      // Controle positivo: B enxerga o próprio histórico (a sonda mede algo que existe).
      const propria = await http("GET", `/api/v1/financial-categories/${hB}`, tokB);
      assert.equal(propria.s, 200, `controle: B lê o próprio histórico: ${propria.text}`);
      const listaB = await http("GET", "/api/v1/financial-categories?kind=HISTORICO&limit=100", tokB);
      assert.equal(listaB.s, 200, listaB.text);
      assert.ok(listaB.text.includes(hB), "controle: B lista o próprio histórico");

      const foto = async () =>
        sql<{ nB: number; linhaB: string; linhaGlobal: string; nGlobal: number }>(
          `SELECT (SELECT count(*)::int FROM financial_categories WHERE tenant_id = $1::uuid) AS "nB",
                  (SELECT row_to_json(fc)::text FROM financial_categories fc WHERE fc.id = $2::uuid) AS "linhaB",
                  (SELECT row_to_json(fc)::text FROM financial_categories fc WHERE fc.id = $3::uuid) AS "linhaGlobal",
                  (SELECT count(*)::int FROM financial_categories WHERE tenant_id IS NULL) AS "nGlobal"`,
          B,
          hB,
          globalId,
        );
      const [antes] = await foto();
      assert.ok(antes.linhaB && antes.linhaGlobal, "as linhas de B e a global existem antes");

      const semId = (r: Resp) => ({ s: r.s, error: r.j?.error ?? r.j });
      const inexistente = randomUUID();

      await t.test("CAMADA 1 · listar: A não vê o histórico de B (lista HISTORICO, busca pelo nome, inativos)", async () => {
        const lista = await http("GET", "/api/v1/financial-categories?kind=HISTORICO&limit=100", tokA);
        assert.equal(lista.s, 200, lista.text);
        assert.ok(lista.text.includes(hA), "controle: A lista o próprio histórico");
        assert.ok(!lista.text.includes(hB), "VAZAMENTO: a lista de A traz o histórico de B");
        const itens = lista.j?.items ?? lista.j?.data?.items ?? [];
        assert.ok(Array.isArray(itens) && itens.length > 0, `forma da lista: ${lista.text.slice(0, 200)}`);
        const busca = await http("GET", `/api/v1/financial-categories?search=${encodeURIComponent(NOME_B)}`, tokA);
        assert.equal(busca.s, 200, busca.text);
        assert.ok(!busca.text.includes(hB) && !busca.text.includes(NOME_B), "VAZAMENTO: a busca pelo nome de B devolve o histórico de B");
        const inativos = await http("GET", "/api/v1/financial-categories?kind=HISTORICO&is_active=false&limit=100", tokA);
        assert.equal(inativos.s, 200, inativos.text);
        assert.ok(!inativos.text.includes(hB), "VAZAMENTO: a lista de inativos de A traz o histórico de B");
      });

      await t.test("CAMADA 1 · ler por id: o de B dá 404 igual ao de um id que não existe", async () => {
        const deB = await http("GET", `/api/v1/financial-categories/${hB}`, tokA);
        const nada = await http("GET", `/api/v1/financial-categories/${inexistente}`, tokA);
        assert.equal(deB.s, 404, `GET do histórico de B por A: ${deB.s} ${deB.text}`);
        assert.deepEqual(semId(deB), semId(nada), "o 404 do histórico de B difere do 404 de um id inexistente");
        assert.ok(!deB.text.includes(NOME_B), "o corpo do 404 traz o nome de B");
        const global = await http("GET", `/api/v1/financial-categories/${globalId}`, tokA);
        assert.equal(global.s, 200, `controle: A lê o histórico global: ${global.text}`);
      });

      await t.test("CAMADA 1 · criar: tenant_id de B no corpo não é autoridade (grava em A, B intocada)", async () => {
        const nome = `Histórico forjado ${sufixo}`;
        const id = await criar(tokA, nome, { tenant_id: B, tenantId: B });
        const [linha] = await sql<{ tenant_id: string }>("SELECT tenant_id::text FROM financial_categories WHERE id = $1::uuid", id);
        assert.equal(linha?.tenant_id, A, "VAZAMENTO: o histórico criado por A com tenant_id de B não ficou em A");
        const [agora] = await foto();
        assert.equal(agora.nB, antes.nB, "a contagem de B mudou com a criação forjada de A");
        const listaDeB = await http("GET", "/api/v1/financial-categories?kind=HISTORICO&limit=100", tokB);
        assert.ok(!listaDeB.text.includes(id), "VAZAMENTO: B lista o histórico criado por A");
      });

      await t.test("CAMADA 1 · editar e desativar o de B: 404 igual e o banco inalterado", async () => {
        const editaB = await http("PATCH", `/api/v1/financial-categories/${hB}`, tokA, { name: `Invadido ${sufixo}`, description: "invadido" });
        const editaNada = await http("PATCH", `/api/v1/financial-categories/${inexistente}`, tokA, { name: `Invadido ${sufixo}`, description: "invadido" });
        assert.equal(editaB.s, 404, `PATCH (editar) do histórico de B por A: ${editaB.s} ${editaB.text}`);
        assert.deepEqual(semId(editaB), semId(editaNada), "o 404 do editar no histórico de B difere do 404 de um id inexistente");
        const desativaB = await http("PATCH", `/api/v1/financial-categories/${hB}`, tokA, { is_active: false });
        const desativaNada = await http("PATCH", `/api/v1/financial-categories/${inexistente}`, tokA, { is_active: false });
        assert.equal(desativaB.s, 404, `PATCH (desativar) do histórico de B por A: ${desativaB.s} ${desativaB.text}`);
        assert.deepEqual(semId(desativaB), semId(desativaNada), "o 404 do desativar no histórico de B difere do 404 de um id inexistente");
        const [depois] = await foto();
        assert.deepEqual(depois.linhaB, antes.linhaB, "o banco mudou: conteúdo da linha de B");
        assert.equal(depois.nB, antes.nB, "o banco mudou: contagem de B");
      });

      await t.test("CAMADA 1 · editar e desativar o histórico GLOBAL: 404 e a linha global inalterada", async () => {
        const edita = await http("PATCH", `/api/v1/financial-categories/${globalId}`, tokA, { name: `Invadido ${sufixo}` });
        assert.equal(edita.s, 404, `PATCH (editar) do global por A: ${edita.s} ${edita.text}`);
        const desativa = await http("PATCH", `/api/v1/financial-categories/${globalId}`, tokA, { is_active: false });
        assert.equal(desativa.s, 404, `PATCH (desativar) do global por A: ${desativa.s} ${desativa.text}`);
        const [depois] = await foto();
        assert.deepEqual(depois.linhaGlobal, antes.linhaGlobal, "o banco mudou: conteúdo da linha global");
        assert.equal(depois.nGlobal, antes.nGlobal, "o banco mudou: contagem global");
      });

      await t.test("CAMADA 1 · controle: A edita e desativa o próprio histórico", async () => {
        const edita = await http("PATCH", `/api/v1/financial-categories/${hA}`, tokA, { name: `${NOME_A} editado` });
        assert.equal(edita.s, 200, `controle: A edita o próprio: ${edita.text}`);
        const desativa = await http("PATCH", `/api/v1/financial-categories/${hA}`, tokA, { is_active: false });
        assert.equal(desativa.s, 200, `controle: A desativa o próprio: ${desativa.text}`);
        const [linha] = await sql<{ is_active: boolean }>("SELECT is_active FROM financial_categories WHERE id = $1::uuid", hA);
        assert.equal(linha?.is_active, false, "controle: o próprio de A ficou inativo");
      });

      await t.test("CAMADA 2 · o filtro de organização do repositório isola sozinho (conexão que contorna o RLS)", async () => {
        const [pAdmin] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
          "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
        );
        assert.ok(pAdmin.rolsuper || pAdmin.rolbypassrls, "a camada 2 exige a conexão administrativa com bypass de RLS");
        const { PrismaFinancialCategoryRepository } = await import(
          "../src/modules/registry/financial-classifications/financial-classifications-prisma.repository.js"
        );
        const repo = new PrismaFinancialCategoryRepository(admin);
        // Controle: sem RLS, a linha de B é visível por B, e a global por A.
        assert.equal((await repo.findVisibleById(B, hB))?.id, hB, "controle: o repositório acha o histórico de B pela organização B");
        assert.equal((await repo.findVisibleById(A, globalId!))?.id, globalId, "controle: o repositório acha o global pela organização A");
        assert.equal(await repo.findVisibleById(A, hB), undefined, "VAZAMENTO: findVisibleById(A, histórico de B) devolve o histórico");
        const lista = await repo.list({ tenantId: A, kind: "HISTORICO", limit: 500, offset: 0 } as never);
        assert.ok(!lista.items.some((i: { id: string }) => i.id === hB), "VAZAMENTO: list(A) traz o histórico de B");
        assert.ok(
          lista.items.every((i: { tenantId?: string }) => i.tenantId === undefined || i.tenantId === A),
          "VAZAMENTO: list(A) traz histórico de outra organização",
        );
        const busca = await repo.list({ tenantId: A, search: NOME_B, limit: 500, offset: 0 } as never);
        assert.equal(busca.total, 0, "VAZAMENTO: list(A, busca pelo nome de B) conta o histórico de B");
        const editado = await repo.update({ tenantId: A, financialCategoryId: hB, name: `Invadido ${sufixo}`, updatedBy: uA.id } as never);
        assert.equal(editado, undefined, "VAZAMENTO: update(A, histórico de B) editou");
        const desativado = await repo.update({ tenantId: A, financialCategoryId: hB, isActive: false, updatedBy: uA.id } as never);
        assert.equal(desativado, undefined, "VAZAMENTO: update(A, histórico de B) desativou");
        const global = await repo.update({ tenantId: A, financialCategoryId: globalId!, isActive: false, updatedBy: uA.id } as never);
        assert.equal(global, undefined, "VAZAMENTO: update(A, histórico global) desativou");
        const [depois] = await foto();
        assert.deepEqual(depois.linhaB, antes.linhaB, "o banco mudou pela camada 2: conteúdo da linha de B");
        assert.deepEqual(depois.linhaGlobal, antes.linhaGlobal, "o banco mudou pela camada 2: conteúdo da linha global");
      });
    } finally {
      if (server) await new Promise<void>((r) => server!.close(() => r()));
      try {
        const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
        await drainCloudUsageBestEffortForTests();
      } catch {
        // sem uso de nuvem pendente
      }
      if (globalId) await admin.$executeRawUnsafe("DELETE FROM financial_categories WHERE id = $1::uuid AND tenant_id IS NULL", globalId);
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
  // Só entra na transação a tabela que tem linha da organização: um DELETE em cada uma das 200+ segurava trava em todas e
  // esperava os ensaios de migração vizinhos até estourar o prazo (CI de 26/12: 121,8 s de 120 s). A conferência é em todas.
  const comLinha: string[] = [];
  for (const { table_name } of tabelas) {
    const achou: unknown[] = await admin.$queryRawUnsafe(`SELECT 1 AS um FROM "${table_name}" WHERE tenant_id = $1::uuid LIMIT 1`, tenantId);
    if (achou.length > 0) comLinha.push(table_name);
  }
  await admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenantId);
    for (const table_name of comLinha) await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
    await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
  }, { maxWait: 10_000, timeout: 120_000 });
  for (const { table_name } of tabelas) {
    const [{ n }]: Array<{ n: number }> = await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
    assert.equal(n, 0, `teardown deixou ${n} linha(s) em ${table_name} da organização descartável`);
  }
}

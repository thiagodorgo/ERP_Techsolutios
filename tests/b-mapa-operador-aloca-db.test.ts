import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

// B-MAPA-OPERADOR-ALOCA (D-DONO-1512-OPERADOR-ALOCA; P-OPALOCA-RECORTE = A, D-DONO-2012-RESPOSTAS-1730) — o Operador
// aloca chamado no Mapa, mas só na OS cujo PÁTIO (resolvido no servidor pela unidade da autoridade da OS) está no
// acesso dele. Filial vale pelos pátios dela; equipe e autoridade não ampliam; OS sem pátio resolvido exige a
// organização inteira. Fora disso: o MESMO 404 da OS inexistente, e nada é gravado.
//
// Arnês (errata E2, EE-F3): o app inteiro (`createApp`, JWT de verdade, `CORE_SAAS_PERSISTENCE=prisma`, RBAC persistente)
// fala como o papel efêmero `NOSUPERUSER NOBYPASSRLS`. Cada organização tem o módulo `field_operations` ligado e um papel
// POR CHAVE canônica, com as permissões EXATAS do catálogo. Nenhum cabeçalho de papel, usuário ou permissão: só
// `authorization: Bearer`. A semente e as fotos de contagem vão pela conexão administrativa.
//
// T-05-resolver-db chama o resolvedor de escopo da OS direto sobre a conexão administrativa (que contorna o RLS): é o
// filtro `tenant_id` do próprio resolvedor que barra a OS de outra organização (mutação M-05).

const connectionString = process.env.DATABASE_URL;

type Resp = { s: number; j: any; text: string };
type Contagem = { despachos: number; eventos: number; atribuicoes: number; auditoria: number; osAtribuidas: number };

if (!connectionString) {
  test("B-MAPA-OPERADOR-ALOCA db: o recorte do Operador no Postgres exige DATABASE_URL", {
    skip: "Defina DATABASE_URL (banco migrado) para executar a -db do B-MAPA-OPERADOR-ALOCA.",
  });
} else {
  test("B-MAPA-OPERADOR-ALOCA db — sob papel NOSUPERUSER NOBYPASSRLS, o Operador só aloca no próprio pátio", { timeout: 900_000 }, async (t) => {
    process.env.LOG_LEVEL = "silent";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.JWT_SECRET = process.env.JWT_SECRET ?? "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "15m";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString) as unknown as PrismaClient;
    const efemera = await createEphemeralRole(admin, connectionString);
    (globalThis as { prisma?: unknown }).prisma = efemera.client;
    let server: Server | undefined;

    try {
      const postura = await efemera.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(postura, [{ rolsuper: false, rolbypassrls: false }], "o papel efêmero tem de ser NOSUPERUSER NOBYPASSRLS");

      const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
      const sql = <T = Record<string, unknown>>(texto: string, ...p: unknown[]) => admin.$queryRawUnsafe<T[]>(texto, ...p);
      const sufixo = randomUUID().slice(0, 8);

      // ---------- semente ----------
      // Papéis GLOBAIS (tenant_id NULL) pelo helper compartilhado (`ensureSharedGlobalRole`, sob a trava consultiva
      // do provisionamento): papel por organização com chave canônica polui as suítes de grant que contam
      // `roles.key` no banco compartilhado da CI (desvio declarado da EE-F3; o papel efetivo é o mesmo do catálogo).
      // Papel global de chave provisionada é catálogo: não se apaga no fim.
      const papeisDaOrg = new Map<string, string>();
      const papel = async (_tenant: string, key: string): Promise<string> => {
        const existente = papeisDaOrg.get(key);
        if (existente) return existente;
        const permissoes = [...((ROLE_PERMISSIONS as Record<string, readonly string[]>)[key] ?? [])];
        assert.ok(permissoes.length > 0, `o catálogo não tem o papel ${key}`);
        const { id } = await ensureSharedGlobalRole(admin, { key });
        await sql("INSERT INTO permissions (key, description) SELECT k, k FROM unnest($1::text[]) AS k ON CONFLICT (key) DO NOTHING", permissoes);
        await sql(
          "INSERT INTO role_permissions (role_id, permission_id) SELECT $1::uuid, p.id FROM permissions p WHERE p.key = ANY($2::text[]) ON CONFLICT (role_id, permission_id) DO NOTHING",
          id,
          permissoes,
        );
        papeisDaOrg.set(key, id);
        return id;
      };
      const novaOrgCom = async (tag: string, modulos: "com-modulo" | "sem-modulo"): Promise<string> => {
        const [{ id }] = await sql<{ id: string }>(
          modulos === "com-modulo"
            ? "INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['field_operations']::text[]) RETURNING id::text"
            : "INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY[]::text[]) RETURNING id::text",
          `opaloca-db-${tag}-${sufixo}`,
        );
        return id;
      };
      const A = await novaOrgCom("a", "com-modulo");
      const B = await novaOrgCom("b", "com-modulo");
      const C = await novaOrgCom("c", "sem-modulo");

      const emails = new Map<string, string>();
      const papeisDo = new Map<string, string[]>();
      const orgDo = new Map<string, string>();
      const usuario = async (tenant: string, tag: string, roles: string[]): Promise<string> => {
        const email = `opaloca-db-${tag}-${sufixo}@example.com`;
        const [{ id }] = await sql<{ id: string }>(
          "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id::text",
          tenant,
          `Usuário ${tag}`,
          email,
        );
        for (const key of roles) {
          await sql("INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)", tenant, id, await papel(tenant, key));
        }
        emails.set(id, email);
        papeisDo.set(id, roles);
        orgDo.set(id, tenant);
        return id;
      };
      type Escopo = { type: "ORGANIZATION" | "BRANCH" | "YARD" | "TEAM" | "AUTHORITY"; id?: string };
      const coluna: Record<Escopo["type"], string | null> = {
        ORGANIZATION: null,
        BRANCH: "branch_id",
        YARD: "yard_id",
        TEAM: "team_id",
        AUTHORITY: "jurisdiction_profile_id",
      };
      // Troca o acesso persistido do usuário (encolher o acesso é escrita em `user_access_scopes`, errata E2.5(i)).
      const definirEscopo = async (userId: string, escopos: readonly Escopo[]) => {
        const tenant = orgDo.get(userId)!;
        await sql("DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid AND user_id = $2::uuid", tenant, userId);
        for (const escopo of escopos) {
          const col = coluna[escopo.type];
          if (col === null) {
            await sql(
              "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)",
              tenant,
              userId,
            );
          } else {
            await sql(
              `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, ${col}, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`,
              tenant,
              userId,
              escopo.type,
              escopo.id,
            );
          }
        }
      };
      const novoId = async (texto: string, ...p: unknown[]) => (await sql<{ id: string }>(texto, ...p))[0].id;
      const estrutura = async (tenant: string, tag: string) => {
        const filial1 = await novoId("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $2) RETURNING id::text", tenant, `F1-${tag}-${sufixo}`);
        const filial2 = await novoId("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $2) RETURNING id::text", tenant, `F2-${tag}-${sufixo}`);
        const patio = async (filial: string, nome: string) =>
          novoId("INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Endereço Sintético') RETURNING id::text", tenant, filial, nome);
        const patio1 = await patio(filial1, "Pátio 1");
        const patio2 = await patio(filial2, "Pátio 2");
        const unidade = async (patioId: string | null, nome: string) =>
          novoId("INSERT INTO authority_units (tenant_id, kind, name, default_yard_id) VALUES ($1::uuid, 'UOP', $2, $3::uuid) RETURNING id::text", tenant, nome, patioId);
        const unidade1 = await unidade(patio1, "Unidade do pátio 1");
        const unidade2 = await unidade(patio2, "Unidade do pátio 2");
        const unidadeSemPatio = await unidade(null, "Unidade sem pátio");
        const equipe1 = await novoId("INSERT INTO teams (tenant_id, name) VALUES ($1::uuid, 'Equipe 1') RETURNING id::text", tenant);
        const perfil = await novoId(
          "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text",
          tenant,
        );
        return { filial1, filial2, patio1, patio2, unidade1, unidade2, unidadeSemPatio, equipe1, perfil };
      };
      const EA = await estrutura(A, "a");
      const EB = await estrutura(B, "b");
      let seqOs = 0;
      const novaOs = async (tenant: string, opcoes: { unidade?: string | null; equipe?: string | null } = {}) =>
        novoId(
          "INSERT INTO work_orders (tenant_id, code, title, authority_unit_id, team_id) VALUES ($1::uuid, $2, 'OS opaloca', $3::uuid, $4::uuid) RETURNING id::text",
          tenant,
          `OPAL-${sufixo}-${++seqOs}`,
          opcoes.unidade ?? null,
          opcoes.equipe ?? null,
        );

      const tecnicoA = await usuario(A, "tec-a", ["field_technician"]);
      // O mesmo técnico é alcançável nos dois pátios, inclusive depois da troca de acesso do ator.
      await definirEscopo(tecnicoA, [{ type: "YARD", id: EA.patio1 }, { type: "YARD", id: EA.patio2 }]);
      const tecnicoB = await usuario(B, "tec-b", ["field_technician"]);
      const gestorA = await usuario(A, "gestor-a", ["manager"]);
      await definirEscopo(gestorA, [{ type: "ORGANIZATION" }]);

      // ---------- app ----------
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
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
      const tokens = new Map<string, string>();
      const tok = async (userId: string) => {
        const existente = tokens.get(userId);
        if (existente) return existente;
        const novo = await signAccessToken({ user_id: userId, tenant_id: orgDo.get(userId)!, email: emails.get(userId)!, roles: papeisDo.get(userId)! as never });
        tokens.set(userId, novo);
        return novo;
      };
      const http = async (method: string, rota: string, userId: string, body?: unknown): Promise<Resp> => {
        const res = await fetch(`${base}${rota}`, {
          method,
          headers: { authorization: `Bearer ${await tok(userId)}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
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
      const forma = (r: Resp) => ({ s: r.s, code: r.j?.error?.code, reason: r.j?.error?.reason });
      const NAO_ENCONTRADO = { s: 404, code: "WORK_ORDER_NOT_FOUND", reason: "not_found" };
      const despachar = (ator: string, workOrderId: string, status: "assigned" | "draft" = "assigned", extra: Record<string, unknown> = {}) =>
        http("POST", "/operations/dispatches", ator, { workOrderId, operatorUserId: tecnicoA, status, ...extra });
      const ativar = (ator: string, dispatchId: string) => http("PATCH", `/operations/dispatches/${dispatchId}/status`, ator, { status: "assigned" });
      const contagem = async (tenant: string = A): Promise<Contagem> => {
        const [linha] = await sql<Contagem>(
          `SELECT (SELECT count(*) FROM field_dispatches WHERE tenant_id = $1::uuid)::int AS despachos,
                  (SELECT count(*) FROM field_dispatch_events WHERE tenant_id = $1::uuid)::int AS eventos,
                  (SELECT count(*) FROM work_order_assignments WHERE tenant_id = $1::uuid)::int AS atribuicoes,
                  (SELECT count(*) FROM audit_logs WHERE tenant_id = $1::uuid)::int AS auditoria,
                  (SELECT count(*) FROM work_orders WHERE tenant_id = $1::uuid AND (assigned_user_id IS NOT NULL OR assigned_operator_id IS NOT NULL))::int AS "osAtribuidas"`,
          tenant,
        );
        return linha;
      };
      const responsavel = async (osId: string) =>
        (await sql<{ u: string | null }>("SELECT assigned_user_id::text AS u FROM work_orders WHERE id = $1::uuid", osId))[0]?.u ?? null;
      const statusDoDespacho = async (dispatchId: string) =>
        (await sql<{ s: string }>("SELECT status AS s FROM field_dispatches WHERE id = $1::uuid", dispatchId))[0]?.s;
      // 404 sem escrita: forma igual à da OS inexistente e as contagens da organização A intactas. Mexer num despacho que já
      // existe responde como o DESPACHO inexistente (B-SEG-OS-PATIO, F3).
      const DESPACHO_NAO_ENCONTRADO = { ...NAO_ENCONTRADO, code: "FIELD_DISPATCH_NOT_FOUND" };
      const esperar404SemEscrita = async (rotulo: string, chamada: () => Promise<Resp>, esperado = NAO_ENCONTRADO) => {
        const antes = await contagem();
        const r = await chamada();
        assert.deepEqual(forma(r), esperado, `${rotulo}: ${r.text}`);
        assert.deepEqual(await contagem(), antes, `${rotulo}: houve escrita depois do 404`);
      };
      const esperarCriado = async (rotulo: string, chamada: () => Promise<Resp>) => {
        const r = await chamada();
        assert.equal(r.s, 201, `${rotulo}: ${r.text}`);
        return r.j.data.id as string;
      };

      // Atores do Operador, cada um com o próprio acesso.
      const opOrg = await usuario(A, "op-org", ["operator"]);
      await definirEscopo(opOrg, [{ type: "ORGANIZATION" }]);
      const opYard1 = await usuario(A, "op-yard1", ["operator"]);
      await definirEscopo(opYard1, [{ type: "YARD", id: EA.patio1 }]);
      const opBranch1 = await usuario(A, "op-branch1", ["operator"]);
      await definirEscopo(opBranch1, [{ type: "BRANCH", id: EA.filial1 }]);

      await t.test("B-MAPA-OPERADOR-ALOCA db: OS de outra organização e id inexistente dão o mesmo 404 sem escrita", async () => {
        const osDeB = await novaOs(B, { unidade: EB.unidade1, equipe: EB.equipe1 });
        const antesB = await contagem(B);
        const inexistente = await despachar(opOrg, randomUUID());
        assert.deepEqual(forma(inexistente), NAO_ENCONTRADO, inexistente.text);
        for (const status of ["assigned", "draft"] as const) {
          await esperar404SemEscrita(`OS de B (${status})`, () => despachar(opOrg, osDeB, status));
        }
        assert.deepEqual(await contagem(B), antesB, "o banco de B mudou");
        assert.equal(await responsavel(osDeB), null);
        // Controle do portão do módulo: organização sem `field_operations`, ator com a chave → 403 module_not_enabled.
        const opSemModulo = await usuario(C, "op-sem-modulo", ["operator"]);
        await definirEscopo(opSemModulo, [{ type: "ORGANIZATION" }]);
        const osDeC = await novaOs(C);
        const semModulo = await http("POST", "/operations/dispatches", opSemModulo, { workOrderId: osDeC, operatorUserId: tecnicoA });
        assert.equal(semModulo.s, 403, semModulo.text);
        assert.equal(semModulo.j?.error?.reason, "module_not_enabled", semModulo.text);
        void tecnicoB;
      });

      await t.test("filtro explícito do resolvedor barra OS de outra organização com RLS ausente", async () => {
        const [conexao] = await admin.$queryRawUnsafe<Array<{ su: boolean; by: boolean }>>(
          "SELECT rolsuper AS su, rolbypassrls AS by FROM pg_roles WHERE rolname = current_user",
        );
        assert.ok(conexao.su || conexao.by, "a conexão administrativa tem de contornar o RLS (só o filtro do resolvedor isola)");
        const { buildPrismaFieldDispatchWorkOrderScopeResolver } = await import("../src/modules/field-dispatch/field-dispatch-allocation-scope.js");
        const resolver = buildPrismaFieldDispatchWorkOrderScopeResolver(admin);
        const osDeB = await novaOs(B, { unidade: EB.unidade1, equipe: EB.equipe1 });
        // Controle: a própria organização B enxerga as três dimensões da OS.
        assert.deepEqual(await resolver(B, osDeB), { yardId: EB.patio1, branchId: EB.filial1, teamId: EB.equipe1 });
        // A organização A, com o id real de B, não recebe nada.
        assert.deepEqual(await resolver(A, osDeB), { yardId: null, branchId: null, teamId: null }, "VAZAMENTO: o resolvedor devolveu dimensão da OS de B para A");
      });

      await t.test("B-MAPA-OPERADOR-ALOCA db: ORGANIZATION/BRANCH/YARD/TEAM permitem o próprio recorte e outro recorte dá 404", async () => {
        // assigned
        await esperarCriado("ORGANIZATION, OS do pátio 2", async () => despachar(opOrg, await novaOs(A, { unidade: EA.unidade2 })));
        const osPatio1 = await novaOs(A, { unidade: EA.unidade1 });
        await esperarCriado("YARD próprio", () => despachar(opYard1, osPatio1));
        assert.equal(await responsavel(osPatio1), tecnicoA);
        await esperarCriado("BRANCH da filial (pátio 1)", async () => despachar(opBranch1, await novaOs(A, { unidade: EA.unidade1 })));
        const osPatio2 = await novaOs(A, { unidade: EA.unidade2 });
        await esperar404SemEscrita("YARD alheio (assigned)", () => despachar(opYard1, osPatio2));
        await esperar404SemEscrita("BRANCH de outra filial (assigned)", () => despachar(opBranch1, osPatio2));
        assert.equal(await responsavel(osPatio2), null);
        // draft
        await esperarCriado("YARD próprio (draft)", async () => despachar(opYard1, await novaOs(A, { unidade: EA.unidade1 }), "draft"));
        await esperar404SemEscrita("YARD alheio (draft)", () => despachar(opYard1, osPatio2, "draft"));
        await esperar404SemEscrita("BRANCH de outra filial (draft)", () => despachar(opBranch1, osPatio2, "draft"));
        // ativação: rascunho próprio ativado pelo Operador do pátio (200); rascunho de outro pátio, criado pelo gestor, 404.
        const osRascunho1 = await novaOs(A, { unidade: EA.unidade1 });
        const rascunho1 = await esperarCriado("rascunho no pátio 1", () => despachar(opYard1, osRascunho1, "draft"));
        const ativado = await ativar(opYard1, rascunho1);
        assert.equal(ativado.s, 200, ativado.text);
        assert.equal(await responsavel(osRascunho1), tecnicoA);
        const osRascunho2 = await novaOs(A, { unidade: EA.unidade2 });
        const rascunho2 = await esperarCriado("rascunho no pátio 2 (gestor)", () => despachar(gestorA, osRascunho2, "draft"));
        await esperar404SemEscrita("YARD alheio (ativação)", () => ativar(opYard1, rascunho2), DESPACHO_NAO_ENCONTRADO);
        assert.deepEqual(forma(await ativar(opYard1, randomUUID())), DESPACHO_NAO_ENCONTRADO);
        await esperar404SemEscrita("BRANCH de outra filial (ativação)", () => ativar(opBranch1, rascunho2), DESPACHO_NAO_ENCONTRADO);
        assert.equal(await statusDoDespacho(rascunho2), "draft");
        assert.equal(await responsavel(osRascunho2), null);
      });

      await t.test("B-MAPA-OPERADOR-ALOCA db: operator só TEAM ou só AUTHORITY não aloca OS de pátio fora do acesso (404 sem escrita)", async () => {
        // Sem pátio em comum, escolher a si mesmo mantém o alvo alcançável sem ampliar o escopo da OS.
        const opTeam = await usuario(A, "op-team", ["operator", "field_technician"]);
        await definirEscopo(opTeam, [{ type: "TEAM", id: EA.equipe1 }]);
        const opAuthority = await usuario(A, "op-authority", ["operator", "field_technician"]);
        await definirEscopo(opAuthority, [{ type: "AUTHORITY", id: EA.perfil }]);
        // A OS é da equipe do ator, mas o pátio dela não está no acesso dele.
        const osDaEquipe = await novaOs(A, { unidade: EA.unidade2, equipe: EA.equipe1 });
        for (const status of ["assigned", "draft"] as const) {
          await esperar404SemEscrita(`só TEAM (${status})`, () => despachar(opTeam, osDaEquipe, status, { operatorUserId: opTeam }));
          await esperar404SemEscrita(`só AUTHORITY (${status})`, () => despachar(opAuthority, osDaEquipe, status, { operatorUserId: opAuthority }));
        }
        assert.equal(await responsavel(osDaEquipe), null);
        // BRANCH alcança os pátios da filial: a filial 2 abre a OS do pátio 2 (controle positivo da derivação).
        const opBranch2 = await usuario(A, "op-branch2", ["operator"]);
        await definirEscopo(opBranch2, [{ type: "BRANCH", id: EA.filial2 }]);
        await esperarCriado("BRANCH da filial 2", () => despachar(opBranch2, osDaEquipe));
      });

      await t.test("B-MAPA-OPERADOR-ALOCA db: papel misto aloca só nos pátios da pessoa (B-SEG-OS-PATIO, F3); operator com papel sem a chave segue restrito", async () => {
        for (const outro of ["manager", "field_dispatcher", "tenant_admin"] as const) {
          const ator = await usuario(A, `misto-${outro}`, ["operator", outro]);
          await definirEscopo(ator, [{ type: "YARD", id: EA.patio1 }]);
          const alheia = await novaOs(A, { unidade: EA.unidade2 });
          await esperar404SemEscrita(`[operator, ${outro}] em pátio alheio`, () => despachar(ator, alheia));
          await definirEscopo(ator, [{ type: "ORGANIZATION" }]);
          const antes = await contagem();
          await esperarCriado(`[operator, ${outro}] com a empresa inteira`, () => despachar(ator, alheia));
          const depois = await contagem();
          assert.equal(depois.despachos, antes.despachos + 1, `[operator, ${outro}]: um despacho`);
        }
        const auditorOp = await usuario(A, "misto-auditor", ["operator", "auditor"]);
        await definirEscopo(auditorOp, [{ type: "YARD", id: EA.patio1 }]);
        const osPatio2 = await novaOs(A, { unidade: EA.unidade2 });
        await esperar404SemEscrita("[operator, auditor] em pátio alheio", () => despachar(auditorOp, osPatio2));
        assert.equal(await responsavel(osPatio2), null);
      });

      await t.test("B-MAPA-OPERADOR-ALOCA db: operator fora do recorte ATIVA draft e recebe 404 com despacho, OS, atribuição, eventos e auditoria intactos", async () => {
        const ator = await usuario(A, "op-ativa", ["operator"]);
        await definirEscopo(ator, [{ type: "YARD", id: EA.patio1 }]);
        const os = await novaOs(A, { unidade: EA.unidade1 });
        const rascunho = await esperarCriado("rascunho legítimo no pátio 1", () => despachar(ator, os, "draft"));
        // O acesso encolhe: o pátio 1 sai, o pátio 2 entra.
        await definirEscopo(ator, [{ type: "YARD", id: EA.patio2 }]);
        await esperar404SemEscrita("ativação fora do recorte", () => ativar(ator, rascunho), DESPACHO_NAO_ENCONTRADO);
        assert.equal(await statusDoDespacho(rascunho), "draft", "o rascunho saiu de draft");
        assert.equal(await responsavel(os), null, "a OS foi atribuída");
      });

      await t.test("B-MAPA-OPERADOR-ALOCA db: repetição do pedido já criado é 200 sem escrita depois de o acesso encolher; pedido novo é 404", async () => {
        const ator = await usuario(A, "op-replay", ["operator"]);
        await definirEscopo(ator, [{ type: "YARD", id: EA.patio1 }]);
        const os = await novaOs(A, { unidade: EA.unidade1 });
        const idempotencyKey = `opaloca-db-${randomUUID()}`;
        const primeiro = await esperarCriado("pedido em recorte", () => despachar(ator, os, "assigned", { idempotencyKey }));
        await definirEscopo(ator, [{ type: "YARD", id: EA.patio2 }]);
        const antes = await contagem();
        const repeticao = await despachar(ator, os, "assigned", { idempotencyKey });
        assert.equal(repeticao.s, 200, repeticao.text);
        assert.equal(repeticao.j.data.id, primeiro, "a repetição devolveu outro despacho");
        assert.deepEqual(await contagem(), antes, "a repetição escreveu");
        const outraOs = await novaOs(A, { unidade: EA.unidade1 });
        await esperar404SemEscrita("pedido novo, outra chave, fora do recorte", () =>
          despachar(ator, outraOs, "assigned", { idempotencyKey: `opaloca-db-${randomUUID()}` }),
        );
      });

      await t.test("B-MAPA-OPERADOR-ALOCA db: OS sem unidade ou com unidade sem pátio é 404 para operator restrito e 201 para ORGANIZATION", async () => {
        const osSemUnidade = await novaOs(A, { unidade: null });
        const osUnidadeSemPatio = await novaOs(A, { unidade: EA.unidadeSemPatio });
        for (const [rotulo, os] of [["sem unidade", osSemUnidade], ["unidade sem pátio", osUnidadeSemPatio]] as const) {
          await esperar404SemEscrita(`YARD, OS ${rotulo}`, () => despachar(opYard1, os));
          await esperar404SemEscrita(`BRANCH, OS ${rotulo}`, () => despachar(opBranch1, os));
          await esperarCriado(`ORGANIZATION, OS ${rotulo}`, () => despachar(opOrg, os));
        }
      });
    } finally {
      if (server) await new Promise<void>((r) => server!.close(() => r()));
      await efemera.drop();
      await admin.$disconnect();
    }
  });
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// PR #982 (B-LEG-M08-05, emenda de 19/12, "Pátio e organização") — T-1912-PATIO-DB: recorte de PÁTIO nas rotas de
// envio de notificação, no PostgreSQL REAL, com o app inteiro (`createApp`, JWT, RBAC persistente) sob o papel
// efêmero NOSUPERUSER NOBYPASSRLS do arnês (postura ASSERIDA).
//
// Na MESMA organização, um ator com escopo só no pátio Y1, sobre o processo do pátio Y2: listar envios, criar envio
// (todos os canais, inclusive PHONE_MESSAGE), registrar retorno, anular, gerar a carta e emitir respondem 404 com a
// mesma forma de um ID inexistente, e nada é gravado (foto SQL do processo de Y2 antes e depois). Controles: o mesmo
// ator no próprio pátio (200/201) e um ator com escopo de ORGANIZAÇÃO no pátio Y2 (200/201).
//
// Achado G1 da verificação iso982-claude-0710: antes do conserto, o ator de Y1 recebia 404 no dossiê de Y2 mas
// listava (200) e criava envio (201) nele. Os papéis de RBAC nascem DA ORGANIZAÇÃO, nunca globais.

const connectionString = process.env.DATABASE_URL;

type Resp = { s: number; j: any; text: string };

if (!connectionString) {
  test("T-1912-PATIO-DB: recorte de pátio dos envios de notificação exige DATABASE_URL", {
    skip: "Defina DATABASE_URL (banco migrado) para executar o T-1912-PATIO-DB.",
  });
} else {
  test("T-1912-PATIO-DB — envios de notificação: ator do pátio Y1 não lê nem escreve no processo do pátio Y2 (papel NOSUPERUSER NOBYPASSRLS)", { timeout: 300_000 }, async (t) => {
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
      const PAPEL = "manager";
      const PERMS = ["impound:read", "impound:notify", "parties:read", "parties:read_personal"] as const;
      for (const p of PERMS) {
        assert.ok((ROLE_PERMISSIONS as Record<string, readonly string[]>)[PAPEL].includes(p), `o papel ${PAPEL} do catálogo tem ${p}`);
      }

      const [{ id: T }] = await sql<{ id: string }>(
        "INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']::text[]) RETURNING id::text",
        `iso982-patio-${sufixo}`,
      );
      const [{ id: roleId }] = await sql<{ id: string }>(
        "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, 'Gestor (sonda iso982 pátio)', 'tenant') RETURNING id::text",
        T,
        PAPEL,
      );
      for (const permissao of PERMS) {
        await sql("INSERT INTO permissions (key, description) VALUES ($1, $1) ON CONFLICT (key) DO NOTHING", permissao);
        await sql(
          "INSERT INTO role_permissions (role_id, permission_id) SELECT $1::uuid, id FROM permissions WHERE key = $2 ON CONFLICT (role_id, permission_id) DO NOTHING",
          roleId,
          permissao,
        );
      }
      const [{ id: profile }] = await sql<{ id: string }>(
        "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text",
        T,
      );
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, T);
      const novoPatio = async (nome: string) =>
        (await sql<{ id: string }>("INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $3::uuid, $2, 'Endereço Sintético') RETURNING id::text", T, nome, branchId))[0].id;
      const Y1 = await novoPatio("Pátio Y1");
      const Y2 = await novoPatio("Pátio Y2");

      const novoUsuario = async (tag: string, escopo: { tipo: "YARD"; patio: string } | { tipo: "ORGANIZATION" }) => {
        const email = `iso982-patio-${tag}-${sufixo}@example.com`;
        const [{ id }] = await sql<{ id: string }>("INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id::text", T, `Usuário ${tag}`, email);
        await sql("INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)", T, id, roleId);
        await sql(
          "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)",
          T,
          id,
          escopo.tipo,
          escopo.tipo === "YARD" ? escopo.patio : null,
        );
        return { id, email };
      };
      const uY1 = await novoUsuario("y1", { tipo: "YARD", patio: Y1 });
      const uOrg = await novoUsuario("org", { tipo: "ORGANIZATION" });

      const novoProcesso = async (yard: string, placa: string) => {
        const [{ id: process }] = await sql<{ id: string }>(
          `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now() - interval '30 days', 1, $5) RETURNING id::text`,
          T,
          profile,
          yard,
          placa,
          "e".repeat(64),
        );
        const [{ id: party }] = await sql<{ id: string }>(
          "INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence) VALUES ($1::uuid, 'PERSON', 'Pessoa Sintetica', 'NONE', 'PROVISIONAL') RETURNING id::text",
          T,
        );
        const [{ id: contact }] = await sql<{ id: string }>(
          "INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, city, state, is_current) VALUES ($1::uuid, $2::uuid, 'ADDRESS', 'test', 'Rua Sintetica', 'Cidade X', 'SP', true) RETURNING id::text",
          T,
          party,
        );
        const [{ id: role }] = await sql<{ id: string }>(
          "INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source) VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', $4::jsonb, 'test') RETURNING id::text",
          T,
          process,
          party,
          JSON.stringify({ displayName: "x" }),
        );
        const [{ id: issued }] = await sql<{ id: string }>(
          `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
           VALUES ($1::uuid, $2::uuid, 'OWNER_INITIAL', 'ISSUED', now() - interval '20 days', now() - interval '10 days', 'POSTAL') RETURNING id::text`,
          T,
          process,
        );
        const [{ id: due }] = await sql<{ id: string }>(
          `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at)
           VALUES ($1::uuid, $2::uuid, 'COMPLEMENTARY_EDICT', 'DUE', now() - interval '1 day') RETURNING id::text`,
          T,
          process,
        );
        const [{ id: dispatch }] = await sql<{ id: string }>(
          `INSERT INTO process_notification_dispatches
             (tenant_id, process_id, notification_id, sequence, channel, recipient_party_id, recipient_role, recipient_contact_id, ar_number, sent_at, created_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 'POSTAL', $4::uuid, 'OWNER', $5::uuid, 'AR0001', now() - interval '9 days', $6::uuid)
           RETURNING id::text`,
          T,
          process,
          issued,
          party,
          contact,
          uOrg.id,
        );
        return { process, issued, due, dispatch, role, contact };
      };
      const P1 = await novoProcesso(Y1, "PAT1Y11");
      const P2 = await novoProcesso(Y2, "PAT2Y22");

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
      const tokY1 = await signAccessToken({ user_id: uY1.id, tenant_id: T, email: uY1.email, roles: [PAPEL] as never });
      const tokOrg = await signAccessToken({ user_id: uOrg.id, tenant_id: T, email: uOrg.email, roles: [PAPEL] as never });
      const forma = (r: Resp) => ({ s: r.s, code: r.j?.error?.code ?? r.j?.code, reason: r.j?.error?.reason ?? r.j?.reason });
      const agora = () => new Date(Date.now() - 60_000).toISOString();

      const fotoY2 = async () =>
        (
          await sql<{ foto: string }>(
            `SELECT json_build_object(
               'dispatches', (SELECT json_agg(row_to_json(d) ORDER BY d.id) FROM process_notification_dispatches d WHERE d.process_id = $1::uuid),
               'notifications', (SELECT json_agg(row_to_json(n) ORDER BY n.id) FROM process_notifications n WHERE n.process_id = $1::uuid),
               'process', (SELECT json_build_object('head', p.custody_seq_head, 'hash', p.custody_hash_head) FROM impound_processes p WHERE p.id = $1::uuid),
               'events', (SELECT count(*) FROM custody_events e WHERE e.process_id = $1::uuid),
               'outbox', (SELECT count(*) FROM impound_outbox_events o WHERE o.process_id = $1::uuid)
             )::text AS foto`,
            P2.process,
          )
        )[0].foto;

      await t.test("o dossiê já recorta: ator de Y1 recebe 404 no processo de Y2 e 200 no de Y1", async () => {
        assert.equal((await http("GET", `/impound-processes/${P2.process}`, tokY1)).s, 404);
        assert.equal((await http("GET", `/impound-processes/${P1.process}`, tokY1)).s, 200);
      });

      await t.test("ator de Y1 sobre o processo de Y2: toda rota de envio → 404 igual ao inexistente, nada gravado", async () => {
        const antes = await fotoY2();
        const X = { process: randomUUID(), notification: randomUUID(), dispatch: randomUUID() };
        const em = (p: { process: string; issued: string }) => `/impound-processes/${p.process}/notifications/${p.issued}`;
        const listar = await http("GET", `${em(P2)}/dispatches`, tokY1);
        const listarX = await http("GET", `${em({ process: X.process, issued: X.notification })}/dispatches`, tokY1);
        assert.equal(listar.s, 404, `listar envios de Y2: ${listar.text}`);
        assert.deepEqual(forma(listar), forma(listarX), "listar: Y2 × inexistente");
        assert.ok(!listar.text.includes(P2.dispatch), "nenhum id de envio de Y2 na resposta");

        const canais: Array<[string, Record<string, unknown>]> = [
          ["POSTAL", { channel: "POSTAL", recipientRoleId: P2.role, recipientContactId: P2.contact, arNumber: "AR9001" }],
          ["SNE", { channel: "SNE", recipientRoleId: P2.role, arNumber: "SNE9001" }],
          ["EDICT", { channel: "EDICT", recipientLabel: "Edital" }],
          ["IN_PERSON", { channel: "IN_PERSON", recipientLabel: "Pessoalmente" }],
          ["PHONE_MESSAGE", { channel: "PHONE_MESSAGE", sentAt: agora(), recipientLabel: "Contato telefônico" }],
        ];
        for (const [canal, corpo] of canais) {
          const r = await http("POST", `${em(P2)}/dispatches`, tokY1, corpo);
          const rX = await http("POST", `${em({ process: X.process, issued: X.notification })}/dispatches`, tokY1, corpo);
          assert.equal(r.s, 404, `criar ${canal} em Y2: ${r.text}`);
          assert.deepEqual(forma(r), forma(rX), `criar ${canal}: Y2 × inexistente`);
        }
        const casos: Array<[string, string, string, unknown]> = [
          ["retorno", `${em(P2)}/dispatches/${P2.dispatch}/return`, `${em({ process: X.process, issued: X.notification })}/dispatches/${X.dispatch}/return`, { returnedAt: agora(), result: "DELIVERED" }],
          ["anulação", `${em(P2)}/dispatches/${P2.dispatch}/void`, `${em({ process: X.process, issued: X.notification })}/dispatches/${X.dispatch}/void`, { reason: "sonda de pátio" }],
          ["carta", `${em(P2)}/letter`, `${em({ process: X.process, issued: X.notification })}/letter`, { dispatchId: P2.dispatch }],
          ["emissão", `/impound-processes/${P2.process}/notifications/${P2.due}/issue`, `/impound-processes/${X.process}/notifications/${X.notification}/issue`, { channel: "PHONE_MESSAGE" }],
        ];
        for (const [nome, rota, rotaX, corpo] of casos) {
          const r = await http("POST", rota, tokY1, corpo);
          const rX = await http("POST", rotaX, tokY1, corpo);
          assert.equal(r.s, 404, `${nome} em Y2: ${r.text}`);
          assert.deepEqual(forma(r), forma(rX), `${nome}: Y2 × inexistente`);
        }
        assert.equal(await fotoY2(), antes, "o processo de Y2 (envios, notificações, cabeça, eventos, fila) fica intocado");
      });

      await t.test("controles: ator de Y1 no próprio pátio e ator de ORGANIZAÇÃO em Y2 → 200/201", async () => {
        const proprio = await http("GET", `/impound-processes/${P1.process}/notifications/${P1.issued}/dispatches`, tokY1);
        assert.equal(proprio.s, 200, proprio.text);
        assert.ok(proprio.text.includes(P1.dispatch), "Y1 vê o envio do próprio pátio");
        const criadoY1 = await http("POST", `/impound-processes/${P1.process}/notifications/${P1.issued}/dispatches`, tokY1, {
          channel: "PHONE_MESSAGE",
          sentAt: agora(),
          recipientLabel: "Contato telefônico",
        });
        assert.equal(criadoY1.s, 201, criadoY1.text);
        const org = await http("GET", `/impound-processes/${P2.process}/notifications/${P2.issued}/dispatches`, tokOrg);
        assert.equal(org.s, 200, org.text);
        assert.ok(org.text.includes(P2.dispatch), "o ator de organização vê o envio de Y2");
        const criadoOrg = await http("POST", `/impound-processes/${P2.process}/notifications/${P2.issued}/dispatches`, tokOrg, {
          channel: "PHONE_MESSAGE",
          sentAt: agora(),
          recipientLabel: "Contato telefônico",
        });
        assert.equal(criadoOrg.s, 201, criadoOrg.text);
        const [{ n }] = await sql<{ n: number }>("SELECT count(*)::int AS n FROM process_notification_dispatches WHERE process_id = $1::uuid AND channel = 'PHONE_MESSAGE'", P2.process);
        assert.equal(n, 1, "em Y2 só o ator de organização gravou o contato telefônico");
      });
    } finally {
      if (server) await new Promise<void>((r) => server!.close(() => r()));
      await efemera.drop();
      await admin.$disconnect();
    }
  });
}

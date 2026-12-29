import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// PR #982 (B-LEG-M08-05, decisões de 19/12) — T-1912-ISO-DB: isolamento entre organizações no PostgreSQL REAL,
// nas rotas que o PR toca (envios de notificação, retorno, anulação, carta, emissão, trilha, filas e o gate do leilão).
//
// CAMADA 1 (a forma de produção): o app inteiro (`createApp`, JWT, `CORE_SAAS_PERSISTENCE=prisma`, RBAC persistente)
// fala como o papel efêmero do arnês (`createEphemeralRole`: NOSUPERUSER NOBYPASSRLS, só DML), com a postura ASSERIDA.
// A organização A, com `impound:notify`/`impound:transition`/`auction:manage`, usa os IDs da organização B: toda leitura
// e escrita responde igual a um ID que não existe (sem vazar existência), e o banco de B fica intocado (foto por SQL
// pela conexão administrativa, antes e depois). Também prova que a data jurídica do AR (`deliveryOrAttemptAt`, P5 de
// 19/12) não cruza organização: o resumo de A nunca traz a data de B.
//
// CAMADA 2 (o filtro `tenant_id` do repositório, sozinho): `PrismaNotificationDispatchRepository` direto sobre a conexão
// administrativa, que CONTORNA o RLS (postura asserida). Sob o papel sem bypass, o RLS FORCE de
// `process_notification_dispatches` isola mesmo sem o filtro; sem esta camada, retirar o `tenant_id` do `where` não
// deixaria teste nenhum vermelho.
//
// Os papéis de RBAC nascem DA ORGANIZAÇÃO (tenant_id = org), nunca globais. Sem DATABASE_URL, o arquivo declara o pulo.

const connectionString = process.env.DATABASE_URL;

type Resp = { s: number; j: any; text: string };

if (!connectionString) {
  test("T-1912-ISO-DB: isolamento das notificações entre organizações exige DATABASE_URL", {
    skip: "Defina DATABASE_URL (banco migrado) para executar o T-1912-ISO-DB.",
  });
} else {
  test("T-1912-ISO-DB — notificações/envios/gate: A não lê, não escreve e não herda a data do AR de B (papel NOSUPERUSER NOBYPASSRLS)", { timeout: 300_000 }, async (t) => {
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
      const [force] = await admin.$queryRawUnsafe<Array<{ r: boolean; f: boolean }>>(
        "SELECT relrowsecurity AS r, relforcerowsecurity AS f FROM pg_class WHERE relname = 'process_notification_dispatches'",
      );
      assert.deepEqual(force, { r: true, f: true }, "a tabela dos envios tem RLS ENABLE + FORCE");

      const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
      const sql = <T = Record<string, unknown>>(texto: string, ...p: unknown[]) => admin.$queryRawUnsafe<T[]>(texto, ...p);
      const sufixo = randomUUID().slice(0, 8);
      const PAPEL = "manager";
      const PERMS = ["impound:read", "impound:notify", "impound:transition", "auction:manage", "parties:read", "parties:read_personal"] as const;
      for (const p of PERMS) {
        assert.ok((ROLE_PERMISSIONS as Record<string, readonly string[]>)[PAPEL].includes(p), `o papel ${PAPEL} do catálogo tem ${p}`);
      }

      type Org = {
        tenant: string;
        process: string;
        notification: string;
        dispatch: string;
        role: string;
        contact: string;
        user: string;
        email: string;
        returnedAt: Date;
      };
      const novaOrg = async (tag: string, returnedDaysAgo: number): Promise<Org> => {
        const [{ id: tenant }] = await sql<{ id: string }>(
          "INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']::text[]) RETURNING id::text",
          `iso982-db-${tag}-${sufixo}`,
        );
        const [{ id: roleId }] = await sql<{ id: string }>(
          "INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $3, 'tenant') RETURNING id::text",
          tenant,
          PAPEL,
          "Gestor (sonda iso982)",
        );
        for (const permissao of PERMS) {
          await sql("INSERT INTO permissions (key, description) VALUES ($1, $1) ON CONFLICT (key) DO NOTHING", permissao);
          await sql(
            "INSERT INTO role_permissions (role_id, permission_id) SELECT $1::uuid, id FROM permissions WHERE key = $2 ON CONFLICT (role_id, permission_id) DO NOTHING",
            roleId,
            permissao,
          );
        }
        const email = `iso982-db-${tag}-${sufixo}@example.com`;
        const [{ id: user }] = await sql<{ id: string }>(
          "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id::text",
          tenant,
          `Usuário ${tag}`,
          email,
        );
        await sql("INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)", tenant, user, roleId);
        await sql("INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)", tenant, user);
        const [{ id: profile }] = await sql<{ id: string }>(
          "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text",
          tenant,
        );
        const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant);
        const [{ id: yard }] = await sql<{ id: string }>(
          "INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio Sintético', 'Endereço Sintético') RETURNING id::text",
          tenant, branchId,
        );
        const [{ id: process }] = await sql<{ id: string }>(
          `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'ISO9A82', 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now() - interval '120 days', 1, $4) RETURNING id::text`,
          tenant,
          profile,
          yard,
          "c".repeat(64),
        );
        const [{ id: party }] = await sql<{ id: string }>(
          "INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence) VALUES ($1::uuid, 'PERSON', $2, 'NONE', 'PROVISIONAL') RETURNING id::text",
          tenant,
          `Pessoa Sintetica ${tag} ${sufixo}`,
        );
        const [{ id: contact }] = await sql<{ id: string }>(
          "INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, city, state, is_current) VALUES ($1::uuid, $2::uuid, 'ADDRESS', 'test', $3, 'Cidade X', 'SP', true) RETURNING id::text",
          tenant,
          party,
          `Rua Sintetica ${tag} ${sufixo}`,
        );
        const [{ id: role }] = await sql<{ id: string }>(
          "INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source) VALUES ($1::uuid, $2::uuid, $3::uuid, 'OWNER', $4::jsonb, 'test') RETURNING id::text",
          tenant,
          process,
          party,
          JSON.stringify({ displayName: "x" }),
        );
        const [{ id: notification }] = await sql<{ id: string }>(
          `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
           VALUES ($1::uuid, $2::uuid, 'OWNER_INITIAL', 'ISSUED', now() - interval '110 days', now() - interval '100 days', 'POSTAL') RETURNING id::text`,
          tenant,
          process,
        );
        const returnedAt = new Date(Date.now() - returnedDaysAgo * 86_400_000);
        const [{ id: dispatch }] = await sql<{ id: string }>(
          `INSERT INTO process_notification_dispatches
             (tenant_id, process_id, notification_id, sequence, channel, recipient_party_id, recipient_role, recipient_contact_id, ar_number,
              sent_at, returned_at, result, returned_by, created_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 'POSTAL', $4::uuid, 'OWNER', $5::uuid, $6, now() - interval '100 days', $7::timestamptz, 'DELIVERED', $8::uuid, $8::uuid)
           RETURNING id::text`,
          tenant,
          process,
          notification,
          party,
          contact,
          `AR${tag.toUpperCase()}${sufixo}`,
          returnedAt,
          user,
        );
        return { tenant, process, notification, dispatch, role, contact, user, email, returnedAt };
      };
      const A = await novaOrg("a", 10);
      const B = await novaOrg("b", 70);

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
      const http = async (method: string, rota: string, token: string, body?: unknown, extra: Record<string, string> = {}): Promise<Resp> => {
        const res = await fetch(`${base}${rota}`, {
          method,
          headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...extra },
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
      const tokA = await signAccessToken({ user_id: A.user, tenant_id: A.tenant, email: A.email, roles: [PAPEL] as never });
      const tokB = await signAccessToken({ user_id: B.user, tenant_id: B.tenant, email: B.email, roles: [PAPEL] as never });

      // Forma da resposta sem campos voláteis (id de requisição, carimbo de hora).
      const forma = (r: Resp) => ({ s: r.s, code: r.j?.error?.code ?? r.j?.code, reason: r.j?.error?.reason ?? r.j?.reason });
      const segredosDeB = [B.tenant, B.process, B.notification, B.dispatch, B.role, B.contact, B.user, `ARB${sufixo}`, `Pessoa Sintetica b ${sufixo}`, `Rua Sintetica b ${sufixo}`];
      const semRastroDeB = (r: Resp, onde: string) => {
        for (const s of segredosDeB) assert.ok(!r.text.includes(s), `${onde}: a resposta a A não pode conter ${s}`);
      };

      const fotoB = async () =>
        sql<{ foto: string }>(
          `SELECT json_build_object(
             'dispatches', (SELECT json_agg(row_to_json(d) ORDER BY d.id) FROM process_notification_dispatches d WHERE d.tenant_id = $1::uuid),
             'notifications', (SELECT json_agg(row_to_json(n) ORDER BY n.id) FROM process_notifications n WHERE n.tenant_id = $1::uuid),
             'process', (SELECT json_agg(json_build_object('status', p.status, 'head', p.custody_seq_head, 'hash', p.custody_hash_head)) FROM impound_processes p WHERE p.tenant_id = $1::uuid),
             'events', (SELECT count(*) FROM custody_events e WHERE e.tenant_id = $1::uuid),
             'outbox', (SELECT count(*) FROM impound_outbox_events o WHERE o.tenant_id = $1::uuid)
           )::text AS foto`,
          B.tenant,
        );
      const [antes] = await fotoB();

      await t.test("controles positivos: B enxerga o próprio envio; A cria PHONE_MESSAGE na própria notificação (a rota funciona)", async () => {
        const propria = await http("GET", `/impound-processes/${B.process}/notifications/${B.notification}/dispatches`, tokB);
        assert.equal(propria.s, 200, `B lê os próprios envios: ${propria.text}`);
        assert.ok(propria.text.includes(B.dispatch), "B vê o próprio envio");
        const trilhaB = await http("GET", "/impound-notifications?limit=100", tokB);
        assert.equal(trilhaB.s, 200, trilhaB.text);
        assert.ok(trilhaB.text.includes(B.notification), "a trilha de B traz a própria notificação");
        const criado = await http("POST", `/impound-processes/${A.process}/notifications/${A.notification}/dispatches`, tokA, {
          channel: "PHONE_MESSAGE",
          sentAt: new Date(Date.now() - 3_600_000).toISOString(),
          recipientLabel: "Contato telefônico",
        });
        assert.equal(criado.s, 201, `A cria o contato telefônico no próprio processo: ${criado.text}`);
      });

      await t.test("leitura: A com IDs de B recebe o mesmo que com IDs inexistentes, sem nenhum dado de B", async () => {
        const X = { process: randomUUID(), notification: randomUUID(), dispatch: randomUUID() };
        const pares: Array<[string, string, string]> = [
          ["dispatches", `/impound-processes/${B.process}/notifications/${B.notification}/dispatches`, `/impound-processes/${X.process}/notifications/${X.notification}/dispatches`],
          ["trilha do processo", `/impound-processes/${B.process}/notifications`, `/impound-processes/${X.process}/notifications`],
        ];
        for (const [nome, deB, inexistente] of pares) {
          const rB = await http("GET", deB, tokA);
          const rX = await http("GET", inexistente, tokA);
          assert.deepEqual(forma(rB), forma(rX), `${nome}: IDs de B × inexistentes (${rB.text} × ${rX.text})`);
          assert.ok(rB.s === 404 || (rB.s === 200 && JSON.stringify(rB.j?.data ?? []) === "[]"), `${nome}: 404 ou lista vazia, nunca dado (${rB.text})`);
          semRastroDeB(rB, nome);
        }
        const despachosB = await http("GET", `/impound-processes/${B.process}/notifications/${B.notification}/dispatches`, tokA);
        assert.equal(despachosB.s, 404, "os envios de B dão 404 para A");
        for (const rota of ["/impound-notifications?limit=100", "/impound-notifications/to-notify?limit=100"]) {
          const r = await http("GET", rota, tokA);
          assert.equal(r.s, 200, `${rota}: ${r.text}`);
          semRastroDeB(r, rota);
        }
        const trocaDeOrg = await http("GET", `/impound-processes/${B.process}/notifications/${B.notification}/dispatches`, tokA, undefined, { "x-tenant-id": B.tenant });
        assert.ok(trocaDeOrg.s >= 400, `X-Tenant-Id de B com o token de A não abre B: ${trocaDeOrg.text}`);
        semRastroDeB(trocaDeOrg, "X-Tenant-Id de B");
      });

      await t.test("escrita: A com IDs de B (criar PHONE_MESSAGE, retorno, anulação, carta, emissão, gate) → 404 igual ao inexistente", async (t) => {
        const { env } = await import("../src/config/env.js");
        const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
        t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
        env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
        const X = { process: randomUUID(), notification: randomUUID(), dispatch: randomUUID(), role: randomUUID() };
        const ret = { returnedAt: new Date().toISOString(), result: "DELIVERED" };
        const casos: Array<[string, string, string, unknown]> = [
          ["criar PHONE_MESSAGE", `/impound-processes/${B.process}/notifications/${B.notification}/dispatches`, `/impound-processes/${X.process}/notifications/${X.notification}/dispatches`, { channel: "PHONE_MESSAGE", sentAt: new Date().toISOString(), recipientLabel: "x" }],
          ["criar POSTAL", `/impound-processes/${B.process}/notifications/${B.notification}/dispatches`, `/impound-processes/${X.process}/notifications/${X.notification}/dispatches`, { channel: "POSTAL", recipientRoleId: B.role, arNumber: "AR1" }],
          ["retorno", `/impound-processes/${B.process}/notifications/${B.notification}/dispatches/${B.dispatch}/return`, `/impound-processes/${X.process}/notifications/${X.notification}/dispatches/${X.dispatch}/return`, ret],
          ["anulação", `/impound-processes/${B.process}/notifications/${B.notification}/dispatches/${B.dispatch}/void`, `/impound-processes/${X.process}/notifications/${X.notification}/dispatches/${X.dispatch}/void`, { reason: "sonda" }],
          ["carta", `/impound-processes/${B.process}/notifications/${B.notification}/letter`, `/impound-processes/${X.process}/notifications/${X.notification}/letter`, { dispatchId: B.dispatch }],
          ["emissão", `/impound-processes/${B.process}/notifications/${B.notification}/issue`, `/impound-processes/${X.process}/notifications/${X.notification}/issue`, { channel: "PHONE_MESSAGE" }],
          ["gate do leilão", `/impound-processes/${B.process}/auction/eligibility`, `/impound-processes/${X.process}/auction/eligibility`, {}],
          // A usa os próprios processo/notificação com os IDs filhos de B.
          ["retorno de envio de B sob processo de A", `/impound-processes/${A.process}/notifications/${A.notification}/dispatches/${B.dispatch}/return`, `/impound-processes/${A.process}/notifications/${A.notification}/dispatches/${X.dispatch}/return`, ret],
          ["anulação de envio de B sob processo de A", `/impound-processes/${A.process}/notifications/${A.notification}/dispatches/${B.dispatch}/void`, `/impound-processes/${A.process}/notifications/${A.notification}/dispatches/${X.dispatch}/void`, { reason: "sonda" }],
          ["destinatário (papel) de B no envio de A", `/impound-processes/${A.process}/notifications/${A.notification}/dispatches`, `/impound-processes/${A.process}/notifications/${A.notification}/dispatches`, { channel: "PHONE_MESSAGE", sentAt: new Date().toISOString(), recipientRoleId: B.role }],
        ];
        for (const [nome, deB, inexistente, body] of casos) {
          const rB = await http("POST", deB, tokA, body);
          const corpoX = nome.startsWith("destinatário") ? { ...(body as object), recipientRoleId: X.role } : body;
          const rX = await http("POST", inexistente, tokA, corpoX);
          assert.equal(rB.s, 404, `${nome}: 404 para A (${rB.text})`);
          assert.deepEqual(forma(rB), forma(rX), `${nome}: IDs de B × inexistentes (${rB.text} × ${rX.text})`);
          semRastroDeB(rB, nome);
        }
        const [depois] = await fotoB();
        assert.equal(depois.foto, antes.foto, "o banco de B (envios, notificações, processo, eventos, fila) fica intocado");
      });

      await t.test("valor (P5 de 19/12): a data jurídica do AR não cruza organização", async () => {
        const [{ NotificationDispatchService }, { RlsPrismaNotificationDispatchRepository }, { RlsPrismaNotificationRepository }] = await Promise.all([
          import("../src/modules/impound/impound.notification-dispatch.service.js"),
          import("../src/modules/impound/impound.notification-dispatch-prisma.repository.js"),
          import("../src/modules/impound/impound.notifications-prisma.repository.js"),
        ]);
        const resumo = new NotificationDispatchService(
          new RlsPrismaNotificationDispatchRepository(client),
          new RlsPrismaNotificationRepository(client),
          {} as never,
        );
        const deA = await resumo.getOwnerArSummary(A.tenant, A.process);
        assert.equal(deA.deliveryOrAttemptAt?.toISOString(), A.returnedAt.toISOString(), "A vê a data do próprio AR");
        const deB = await resumo.getOwnerArSummary(B.tenant, B.process);
        assert.equal(deB.deliveryOrAttemptAt?.toISOString(), B.returnedAt.toISOString(), "controle: B vê a data do próprio AR");
        // A sobre o processo de B: o mesmo desfecho de um processo que não existe (404), nunca a data de B.
        const desfecho = async (processId: string) =>
          resumo.getOwnerArSummary(A.tenant, processId).then(
            (r) => ({ ok: JSON.stringify(r) }),
            (e: any) => ({ status: e?.status ?? e?.httpStatus, reason: e?.reason, code: e?.code }),
          );
        const cruzado = await desfecho(B.process);
        assert.deepEqual(cruzado, await desfecho(randomUUID()), "A sobre o processo de B = A sobre processo inexistente");
        assert.ok(!JSON.stringify(cruzado).includes(B.returnedAt.toISOString()), "a data do AR de B não chega a A");
      });

      await t.test("camada 2 — filtro tenant_id do repositório sob conexão que contorna o RLS", async () => {
        const [bypass] = await admin.$queryRawUnsafe<Array<{ su: boolean; by: boolean }>>(
          "SELECT rolsuper AS su, rolbypassrls AS by FROM pg_roles WHERE rolname = current_user",
        );
        assert.ok(bypass.su || bypass.by, "a conexão administrativa contorna o RLS (só o filtro do repositório isola)");
        const { PrismaNotificationDispatchRepository } = await import("../src/modules/impound/impound.notification-dispatch-prisma.repository.js");
        const repo = new PrismaNotificationDispatchRepository(admin as never);
        assert.equal((await repo.list(B.tenant, B.process, B.notification)).length, 1, "controle: B lista o próprio envio");
        assert.equal((await repo.list(A.tenant, B.process, B.notification)).length, 0, "VAZAMENTO: list(A, processo de B) devolve envio de B");
        assert.equal((await repo.listByNotifications(A.tenant, [B.notification])).length, 0, "VAZAMENTO: listByNotifications(A, notificação de B)");
        assert.equal(await repo.find(A.tenant, B.process, B.notification, B.dispatch), undefined, "VAZAMENTO: find(A, envio de B) devolve o envio");
        await assert.rejects(
          repo.applyReturn(A.tenant, B.process, B.notification, B.dispatch, new Date(), "REFUSED", undefined, A.user),
          (e: any) => e?.status === 404 || e?.httpStatus === 404 || /not.?found/i.test(String(e?.reason ?? e?.message)),
          "applyReturn(A, envio de B) tem de falhar como inexistente",
        );
        const [depois] = await fotoB();
        assert.equal(depois.foto, antes.foto, "camada 2: o banco de B fica intocado");
      });
    } finally {
      if (server) await new Promise<void>((r) => server!.close(() => r()));
      await efemera.drop();
      await admin.$disconnect();
    }
  });
}

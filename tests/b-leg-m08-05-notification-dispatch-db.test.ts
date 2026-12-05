// B-LEG-M08-05 — conserto do PR #738 (estudo da falha §4.1, §4.2 e §4.3), no Postgres. Base própria
// (CREATE DATABASE + `prisma migrate deploy`, molde de `tests/impound-document-prisma-repository-db.test.ts`) e o
// código de produção rodando sob o papel efêmero NOSUPERUSER NOBYPASSRLS do arnês (`createEphemeralRole`), para o
// RLS valer de verdade. Casos (todos vermelhos sem o conserto):
//   T-D11 emissão e envio nº 1 na mesma transação: o banco recusa o envio e NADA da emissão fica;
//   T-D12 a emissão cria o envio nº 1 (sequência 1, sent_at = issued_at, mesmo canal, pessoa e contato);
//   T-D14 um envio em aberto por PESSOA, liberado depois do retorno (o índice do §3.1);
//   S3    o segundo envio em aberto com client_action_id novo é 409 dispatch_open (não 400);
//   T-R7  pela rota: emissão recusada → notificação DUE, cadeia, fila de interoperabilidade e envios intactos;
//   T-R8  a emissão de OWNER_INITIAL com o processo loteado não muda de regra (200 e 1 envio).
// Sem sleep, retry nem skip com banco presente. Todo dado pessoal é sintético.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaNotificationDispatchRepository } from "../src/modules/impound/impound.notification-dispatch-prisma.repository.js";
import { NotificationDispatchService } from "../src/modules/impound/impound.notification-dispatch.service.js";
import { RlsPrismaNotificationRepository } from "../src/modules/impound/impound.notifications-prisma.repository.js";
import { NotificationService } from "../src/modules/impound/impound.notifications.service.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { NotificationRecipientAdapter } from "../src/modules/parties/notification-recipient.adapter.js";
import { RlsPrismaPartyRepository } from "../src/modules/parties/party-prisma.repository.js";
import { RlsPrismaProcessPartyRoleRepository } from "../src/modules/parties/process-party-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (!connectionString) {
  test("B-LEG-M08-05 · envios de notificação no Postgres exigem DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar T-D11, T-D12, T-D14, S3, T-R7 e T-R8.",
  });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient>;
  let role: EphemeralRole | undefined;
  let databaseName: string | undefined;
  let base = "";
  let server: ReturnType<ReturnType<typeof express>["listen"]> | undefined;

  type Org = {
    tenant: string;
    process: string;
    party: string;
    party2: string;
    role: string;
    contact: string;
    user: string;
    headers: Record<string, string>;
  };

  const q = async <T = any>(sql: string, ...args: unknown[]) => (await db.$queryRawUnsafe(sql, ...args)) as T[];

  async function seed(tag: string): Promise<Org> {
    const slug = `m0805-${tag}-${randomUUID().slice(0, 8)}`;
    const [t] = await q(`INSERT INTO tenants (name, slug) VALUES ($1,$1) RETURNING id::text`, slug);
    const [pf] = await q(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid,'Perfil Sintético','PUBLIC_AGREEMENT') RETURNING id::text`,
      t.id,
    );
    const [y] = await q(
      `INSERT INTO yards (tenant_id, name, address) VALUES ($1::uuid,'Pátio Sintético','Endereço Sintético') RETURNING id::text`,
      t.id,
    );
    const [p] = await q(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'ABC1D23','Autoridade Sintética',true,'Placa legível','ACTIVE_CUSTODY',now(),1,$4) RETURNING id::text`,
      t.id,
      pf.id,
      y.id,
      "b".repeat(64),
    );
    const [pt] = await q(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence) VALUES ($1::uuid,'PERSON','Pessoa Sintetica Um','NONE','PROVISIONAL') RETURNING id::text`,
      t.id,
    );
    const [pt2] = await q(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence) VALUES ($1::uuid,'PERSON','Pessoa Sintetica Dois','NONE','PROVISIONAL') RETURNING id::text`,
      t.id,
    );
    const [c] = await q(
      `INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, city, state, is_current) VALUES ($1::uuid,$2::uuid,'ADDRESS','test','Rua Sintetica','Cidade X','SP',true) RETURNING id::text`,
      t.id,
      pt.id,
    );
    const [r] = await q(
      `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source) VALUES ($1::uuid,$2::uuid,$3::uuid,'OWNER',$4::jsonb,'test') RETURNING id::text`,
      t.id,
      p.id,
      pt.id,
      JSON.stringify({ displayName: "x" }),
    );
    const [u] = await q(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid,$2,$2,'ACTIVE') RETURNING id::text`,
      t.id,
      `u-${randomUUID().slice(0, 8)}@m0805.test`,
    );
    return {
      tenant: t.id,
      process: p.id,
      party: pt.id,
      party2: pt2.id,
      role: r.id,
      contact: c.id,
      user: u.id,
      headers: { "content-type": "application/json", "x-tenant-id": t.id, "x-user-id": u.id, "x-role": "tenant_admin" },
    };
  }

  async function notification(o: Org, status: "DUE" | "ISSUED"): Promise<string> {
    const [row] = await q(
      status === "DUE"
        ? `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at) VALUES ($1::uuid,$2::uuid,'OWNER_INITIAL','DUE',now()-interval '3 days') RETURNING id::text`
        : `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel) VALUES ($1::uuid,$2::uuid,'OWNER_INITIAL','ISSUED',now()-interval '3 days',now()-interval '2 days','POSTAL') RETURNING id::text`,
      o.tenant,
      o.process,
    );
    return row.id as string;
  }

  // Estado lido por SQL (superusuário, fora do RLS): a notificação, a cabeça da cadeia, os eventos NOTIFICATION,
  // a fila de interoperabilidade e os envios.
  async function state(o: Org, notificationId: string) {
    const [n] = await q(`SELECT status, issued_at IS NULL AS not_issued FROM process_notifications WHERE id=$1::uuid`, notificationId);
    const [p] = await q(`SELECT custody_seq_head::int AS head FROM impound_processes WHERE id=$1::uuid`, o.process);
    const [e] = await q(
      `SELECT count(*)::int AS n FROM custody_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND type='NOTIFICATION'`,
      o.tenant,
      o.process,
    );
    const [ob] = await q(`SELECT count(*)::int AS n FROM impound_outbox_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid`, o.tenant, o.process);
    const [d] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, notificationId);
    return { status: n.status, notIssued: n.not_issued, head: p.head, events: e.n, outbox: ob.n, dispatches: d.n };
  }

  function appRole(): EphemeralRole {
    if (!role) throw new Error("papel efêmero ausente: o setup não rodou");
    return role;
  }

  function prismaService(client: EphemeralRole["client"]): NotificationService {
    const notifications = new RlsPrismaNotificationRepository(client);
    return new NotificationService(
      notifications,
      new NotificationDispatchService(
        new RlsPrismaNotificationDispatchRepository(client),
        notifications,
        new NotificationRecipientAdapter(new RlsPrismaProcessPartyRoleRepository(client), new RlsPrismaPartyRepository(client)),
      ),
    );
  }

  async function call(method: string, urlPath: string, headers: Record<string, string>, body?: unknown) {
    const response = await fetch(`${base}${urlPath}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, json, reason: json?.error?.reason ?? json?.reason ?? "" };
  }

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("setup: base própria + migrate deploy + papel NOSUPERUSER NOBYPASSRLS + rota com o serviço Prisma", async () => {
    admin = createPrismaClient(connectionString);
    const source = decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${source}_m0805_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
    });
    db = createPrismaClient(target.toString());
    role = await createEphemeralRole(db, target.toString());
    const [who] = (await role.client.$queryRawUnsafe(
      `SELECT rolsuper AS su, rolbypassrls AS by FROM pg_roles WHERE rolname = current_user`,
    )) as Array<{ su: boolean; by: boolean }>;
    assert.deepEqual(who, { su: false, by: false }, "o código roda sob papel sem bypass de RLS");
    const app = express();
    app.use(express.json());
    const service = prismaService(role.client);
    app.use(
      "/api/v1",
      createImpoundRouter(
        async () => ({}) as any,
        async () => service,
      ),
    );
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server address unavailable");
    base = `http://127.0.0.1:${address.port}/api/v1`;
  });

  test("T-D11 emissão e envio nº 1 na mesma transação: o banco recusa o envio (FK de três colunas) e a emissão inteira cai", async () => {
    const o = await seed("td11");
    const n = await notification(o, "DUE");
    const before = await state(o, n);
    await assert.rejects(
      () =>
        new RlsPrismaNotificationRepository(appRole().client).issue({
          tenantId: o.tenant,
          processId: o.process,
          notificationId: n,
          channel: "POSTAL",
          issuedAt: new Date(),
          occurredAt: new Date(),
          actorId: o.user,
          // O contato C1 é da pessoa P1; apontado para a pessoa P2, a FK (tenant, pessoa, contato) recusa.
          firstDispatch: { recipientPartyId: o.party2, recipientRole: "OWNER", recipientContactId: o.contact, createdBy: o.user },
        }),
      (error: any) => /23503|foreign key|P2003/i.test(`${error?.code ?? ""} ${error?.message ?? ""}`),
    );
    const after = await state(o, n);
    assert.deepEqual(after, before, "notificação DUE, cabeça igual, 0 evento, 0 linha na fila, 0 envio");
    assert.equal(after.status, "DUE");
    assert.equal(after.notIssued, true);
    assert.equal(after.dispatches, 0);
  });

  test("T-D12 a emissão cria o envio nº 1 na mesma transação (sequência 1, sent_at = issued_at, canal, pessoa e contato)", async () => {
    const o = await seed("td12");
    const n = await notification(o, "DUE");
    const before = await state(o, n);
    const issuedAt = new Date(Date.now() - 60_000);
    await new RlsPrismaNotificationRepository(appRole().client).issue({
      tenantId: o.tenant,
      processId: o.process,
      notificationId: n,
      channel: "POSTAL",
      issuedAt,
      occurredAt: new Date(),
      actorId: o.user,
      firstDispatch: { recipientPartyId: o.party, recipientRole: "OWNER", recipientContactId: o.contact, arNumber: "AA111111111BR", createdBy: o.user },
    });
    const rows = await q(
      `SELECT d.sequence, d.channel, d.sent_at = n.issued_at AS same_instant, d.recipient_party_id::text AS party, d.recipient_contact_id::text AS contact, d.ar_number
         FROM process_notification_dispatches d JOIN process_notifications n ON n.id = d.notification_id
        WHERE d.notification_id = $1::uuid`,
      n,
    );
    assert.deepEqual(rows, [{ sequence: 1, channel: "POSTAL", same_instant: true, party: o.party, contact: o.contact, ar_number: "AA111111111BR" }]);
    const after = await state(o, n);
    assert.equal(after.status, "ISSUED");
    assert.equal(after.head, before.head + 1);
    // Leitura declarada (estudo §4.4): o evento de cadeia `dispatched` é pendência de outro bloco; hoje a emissão
    // encadeia só o `issued`.
    assert.equal(after.events, before.events + 1);
    assert.equal(after.outbox, before.outbox + 1);
  });

  test("T-D14 um envio em aberto por pessoa: o 2º lança 409 dispatch_open (também em outro papel); depois do retorno, o novo passa com sequência 2", async () => {
    const o = await seed("td14");
    const n = await notification(o, "ISSUED");
    const repo = new RlsPrismaNotificationDispatchRepository(appRole().client);
    const input = (recipientRole: string, day: number) => ({
      tenantId: o.tenant,
      processId: o.process,
      notificationId: n,
      channel: "POSTAL" as const,
      recipientPartyId: o.party,
      recipientRole,
      recipientContactId: o.contact,
      sentAt: new Date(Date.UTC(2026, 10, day, 15)),
      createdBy: o.user,
    });
    const first = await repo.create(input("OWNER", 1));
    assert.equal(first.sequence, 1);
    await assert.rejects(
      () => repo.create(input("OWNER", 2)),
      (error: any) => error.statusCode === 409 && error.reason === "dispatch_open",
    );
    await assert.rejects(
      () => repo.create(input("BUYER", 2)),
      (error: any) => error.statusCode === 409 && error.reason === "dispatch_open",
      "um envio em aberto por PESSOA, em qualquer papel",
    );
    await repo.recordReturn(o.tenant, first.id, new Date(Date.UTC(2026, 10, 3, 15)), "WRONG_ADDRESS", undefined, o.user);
    const second = await repo.create(input("OWNER", 4));
    assert.equal(second.sequence, 2, "reenvio depois do retorno é permitido");
    const rows = await q(
      `SELECT sequence, returned_at IS NOT NULL AS returned, voided_at IS NOT NULL AS voided FROM process_notification_dispatches WHERE notification_id=$1::uuid ORDER BY sequence`,
      n,
    );
    assert.deepEqual(rows, [
      { sequence: 1, returned: true, voided: false },
      { sequence: 2, returned: false, voided: false },
    ]);
  });

  test("T-D16b índice de sequência relança P2002 e open_recipient vira 409, com fidelidade ao erro real", async () => {
    const o = await seed("td16b");
    const n = await notification(o, "ISSUED");
    const first = {
      tenant_id: o.tenant, process_id: o.process, notification_id: n, sequence: 1,
      channel: "POSTAL" as const, sent_at: new Date(Date.now() - 60_000), recipient_label: "Destinatário sintético",
    };
    await withTenantRls(appRole().client, o.tenant, (tx) => tx.processNotificationDispatch.create({ data: first }));
    const shape = (error: any) => ({
      code: error?.code,
      message: error?.meta?.driverAdapterError?.cause?.originalMessage,
    });
    let real: ReturnType<typeof shape> | undefined;
    try {
      await withTenantRls(appRole().client, o.tenant, (tx) => tx.processNotificationDispatch.create({ data: { ...first, recipient_label: "Outro destinatário sintético" } }));
    } catch (error) { real = shape(error); }
    assert.deepEqual(real, { code: "P2002", message: 'duplicate key value violates unique constraint "process_notification_dispatches_sequence_key"' });
    const trigger = "d738_td16b_unique_trigger";
    const fn = "d738_td16b_unique_fn";
    const install = async (constraint: string) => {
      assert.ok(["process_notification_dispatches_sequence_key", "process_notification_dispatches_open_recipient_key"].includes(constraint));
      const columns = constraint.endsWith("open_recipient_key") ? "tenant_id, notification_id, recipient_party_id" : "tenant_id, notification_id, sequence";
      await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.process_id = '${o.process}'::uuid THEN
          RAISE EXCEPTION USING ERRCODE = 'unique_violation',
            MESSAGE = 'duplicate key value violates unique constraint "${constraint}"',
            CONSTRAINT = '${constraint}', TABLE = 'process_notification_dispatches', SCHEMA = 'public',
            DETAIL = 'Key (${columns})=(${o.tenant}, ${n}, 1) already exists.';
        END IF;
        RETURN NEW;
      END $$`);
    };
    try {
      await install("process_notification_dispatches_sequence_key");
      await db.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON process_notification_dispatches FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      let injected: ReturnType<typeof shape> | undefined;
      try {
        await withTenantRls(appRole().client, o.tenant, (tx) => tx.processNotificationDispatch.create({ data: { ...first, sequence: 2 } }));
      } catch (error) { injected = shape(error); }
      assert.deepEqual(injected, real, "erro injetado e real chegam no mesmo campo do Prisma");
      const path = `/impound-processes/${o.process}/notifications/${n}/dispatches`;
      const body = { channel: "POSTAL", recipient_label: "Destinatário sintético" };
      const sequence = await call("POST", path, o.headers, body);
      assert.notEqual(sequence.status, 409, JSON.stringify(sequence.json));
      assert.notEqual(sequence.reason, "dispatch_open");
      assert.ok(sequence.status >= 400, `esperado erro que não é 409 dispatch_open, veio ${sequence.status}`);
      const [beforeControl] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
      assert.equal(beforeControl.n, 1);
      await install("process_notification_dispatches_open_recipient_key");
      const recipient = await call("POST", path, o.headers, body);
      assert.equal(recipient.status, 409, JSON.stringify(recipient.json));
      assert.equal(recipient.reason, "dispatch_open");
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON process_notification_dispatches`);
      await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    }
  });

  test("S3 segundo envio em aberto com client_action_id novo → 409 dispatch_open; o mesmo client_action_id devolve o envio existente", async () => {
    const o = await seed("s3");
    const n = await notification(o, "ISSUED");
    const repo = new RlsPrismaNotificationDispatchRepository(appRole().client);
    const input = (clientActionId: string) => ({
      tenantId: o.tenant,
      processId: o.process,
      notificationId: n,
      channel: "POSTAL" as const,
      recipientPartyId: o.party,
      recipientRole: "OWNER",
      sentAt: new Date(Date.UTC(2026, 10, 1, 15)),
      clientActionId,
      createdBy: o.user,
    });
    const action = randomUUID();
    const first = await repo.create(input(action));
    await assert.rejects(
      () => repo.create(input(randomUUID())),
      (error: any) => error.statusCode === 409 && error.reason === "dispatch_open",
    );
    const replay = await repo.create(input(action));
    assert.equal(replay.id, first.id, "colisão dupla (mesmo client_action_id + mesmo destinatário em aberto) é replay, não 409");
    const [count] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
    assert.equal(count.n, 1);
  });

  test("T-D18 colisão dupla (mesmo client_action_id e mesmo destinatário em aberto) devolve o envio existente, sem depender de qual índice o Postgres reporta", async () => {
    const o = await seed("td18");
    const n = await notification(o, "ISSUED");
    const repo = new RlsPrismaNotificationDispatchRepository(appRole().client);
    const input = (clientActionId: string) => ({
      tenantId: o.tenant,
      processId: o.process,
      notificationId: n,
      channel: "POSTAL" as const,
      recipientPartyId: o.party,
      recipientRole: "OWNER",
      sentAt: new Date(Date.UTC(2026, 10, 1, 15)),
      clientActionId,
      createdBy: o.user,
    });
    const action = randomUUID();
    const first = await repo.create(input(action));
    const replay = await repo.create(input(action));
    assert.equal(replay.id, first.id, "colisão dupla é replay, não 409");
    const [count] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
    assert.equal(count.n, 1);
  });

  test("E4.19-F1 client_action_id sem createdBy numa colisão de client_action_key relança, não devolve a linha existente", async () => {
    const o = await seed("e419f1");
    const n = await notification(o, "ISSUED");
    const repo = new RlsPrismaNotificationDispatchRepository(appRole().client);
    const action = randomUUID();
    const first = await repo.create({
      tenantId: o.tenant, processId: o.process, notificationId: n,
      channel: "POSTAL", recipientPartyId: o.party, recipientRole: "OWNER",
      sentAt: new Date(Date.UTC(2026, 10, 1, 15)), clientActionId: action, createdBy: o.user,
    });
    await assert.rejects(
      () => repo.create({
        tenantId: o.tenant, processId: o.process, notificationId: n,
        channel: "POSTAL", recipientPartyId: o.party2, recipientRole: "OWNER",
        sentAt: new Date(Date.UTC(2026, 10, 2, 15)), clientActionId: action,
      }),
      (error: any) => error?.code === "P2002",
      "sem createdBy não há replay: a colisão de client_action_key relança, não devolve a linha de outro ator",
    );
    const [count] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
    assert.equal(count.n, 1);
    assert.ok(first.id);
  });

  test("T-R7 pela rota (Postgres): emissão recusada → DUE, issued_at nulo, cabeça igual, 0 evento, 0 linha na fila, 0 envio; a nova tentativa correta → 200 e 1 envio", async () => {
    const o = await seed("tr7");
    const n = await notification(o, "DUE");
    const issuePath = `/impound-processes/${o.process}/notifications/${n}/issue`;
    const before = await state(o, n);
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
      ["(a) papel inexistente", { channel: "POSTAL", recipient_role_id: randomUUID() }, "404:recipient_role_not_found"],
      ["(b) AR inválido", { channel: "POSTAL", recipient_role_id: o.role, ar_number: "x".repeat(60) }, "400:invalid_ar_number"],
      ["(c) papel + rótulo", { channel: "POSTAL", recipient_role_id: o.role, recipient_label: "Credor Sintetico" }, "400:recipient_conflict"],
      ["(d) client_action_id inválido", { channel: "POSTAL", client_action_id: "nao-uuid" }, "400:invalid_uuid"],
    ];
    for (const [name, body, expected] of cases) {
      const response = await call("POST", issuePath, o.headers, body);
      assert.equal(`${response.status}:${response.reason}`, expected, name);
      assert.deepEqual(await state(o, n), before, `${name}: nada mudou depois da recusa`);
    }
    const ok = await call("POST", issuePath, o.headers, { channel: "POSTAL", recipient_role_id: o.role, ar_number: "AA555555555BR" });
    assert.equal(ok.status, 200, `nova tentativa correta: ${ok.status}:${ok.reason}`);
    const final = await state(o, n);
    assert.equal(final.status, "ISSUED");
    assert.equal(final.dispatches, 1);
  });

  test("T-R8 emissão de OWNER_INITIAL com o processo loteado: a emissão não muda de regra (200 e 1 envio)", async () => {
    const o = await seed("tr8");
    const n = await notification(o, "DUE");
    await q(`UPDATE impound_processes SET status='LOTTED' WHERE id=$1::uuid`, o.process);
    const response = await call("POST", `/impound-processes/${o.process}/notifications/${n}/issue`, o.headers, {
      channel: "POSTAL",
      recipient_role_id: o.role,
    });
    assert.equal(`${response.status}:${response.reason}`, "200:");
    const after = await state(o, n);
    assert.equal(after.status, "ISSUED");
    assert.equal(after.dispatches, 1);
  });
}

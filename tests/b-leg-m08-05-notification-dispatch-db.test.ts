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
// Fatia 21A da carta (E4.21 Q1/Q2, E4.22 A4, R1.2, R2.1, R2.2): T-E421-Q1 e T-E421-Q2 pela rota, sob RLS.
// Sem sleep, retry nem skip com banco presente. Todo dado pessoal é sintético.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { waitForProcessLock } from "./helpers/m0805-td16-barrier.js";

import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { PrismaNotificationDispatchRepository, RlsPrismaNotificationDispatchRepository } from "../src/modules/impound/impound.notification-dispatch-prisma.repository.js";
import { matchesDeliveryFilter, summarizeDelivery } from "../src/modules/impound/impound.notification-dispatch.js";
import { NotificationDispatchService } from "../src/modules/impound/impound.notification-dispatch.service.js";
import { RlsPrismaNotificationRepository } from "../src/modules/impound/impound.notifications-prisma.repository.js";
import { NotificationService, createLetterIssuerPort } from "../src/modules/impound/impound.notifications.service.js";
import { RlsPrismaPresentationRepository } from "../src/modules/impound/impound.presentation-prisma.repository.js";
import { PresentationService } from "../src/modules/impound/impound.presentation.service.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { RlsPrismaBranchRepository } from "../src/modules/branches/branch-prisma.repository.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { NotificationRecipientAdapter } from "../src/modules/parties/notification-recipient.adapter.js";
import { RlsPrismaPartyRepository } from "../src/modules/parties/party-prisma.repository.js";
import { PartyService } from "../src/modules/parties/party.service.js";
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
  // URL do papel sem bypass (capturada na criação): o T-D16 abre com ela clientes com `application_name` próprio.
  let roleUrl = "";
  // URL de administração da base própria do arquivo (o T-D7 roda o censo contra ela).
  let targetUrl = "";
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
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, t.id);
    const [y] = await q(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid,$2::uuid,'Pátio Sintético','Endereço Sintético') RETURNING id::text`,
      t.id, branchId,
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

  // Envio semeado por SQL (superusuário), para os casos que partem de uma notificação já com envios.
  async function dispatchRow(
    o: Org,
    notificationId: string,
    sequence: number,
    fields: {
      party?: string;
      role?: string;
      contact?: string;
      label?: string;
      ar?: string;
      sentAt?: Date;
      returnedAt?: Date;
      result?: string;
      voided?: boolean;
    } = {},
  ): Promise<string> {
    const [row] = await q(
      `INSERT INTO process_notification_dispatches
         (tenant_id, process_id, notification_id, sequence, channel, recipient_party_id, recipient_role, recipient_contact_id, recipient_label, ar_number,
          sent_at, returned_at, result, returned_by, voided_at, voided_by, void_reason)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::int,'POSTAL',$5::uuid,$6,$7::uuid,$8,$9,$10::timestamptz,$11::timestamptz,$12,$13::uuid,$14::timestamptz,$15::uuid,$16)
       RETURNING id::text`,
      o.tenant,
      o.process,
      notificationId,
      sequence,
      fields.party ?? null,
      fields.party ? (fields.role ?? "OWNER") : null,
      fields.contact ?? null,
      fields.label ?? null,
      fields.ar ?? null,
      fields.sentAt ?? new Date(Date.now() - 2 * 86_400_000),
      fields.returnedAt ?? null,
      fields.returnedAt ? (fields.result ?? "DELIVERED") : null,
      fields.returnedAt ? o.user : null,
      fields.voided ? new Date() : null,
      fields.voided ? o.user : null,
      fields.voided ? "Anulado no cenário sintético" : null,
    );
    return row.id as string;
  }

  // Organização cujo processo tem a cadeia VÁLIDA desde o início, para os casos que conferem o `verify` no fim:
  // a cabeça que o `seed` grava à mão (seq 1 com hash sintético, sem evento) é zerada, e a cadeia nasce do gênese.
  async function chainOrg(tag: string): Promise<Org> {
    const o = await seed(tag);
    await q(`UPDATE impound_processes SET custody_seq_head=0, custody_hash_head=NULL WHERE id=$1::uuid`, o.process);
    return o;
  }

  function custodyActor(o: Org) {
    return {
      tenantId: o.tenant,
      userId: o.user,
      roles: ["manager" as const],
      permissions: ["impound:read", "impound:create", "impound:notify"] as const,
    } as unknown as Parameters<ImpoundService["verify"]>[0];
  }

  // A cadeia do processo lida por SQL (superusuário): cabeça, eventos NOTIFICATION e as linhas de cross-anchor.
  async function chain(o: Org) {
    const [p] = await q(`SELECT custody_seq_head::int AS head, custody_hash_head AS hash FROM impound_processes WHERE id=$1::uuid`, o.process);
    const events = await q<{ seq: number; payload: Record<string, unknown> }>(
      `SELECT seq::int AS seq, payload FROM custody_events WHERE process_id=$1::uuid AND type='NOTIFICATION' ORDER BY seq`,
      o.process,
    );
    const [all] = await q(`SELECT count(*)::int AS n FROM custody_events WHERE process_id=$1::uuid`, o.process);
    const [a] = await q(
      `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1::uuid AND action='impound.custody_event.appended' AND metadata->>'processId'=$2`,
      o.tenant,
      o.process,
    );
    return { head: p.head as number, hash: p.hash as string | null, events, eventCount: all.n as number, anchors: a.n as number };
  }

  function appRole(): EphemeralRole {
    if (!role) throw new Error("papel efêmero ausente: o setup não rodou");
    return role;
  }

  // B-SEG-RECORTE-PATIO F07a — leitor de alcance explícito (organização inteira), o que este cenário já supunha.
  const organizationReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  function prismaService(client: EphemeralRole["client"]): NotificationService {
    const notifications = new RlsPrismaNotificationRepository(client);
    return new NotificationService(
      notifications,
      new NotificationDispatchService(
        new RlsPrismaNotificationDispatchRepository(client),
        notifications,
        new NotificationRecipientAdapter(new RlsPrismaProcessPartyRoleRepository(client), new RlsPrismaPartyRepository(client)),
        createLetterIssuerPort(new RlsPrismaImpoundRepository(client), new RlsPrismaBranchRepository(client)),
        new RlsPrismaPartyRepository(client),
        organizationReader,
      ),
      organizationReader,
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
    targetUrl = target.toString();
    db = createPrismaClient(targetUrl);
    role = await createEphemeralRole(db, target.toString(), (url) => {
      roleUrl = url;
      return createPrismaClient(url);
    });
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
    // E4.3 — a emissão com envio encadeia 2 eventos, nesta ordem: `issued` (n+1) e `dispatched` (n+2). A fila de
    // interoperabilidade ganha só a linha da emissão.
    assert.equal(after.events, before.events + 2);
    assert.equal(after.head, before.head + 2);
    assert.equal(after.outbox, before.outbox + 1);
    const chained = await q<{ seq: number; payload: Record<string, unknown> }>(
      `SELECT seq::int AS seq, payload FROM custody_events WHERE process_id=$1::uuid AND type='NOTIFICATION' ORDER BY seq`,
      o.process,
    );
    assert.deepEqual(
      chained.map((row) => [row.seq, row.payload.event]),
      [
        [before.head + 1, "issued"],
        [before.head + 2, "dispatched"],
      ],
    );
    const dispatched = chained[1].payload;
    assert.deepEqual(Object.keys(dispatched).sort(), ["channel", "dispatchSeq", "event", "kind", "notificationId", "recipientRole", "sentAt"]);
    assert.equal(dispatched.dispatchSeq, 1);
    assert.equal(dispatched.notificationId, n);
    assert.equal(dispatched.kind, "OWNER_INITIAL");
    assert.equal(dispatched.recipientRole, "OWNER");
    assert.equal(dispatched.sentAt, issuedAt.toISOString());
  });

  test("T-D14 um envio em aberto por pessoa: o 2º lança 409 dispatch_open (também em outro papel); depois do retorno, o novo passa com sequência 2", async () => {
    const o = await seed("td14");
    const n = await notification(o, "ISSUED");
    const repo = new RlsPrismaNotificationDispatchRepository(appRole().client);
    const input = (recipientRole: string, day: number) => ({
      tenantId: o.tenant,
      processId: o.process,
      notificationId: n,
      notificationKind: "OWNER_INITIAL" as const,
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
    await repo.recordReturn(o.tenant, o.process, n, first.id, new Date(Date.UTC(2026, 10, 3, 15)), "WRONG_ADDRESS", undefined, o.user);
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
      notificationKind: "OWNER_INITIAL" as const,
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
      notificationKind: "OWNER_INITIAL" as const,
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
      tenantId: o.tenant, processId: o.process, notificationId: n, notificationKind: "OWNER_INITIAL",
      channel: "POSTAL", recipientPartyId: o.party, recipientRole: "OWNER",
      sentAt: new Date(Date.UTC(2026, 10, 1, 15)), clientActionId: action, createdBy: o.user,
    });
    await assert.rejects(
      () => repo.create({
        tenantId: o.tenant, processId: o.process, notificationId: n, notificationKind: "OWNER_INITIAL",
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

  // ── E4.3 — eventos de cadeia dos envios, no banco ───────────────────────────────────────────────────────────
  const EVENT_KEYS = ["channel", "dispatchSeq", "event", "kind", "notificationId", "recipientRole", "sentAt"];

  test("T-D15 cadeia dos envios no Postgres: novo envio, retorno e anulação gravam 1 evento, 1 passo na cabeça e 1 cross-anchor cada, só com a lista permitida; verify válido; 2º retorno não muda nada", async () => {
    const o = await chainOrg("td15");
    const n = await notification(o, "DUE");
    const client = appRole().client;
    const repo = new RlsPrismaNotificationDispatchRepository(client);
    const sentinels = {
      name: "Pessoa Sintetica Um",
      street: "Rua Sintetica",
      label: "Rotulo Digitado Sentinela",
      ar1: "AA111222333BR",
      ar2: "BB444555666BR",
      note: "Nota Sentinela Do Retorno",
      reason: "Motivo Sentinela Da Anulacao",
    };
    const issuedAt = new Date(Date.now() - 3 * 3_600_000);
    await new RlsPrismaNotificationRepository(client).issue({
      tenantId: o.tenant,
      processId: o.process,
      notificationId: n,
      channel: "POSTAL",
      issuedAt,
      occurredAt: new Date(),
      actorId: o.user,
      firstDispatch: { recipientPartyId: o.party, recipientRole: "OWNER", recipientContactId: o.contact, recipientLabel: "Proprietário · P. S. U.", arNumber: sentinels.ar1, createdBy: o.user },
    });
    const [first] = await repo.list(o.tenant, o.process, n);
    assert.equal(first.sequence, 1);

    let second: Awaited<ReturnType<typeof repo.create>> | undefined;
    const returnedAt = new Date(issuedAt.getTime() + 60_000);
    const steps: ReadonlyArray<{ name: string; event: string; seq: number; keys: string[]; run: () => Promise<unknown> }> = [
      {
        name: "novo envio (nº 2)",
        event: "dispatched",
        seq: 2,
        keys: EVENT_KEYS.filter((key) => key !== "recipientRole"),
        run: async () => {
          second = await repo.create({
            tenantId: o.tenant,
            processId: o.process,
            notificationId: n,
            notificationKind: "OWNER_INITIAL",
            channel: "POSTAL",
            recipientLabel: sentinels.label,
            arNumber: sentinels.ar2,
            sentAt: new Date(issuedAt.getTime() + 30_000),
            createdBy: o.user,
          });
          assert.equal(second.sequence, 2);
        },
      },
      {
        name: "retorno do nº 1",
        event: "returned",
        seq: 1,
        keys: [...EVENT_KEYS, "result", "returnedAt"].sort(),
        run: () => repo.recordReturn(o.tenant, o.process, n, first.id, returnedAt, "OTHER", sentinels.note, o.user),
      },
      {
        name: "anulação do nº 2",
        event: "dispatch_voided",
        seq: 2,
        keys: EVENT_KEYS.filter((key) => key !== "recipientRole"),
        run: () => repo.void(o.tenant, o.process, n, second!.id, sentinels.reason, o.user),
      },
    ];
    for (const step of steps) {
      const before = await chain(o);
      await step.run();
      const after = await chain(o);
      assert.equal(after.events.length, before.events.length + 1, `${step.name}: exatamente 1 evento NOTIFICATION novo`);
      assert.equal(after.eventCount, before.eventCount + 1, `${step.name}: nenhum outro evento`);
      assert.equal(after.head, before.head + 1, `${step.name}: a cabeça andou 1`);
      assert.equal(after.anchors, before.anchors + 1, `${step.name}: 1 cross-anchor novo`);
      const added = after.events.at(-1)!;
      assert.equal(added.seq, after.head, `${step.name}: o evento novo é a cabeça`);
      assert.equal(added.payload.event, step.event, step.name);
      assert.equal(added.payload.dispatchSeq, step.seq, step.name);
      assert.equal(added.payload.notificationId, n, step.name);
      assert.equal(added.payload.kind, "OWNER_INITIAL", step.name);
      assert.deepEqual(Object.keys(added.payload).sort(), step.keys, `${step.name}: chaves da carga`);
    }
    const returned = (await chain(o)).events.find((row) => row.payload.event === "returned")!;
    assert.equal(returned.payload.result, "OTHER");
    assert.equal(returned.payload.returnedAt, returnedAt.toISOString());

    // §2.8 — as sentinelas não aparecem na cadeia nem nos cross-anchors.
    for (const [name, value] of Object.entries(sentinels)) {
      const [hits] = await q(
        `SELECT (SELECT count(*)::int FROM custody_events WHERE tenant_id=$1::uuid AND payload::text LIKE '%' || $2 || '%') AS events,
                (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1::uuid AND metadata::text LIKE '%' || $2 || '%') AS audits`,
        o.tenant,
        value,
      );
      assert.deepEqual(hits, { events: 0, audits: 0 }, `sentinela ${name}`);
    }
    // Controle da varredura: um valor que TEM de estar na cadeia é achado pelo mesmo comando.
    const [control] = await q(`SELECT count(*)::int AS n FROM custody_events WHERE tenant_id=$1::uuid AND payload::text LIKE '%' || $2 || '%'`, o.tenant, n);
    assert.ok(control.n >= 4, "a varredura enxerga a cadeia (issued, dispatched, dispatched, returned, dispatch_voided)");

    const verify = await new ImpoundService(new RlsPrismaImpoundRepository(client)).verify(custodyActor(o), o.process);
    assert.equal(verify.valid, true, "a cadeia do processo continua válida depois dos três eventos");

    // Falha ANTES do append: um segundo retorno do nº 1 não muda cabeça, eventos nem cross-anchors.
    const before = await chain(o);
    await assert.rejects(
      () => repo.recordReturn(o.tenant, o.process, n, first.id, returnedAt, "DELIVERED", undefined, o.user),
      (error: any) => error.statusCode === 409 && error.reason === "return_already_registered",
    );
    assert.deepEqual(await chain(o), before, "segundo retorno: nada mudou");
  });

  // ── E4.4 — a sequência do novo envio é lida sob a trava do processo ───────────────────────────────────────
  test("T-D16 novo envio espera a trava do processo: com outra transação segurando o processo e o envio nº 2, o create fica parado no FOR UPDATE e depois grava o nº 3", { timeout: 120_000 }, async () => {
    const o = await seed("td16");
    const n = await notification(o, "ISSUED");
    await dispatchRow(o, n, 1, { party: o.party });
    const [p3] = await q(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence) VALUES ($1::uuid,'PERSON','Pessoa Sintetica Tres','NONE','PROVISIONAL') RETURNING id::text`,
      o.tenant,
    );
    const named = (name: string) => {
      const url = new URL(roleUrl);
      url.searchParams.set("application_name", name);
      return createPrismaClient(url.toString());
    };
    const createClient = named("m0805-create");
    const t0Client = named("m0805-t0");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let t0: Promise<unknown> | undefined;
    let outcome: Promise<{ row?: Awaited<ReturnType<RlsPrismaNotificationDispatchRepository["create"]>>; error?: any }> | undefined;
    try {
      // T0: papel sem bypass, GUC da organização, trava o processo, insere o envio nº 2 (pessoa P2) e segura.
      const holding = new Promise<number>((resolve, reject) => {
        t0 = t0Client
          .$transaction(
            async (tx) => {
              await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant_id', $1, true)`, o.tenant);
              await tx.$queryRawUnsafe(`SELECT id FROM impound_processes WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE`, o.tenant, o.process);
              await tx.$executeRawUnsafe(
                `INSERT INTO process_notification_dispatches (tenant_id, process_id, notification_id, sequence, channel, recipient_party_id, recipient_role, sent_at)
                 VALUES ($1::uuid,$2::uuid,$3::uuid,2,'POSTAL',$4::uuid,'BUYER',now() - interval '1 day')`,
                o.tenant,
                o.process,
                n,
                o.party2,
              );
              const [me] = (await tx.$queryRawUnsafe(`SELECT pg_backend_pid()::int AS pid`)) as Array<{ pid: number }>;
              resolve(me.pid);
              await gate;
            },
            { timeout: 90_000, maxWait: 30_000 },
          )
          .catch((error) => {
            reject(error);
            throw error;
          });
      });
      const t0Pid = await holding;

      let settled = false;
      outcome = new RlsPrismaNotificationDispatchRepository(createClient)
        .create({
          tenantId: o.tenant,
          processId: o.process,
          notificationId: n,
          notificationKind: "OWNER_INITIAL",
          channel: "POSTAL",
          recipientPartyId: p3.id,
          recipientRole: "DRIVER",
          sentAt: new Date(Date.now() - 3_600_000),
          createdBy: o.user,
        })
        .then(
          (row) => ({ row }),
          (error) => ({ error }),
        )
        .finally(() => {
          settled = true;
        });

      // Barreira: consulta repetida (nunca o relógio como prova), com teto de 30 s.
      const waiting = await waitForProcessLock(
        () => q<{ pid: number; query: string }>(
          `SELECT pid::int AS pid, query FROM pg_stat_activity WHERE application_name = 'm0805-create' AND $1::int = ANY(pg_blocking_pids(pid))`,
          t0Pid,
        ),
        async () => settled ? JSON.stringify(await outcome, null, 0).slice(0, 300) : undefined,
        Date.now() + 30_000,
      );
      assert.match(waiting.query, /FOR UPDATE/i, `o comando em espera é a trava do processo, veio: ${waiting.query.slice(0, 200)}`);
      assert.match(waiting.query, /impound_processes/i);
      assert.doesNotMatch(waiting.query, /INSERT/i, "o create não chegou ao INSERT antes da trava");

      release();
      await t0;
      const result = await outcome;
      assert.equal(result.error, undefined, `o create passa depois do COMMIT: ${result.error?.message ?? ""}`);
      assert.equal(result.row?.sequence, 3, "a sequência foi lida depois da trava");
      const rows = await q(`SELECT sequence FROM process_notification_dispatches WHERE notification_id=$1::uuid ORDER BY sequence`, n);
      assert.deepEqual(
        rows.map((row) => row.sequence),
        [1, 2, 3],
      );
    } finally {
      release();
      await t0?.catch(() => undefined);
      await outcome;
      await Promise.all([createClient.$disconnect(), t0Client.$disconnect()]);
    }
  });

  // ── E4.3 (E4.14, C2-1) — se o evento da cadeia não grava, a escrita inteira cai ───────────────────────────
  // Tudo o que um envio, um retorno, uma anulação ou uma emissão podem mexer, lido por SQL (superusuário).
  async function everything(o: Org, notificationId: string, dispatchId?: string) {
    const [d] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE process_id=$1::uuid`, o.process);
    const target = dispatchId
      ? await q(
          `SELECT returned_at, result, voided_at, void_reason FROM process_notification_dispatches WHERE id=$1::uuid`,
          dispatchId,
        )
      : [];
    const [nt] = await q(`SELECT status, issued_at FROM process_notifications WHERE id=$1::uuid`, notificationId);
    const c = await chain(o);
    const [ob] = await q(`SELECT count(*)::int AS n FROM impound_outbox_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid`, o.tenant, o.process);
    return {
      dispatches: d.n,
      target,
      status: nt.status,
      issuedAt: nt.issued_at,
      head: c.head,
      hash: c.hash,
      custodyEvents: c.eventCount,
      anchors: c.anchors,
      outbox: ob.n,
    };
  }

  test("T-D19 falha injetada por gatilho no append da cadeia, pela rota: novo envio, retorno, anulação e emissão não deixam NADA; sem o gatilho, a mesma chamada passa", async () => {
    const trigger = "d738_td19_append_trigger";
    const fn = "d738_td19_append_fn";
    const arm = async (processId: string, event: string) => {
      assert.match(processId, /^[0-9a-f-]{36}$/);
      assert.ok(["dispatched", "returned", "dispatch_voided"].includes(event));
      await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.process_id = '${processId}'::uuid AND NEW.payload->>'event' = '${event}' THEN
          RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'm0805_injected_append_failure';
        END IF;
        RETURN NEW;
      END $$`);
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON custody_events`);
      await db.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON custody_events FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    };
    const disarm = async () => {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON custody_events`);
      await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    };
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    type Case = {
      name: string;
      event: string;
      newEvents: number;
      okStatus: number;
      prepare: () => Promise<{ o: Org; n: string; target?: string; run: () => ReturnType<typeof call> }>;
    };
    const cases: readonly Case[] = [
      {
        name: "caso 1 — novo envio (nº 2)",
        event: "dispatched",
        newEvents: 1,
        okStatus: 201,
        prepare: async () => {
          const o = await seed("td19a");
          const n = await notification(o, "ISSUED");
          await dispatchRow(o, n, 1, { party: o.party });
          return {
            o,
            n,
            run: () =>
              call("POST", `/impound-processes/${o.process}/notifications/${n}/dispatches`, o.headers, {
                channel: "POSTAL",
                recipient_label: "Credor Sintetico",
                sent_at: hoursAgo(24),
              }),
          };
        },
      },
      {
        name: "caso 2 — retorno",
        event: "returned",
        newEvents: 1,
        okStatus: 200,
        prepare: async () => {
          const o = await seed("td19b");
          const n = await notification(o, "ISSUED");
          const target = await dispatchRow(o, n, 1, { party: o.party });
          return {
            o,
            n,
            target,
            run: () =>
              call("POST", `/impound-processes/${o.process}/notifications/${n}/dispatches/${target}/return`, o.headers, {
                returned_at: hoursAgo(2),
                result: "ABSENT",
              }),
          };
        },
      },
      {
        name: "caso 3 — anulação",
        event: "dispatch_voided",
        newEvents: 1,
        okStatus: 200,
        prepare: async () => {
          const o = await seed("td19c");
          const n = await notification(o, "ISSUED");
          const target = await dispatchRow(o, n, 1, { party: o.party });
          return {
            o,
            n,
            target,
            run: () =>
              call("POST", `/impound-processes/${o.process}/notifications/${n}/dispatches/${target}/void`, o.headers, {
                reason: "Registro duplicado",
              }),
          };
        },
      },
      {
        name: "caso 4 — emissão com destinatário (o dispatched falha depois do issued)",
        event: "dispatched",
        newEvents: 2,
        okStatus: 200,
        prepare: async () => {
          const o = await seed("td19d");
          const n = await notification(o, "DUE");
          return {
            o,
            n,
            run: () =>
              call("POST", `/impound-processes/${o.process}/notifications/${n}/issue`, o.headers, {
                channel: "POSTAL",
                recipient_role_id: o.role,
              }),
          };
        },
      },
    ];
    try {
      for (const item of cases) {
        const { o, n, target, run } = await item.prepare();
        const before = await everything(o, n, target);
        await arm(o.process, item.event);
        const failed = await run();
        // O tratador de rotas responde erro de banco não classificado como 400 `invalid_request` (medido; o
        // plano esperava 5xx). O que este caso trava: a resposta é de erro e NADA ficou gravado.
        assert.ok(failed.status >= 400, `${item.name}: a rota responde erro (veio ${failed.status})`);
        assert.notEqual(failed.status, item.okStatus);
        assert.deepEqual(await everything(o, n, target), before, `${item.name}: tudo igual ao de antes`);
        if (item.newEvents === 2) {
          assert.equal(before.status, "DUE");
          assert.equal(before.issuedAt, null);
          assert.equal(before.dispatches, 0);
        }
        // Controle positivo: sem o gatilho, a mesma chamada passa — o gatilho era a única causa da falha.
        await disarm();
        const passed = await run();
        assert.equal(passed.status, item.okStatus, `${item.name} sem o gatilho: ${passed.status}:${passed.reason}`);
        const after = await everything(o, n, target);
        assert.equal(after.custodyEvents, before.custodyEvents + item.newEvents, `${item.name}: eventos novos`);
        assert.equal(after.head, before.head + item.newEvents);
        assert.equal(after.anchors, before.anchors + item.newEvents);
        assert.notDeepEqual({ dispatches: after.dispatches, target: after.target }, { dispatches: before.dispatches, target: before.target }, `${item.name}: a escrita aconteceu`);
      }
    } finally {
      await disarm();
    }
  });

  // ── fatia 21A: a carta ao proprietário (E4.21 Q1/Q2, E4.22 A4, R1.2, R2.1, R2.2) ─────────────────────────────
  function cpfFrom(base9: string): string {
    const digit = (value: string) => {
      const sum = [...value].reduce((acc, d, i) => acc + Number(d) * (value.length + 1 - i), 0);
      const rest = (sum * 10) % 11;
      return rest === 10 ? 0 : rest;
    };
    const d1 = digit(base9);
    return `${base9}${d1}${digit(`${base9}${d1}`)}`;
  }
  const fmt = (cpf: string) => `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`;

  type LetterOrg = {
    tenant: string;
    process: string;
    notification: string;
    user: string;
    owner: { party: string; role: string; cpf: string };
    buyer: { party: string; role: string; contact: string; cpf: string };
    driver: { party: string; role: string; contact: string };
    tag: string;
  };

  async function seedLetter(tag: string, base: string): Promise<LetterOrg> {
    const o = await seed(`l${tag}`);
    // O OWNER do `seed` comum fica encerrado: a carta só conta papel ATIVO.
    await q(`UPDATE process_party_roles SET ended_at=now() WHERE id=$1::uuid`, o.role);
    const person = async (name: string, cpf: string | null) => {
      const [row] = await q(
        `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence) VALUES ($1::uuid,'PERSON',$2,$3,$4,'CONFIRMED') RETURNING id::text`,
        o.tenant,
        name,
        cpf ? "CPF" : "NONE",
        cpf,
      );
      return row.id as string;
    };
    const contact = async (party: string, kind: string, fields: Record<string, string>, current = true) => {
      const keys = Object.keys(fields);
      const [row] = await q(
        `INSERT INTO party_contacts (tenant_id, party_id, kind, source, is_current${keys.map((k) => `, ${k}`).join("")}) VALUES ($1::uuid,$2::uuid,$3,'test',$4${keys.map((_, i) => `,$${i + 5}`).join("")}) RETURNING id::text`,
        o.tenant,
        party,
        kind,
        current,
        ...keys.map((k) => fields[k]),
      );
      return row.id as string;
    };
    const role = async (party: string, kind: string) => {
      const [row] = await q(
        `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'{}'::jsonb,'test') RETURNING id::text`,
        o.tenant,
        o.process,
        party,
        kind,
      );
      return row.id as string;
    };
    // Sede (pessoa jurídica da organização) e filial emissora do pátio do processo.
    const legal = await person(`Sede Juridica ${tag}`, null);
    await contact(legal, "ADDRESS", { street: `Rua Sede ${tag}`, number: "9", city: `Cidade Sede ${tag}`, state: "PR" });
    await contact(legal, "PHONE", { phone: `(00) 3000-000${tag}` });
    await contact(legal, "EMAIL", { email: `sede${tag}@exemplo.test` });
    await q(`UPDATE tenants SET legal_party_id=$2::uuid WHERE id=$1::uuid`, o.tenant, legal);
    const [b] = await q(
      `INSERT INTO branches (tenant_id, name, code, city, street, phone, company_email) VALUES ($1::uuid,$2,$3,$4,'Rua da Filial','(00) 2000-0000','filial@exemplo.test') RETURNING id::text`,
      o.tenant,
      `Filial ${tag}`,
      `F${tag}`,
      `Cidade Filial ${tag}`,
    );
    await q(`UPDATE yards SET branch_id=$2::uuid WHERE tenant_id=$1::uuid`, o.tenant, b.id);
    // Proprietário: endereço antigo (não vigente, inserido ANTES) e o vigente; telefone vigente.
    const ownerCpf = cpfFrom(`${base}1`);
    const owner = await person(`Dona Banco ${tag}`, ownerCpf);
    await contact(owner, "ADDRESS", { street: `Rua Antiga ${tag}`, city: "Cidade X", state: "SP" }, false);
    await contact(owner, "ADDRESS", { street: `Rua Vigente ${tag}`, city: "Cidade X", state: "SP" });
    await contact(owner, "PHONE", { phone: `(00) 90000-100${tag}` });
    const buyerCpf = cpfFrom(`${base}2`);
    const buyer = await person(`Comprador Banco ${tag}`, buyerCpf);
    const buyerContact = await contact(buyer, "ADDRESS", { street: `Rua Comprador ${tag}`, city: "Cidade X", state: "SP" });
    await contact(buyer, "PHONE", { phone: `(00) 90000-200${tag}` });
    const driver = await person(`Condutor Banco ${tag}`, null);
    const driverContact = await contact(driver, "ADDRESS", { street: `Rua Condutor ${tag}`, city: "Cidade X", state: "SP" });
    const notificationId = await notification(o, "ISSUED");
    return {
      tenant: o.tenant,
      process: o.process,
      notification: notificationId,
      user: o.user,
      owner: { party: owner, role: await role(owner, "OWNER"), cpf: ownerCpf },
      buyer: { party: buyer, role: await role(buyer, "BUYER"), contact: buyerContact, cpf: buyerCpf },
      driver: { party: driver, role: await role(driver, "DRIVER"), contact: driverContact },
      tag,
    };
  }

  async function dispatchTo(o: LetterOrg, roleId: string, contactId: string): Promise<string> {
    const service = prismaService(appRole().client);
    const made = await service.dispatchService!.create(
      { tenantId: o.tenant, userId: o.user, roles: ["tenant_admin"], permissions: ["impound:notify"] },
      o.process,
      o.notification,
      { channel: "POSTAL", recipient_role_id: roleId, recipient_contact_id: contactId },
    );
    return made.dispatch.id;
  }

  function letterHeaders(o: LetterOrg, personal: boolean): Record<string, string> {
    return {
      "content-type": "application/json",
      "x-tenant-id": o.tenant,
      "x-user-id": o.user,
      "x-role": "tenant_admin",
      "x-permissions": personal ? "impound:read,impound:notify,parties:read_personal" : "impound:read,impound:notify",
    };
  }

  const accessLogs = (o: LetterOrg) =>
    q<{ party_id: string; actor_id: string; field_class: string; purpose: string }>(
      `SELECT party_id::text, actor_id::text, field_class, purpose FROM party_data_access_logs WHERE tenant_id=$1::uuid ORDER BY accessed_at`,
      o.tenant,
    );

  // ── T-D6 — filtro `delivery` e `deliveryCounts` da trilha no Postgres (E4.5) ─────────────────────────────
  // Os sete casos do plano, um processo por caso, mais um edital complementar com envio em aberto (filtro por tipo):
  //   c1 sem envio · c2 um envio em aberto · c3 último DELIVERED · c4 último ABSENT ·
  //   c5 último ABSENT, mas anulado, com o anterior DELIVERED · c6 em aberto para P1 e REFUSED para P2 ·
  //   c7 envio nº 2 com sent_at ANTERIOR ao do nº 1, com o nº 1 REFUSED e o nº 2 em aberto.
  async function deliveryCases(o: Org, platePrefix: string): Promise<Record<string, string>> {
    const [source] = await q(`SELECT profile_id::text AS profile, yard_id::text AS yard FROM impound_processes WHERE id=$1::uuid`, o.process);
    const days = (n: number) => new Date(Date.now() - n * 86_400_000);
    const ids: Record<string, string> = {};
    const at: Record<string, Org> = {};
    for (let index = 1; index <= 7; index += 1) {
      const [p] = await q(
        `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'Autoridade Sintética',true,'Placa legível','ACTIVE_CUSTODY',now(),0,NULL) RETURNING id::text`,
        o.tenant,
        source.profile,
        source.yard,
        `${platePrefix}000${index}`,
      );
      const scoped: Org = { ...o, process: p.id as string };
      const [n] = await q(
        `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel, issue_note)
         VALUES ($1::uuid,$2::uuid,'OWNER_INITIAL','ISSUED',now()-interval '6 days',now()-interval '5 days','POSTAL',$3) RETURNING id::text`,
        o.tenant,
        p.id,
        index === 1 ? "Observacao sintetica da emissao" : null,
      );
      ids[`c${index}`] = n.id as string;
      at[`c${index}`] = scoped;
      if (index === 2) {
        const [e] = await q(
          `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
           VALUES ($1::uuid,$2::uuid,'COMPLEMENTARY_EDICT','ISSUED',now()-interval '6 days',now()-interval '5 days','EDICT') RETURNING id::text`,
          o.tenant,
          p.id,
        );
        ids.edict = e.id as string;
        at.edict = scoped;
      }
    }
    const row = (key: string, sequence: number, fields: Parameters<typeof dispatchRow>[3]) => dispatchRow(at[key]!, ids[key]!, sequence, fields);
    await row("c2", 1, { label: "Destinatario Sintetico Um", sentAt: days(4) });
    await row("edict", 1, { label: "Destinatario Sintetico Um", sentAt: days(4) });
    await row("c3", 1, { label: "Destinatario Sintetico Um", sentAt: days(4), returnedAt: days(2), result: "DELIVERED" });
    await row("c4", 1, { label: "Destinatario Sintetico Um", sentAt: days(4), returnedAt: days(2), result: "ABSENT" });
    await row("c5", 1, { label: "Destinatario Sintetico Um", sentAt: days(4), returnedAt: days(3), result: "DELIVERED" });
    await row("c5", 2, { label: "Destinatario Sintetico Dois", sentAt: days(2), returnedAt: days(1), result: "ABSENT", voided: true });
    await row("c6", 1, { label: "Destinatario Sintetico Um", sentAt: days(4) });
    await row("c6", 2, { label: "Destinatario Sintetico Dois", sentAt: days(2), returnedAt: days(1), result: "REFUSED" });
    await row("c7", 1, { label: "Destinatario Sintetico Um", sentAt: days(2), returnedAt: days(1), result: "REFUSED" });
    await row("c7", 2, { label: "Destinatario Sintetico Dois", sentAt: days(4) }); // enviado ANTES do nº 1
    return ids;
  }

  test("T-D6 trilha pela rota (Postgres, papel sem bypass): delivery=awaiting_return e returned_undelivered, deliveryCounts, soma com tipo e placa, paridade com summarizeDelivery, nada da outra organização e issueNote no item", async () => {
    const a = await seed("td6a");
    const b = await seed("td6b");
    const idsA = await deliveryCases(a, "TDA");
    const idsB = await deliveryCases(b, "TDB");
    const trail = async (o: Org, query: string) => {
      const reply = await call("GET", `/impound-notifications?${query}`, o.headers);
      assert.equal(reply.status, 200, `${query}: ${JSON.stringify(reply.json)}`);
      return reply.json as { items: Array<{ id: string; issueNote: string | null; delivery: any }>; total: number; deliveryCounts: unknown };
    };
    const idsOf = (page: { items: Array<{ id: string }> }) => page.items.map((item) => item.id).sort();
    const set = (ids: Record<string, string>, ...keys: string[]) => keys.map((key) => ids[key]!).sort();

    for (const [o, ids, prefix] of [
      [a, idsA, "TDA"],
      [b, idsB, "TDB"],
    ] as const) {
      const awaiting = await trail(o, "delivery=awaiting_return&pageSize=100");
      assert.deepEqual(idsOf(awaiting), set(ids, "c2", "edict", "c6", "c7"), "aguardando retorno");
      assert.equal(awaiting.total, 4);
      const undelivered = await trail(o, "delivery=returned_undelivered&pageSize=100");
      assert.deepEqual(idsOf(undelivered), set(ids, "c4", "c6", "c7"), "devolvidas sem entrega: o caso 5 (anulado) fica fora; o 7 conta pelo sent_at");
      assert.equal(undelivered.total, 3);
      assert.deepEqual(awaiting.deliveryCounts, { awaitingReturn: 4, returnedUndelivered: 3 });
      assert.deepEqual(undelivered.deliveryCounts, { awaitingReturn: 4, returnedUndelivered: 3 });

      // Somado a tipo e a placa: itens, total e contagens.
      const owners = await trail(o, "kind=OWNER_INITIAL&delivery=awaiting_return&pageSize=100");
      assert.deepEqual(idsOf(owners), set(ids, "c2", "c6", "c7"));
      assert.equal(owners.total, 3);
      assert.deepEqual(owners.deliveryCounts, { awaitingReturn: 3, returnedUndelivered: 3 });
      const edicts = await trail(o, "kind=COMPLEMENTARY_EDICT&delivery=returned_undelivered&pageSize=100");
      assert.equal(edicts.total, 0);
      assert.deepEqual(edicts.deliveryCounts, { awaitingReturn: 1, returnedUndelivered: 0 });
      const plate2 = await trail(o, `plate=${prefix}0002&delivery=awaiting_return&pageSize=100`);
      assert.deepEqual(idsOf(plate2), set(ids, "c2", "edict"));
      assert.deepEqual(plate2.deliveryCounts, { awaitingReturn: 2, returnedUndelivered: 0 });
      const plate6 = await trail(o, `plate=${prefix}0006&delivery=returned_undelivered&pageSize=100`);
      assert.deepEqual(idsOf(plate6), set(ids, "c6"));
      assert.equal(plate6.total, 1);
      assert.deepEqual(plate6.deliveryCounts, { awaitingReturn: 1, returnedUndelivered: 1 });
      assert.equal((await trail(o, `plate=${prefix}0005&delivery=returned_undelivered`)).total, 0);

      // O filtro vem antes da paginação.
      const page1 = await trail(o, "delivery=awaiting_return&pageSize=3&page=1");
      const page2 = await trail(o, "delivery=awaiting_return&pageSize=3&page=2");
      assert.deepEqual([page1.total, page2.total, page1.items.length, page2.items.length], [4, 4, 3, 1]);
      assert.deepEqual([...idsOf(page1), ...idsOf(page2)].sort(), set(ids, "c2", "edict", "c6", "c7"));

      // Paridade: pertencer ao filtro no SQL == `summarizeDelivery` sobre as linhas lidas por SQL (superusuário).
      const rows = await q<any>(
        `SELECT id::text, notification_id::text AS "notificationId", sequence::int AS sequence, sent_at AS "sentAt", returned_at AS "returnedAt",
                result, voided_at AS "voidedAt"
           FROM process_notification_dispatches WHERE tenant_id=$1::uuid`,
        o.tenant,
      );
      const all = await trail(o, "pageSize=100");
      assert.equal(all.total, 8);
      assert.deepEqual(idsOf(all), Object.values(ids).sort());
      for (const [key, id] of Object.entries(ids)) {
        const summary = summarizeDelivery(
          rows
            .filter((row) => row.notificationId === id)
            .map((row) => ({ ...row, returnedAt: row.returnedAt ?? undefined, result: row.result ?? undefined, voidedAt: row.voidedAt ?? undefined })),
        );
        assert.equal(idsOf(awaiting).includes(id), matchesDeliveryFilter(summary, "awaiting_return"), `paridade awaiting_return em ${key}`);
        assert.equal(idsOf(undelivered).includes(id), matchesDeliveryFilter(summary, "returned_undelivered"), `paridade returned_undelivered em ${key}`);
        const item = all.items.find((entry) => entry.id === id)!;
        assert.equal(item.delivery.openDispatches, summary.openDispatches, `openDispatches de ${key}`);
        assert.equal(item.delivery.returnedUndelivered, summary.returnedUndelivered, `returnedUndelivered de ${key}`);
        assert.equal(item.delivery.dispatchCount, summary.dispatchCount, `dispatchCount de ${key}`);
      }
      assert.equal(all.items.find((item) => item.id === ids.c1)?.issueNote, "Observacao sintetica da emissao", "issueNote no item da trilha");
      assert.equal(all.items.find((item) => item.id === ids.c2)?.issueNote ?? null, null);
      assert.equal(all.items.find((item) => item.id === ids.c5)?.delivery.lastResult, "DELIVERED", "o envio anulado não é o último");
      assert.equal(all.items.find((item) => item.id === ids.c7)?.delivery.lastResult, "REFUSED", "o último é o de maior sent_at");
    }

    // Nada de B aparece nem é contado em A (e vice-versa): os conjuntos são disjuntos e os totais acima já são só os da organização.
    const allA = idsOf(await trail(a, "pageSize=100"));
    assert.equal(allA.some((id) => Object.values(idsB).includes(id)), false);
    assert.equal((await trail(a, "plate=TDB0006&delivery=returned_undelivered")).total, 0, "placa de B não acha nada em A");
    assert.deepEqual((await trail(a, "plate=TDB0006")).deliveryCounts, { awaitingReturn: 0, returnedUndelivered: 0 });

    const invalid = await call("GET", "/impound-notifications?delivery=talvez", a.headers);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.reason, "invalid_delivery_filter");
  });

  // ── E4.11 passo 4 — F9 (`addressIsCurrent` na leitura) e F10 (anular duas vezes → 409) no Postgres ───────
  test("T-D18 endereço corrigido (Postgres, pela rota): depois da correção do cadastro, GET …/dispatches dá addressIsCurrent falso no nº 1 e verdadeiro no nº 2; a carta do nº 1 (com as duas chaves) devolve o logradouro antigo", async () => {
    const a = await seedLetter("8", "30040080");
    const headers = letterHeaders(a, true);
    const root = `/impound-processes/${a.process}/notifications/${a.notification}`;
    const list = async () => {
      const reply = await call("GET", `${root}/dispatches`, headers);
      assert.equal(reply.status, 200, JSON.stringify(reply.json));
      const items = (reply.json?.items ?? reply.json?.data?.items ?? reply.json?.data ?? []) as Array<{ sequence: number; recipient: { addressIsCurrent: boolean; hasAddress: boolean } }>;
      return items.map((item) => [item.sequence, item.recipient.hasAddress, item.recipient.addressIsCurrent]).sort();
    };
    const first = await call("POST", `${root}/dispatches`, headers, { channel: "POSTAL", recipient_role_id: a.owner.role, sent_at: new Date(Date.now() - 3 * 86_400_000).toISOString() });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const firstId = (first.json?.data?.id ?? first.json?.id) as string;
    assert.deepEqual(await list(), [[1, true, true]], "antes da correção, o endereço do envio nº 1 é o vigente");

    // A correção do cadastro, pelo serviço por trás do PATCH de pessoas, sob o papel sem bypass.
    await new PartyService(new RlsPrismaPartyRepository(appRole().client)).update(
      { tenantId: a.tenant, userId: a.user, roles: ["tenant_admin"], permissions: ["parties:update"] } as any,
      a.owner.party,
      { contacts: [{ kind: "ADDRESS", source: "test", street: "Rua Corrigida 8", city: "Cidade X", state: "SP" }] },
    );
    const contacts = await q(
      `SELECT street, is_current FROM party_contacts WHERE party_id=$1::uuid AND kind='ADDRESS' ORDER BY street`,
      a.owner.party,
    );
    assert.deepEqual(contacts, [
      { street: "Rua Antiga 8", is_current: false },
      { street: "Rua Corrigida 8", is_current: true },
      { street: "Rua Vigente 8", is_current: false },
    ]);
    assert.deepEqual(await list(), [[1, true, false]], "depois da correção, o nº 1 aponta um endereço que deixou de ser o vigente");

    const returned = await call("POST", `${root}/dispatches/${firstId}/return`, headers, { returned_at: new Date(Date.now() - 86_400_000).toISOString(), result: "WRONG_ADDRESS" });
    assert.equal(returned.status, 200, JSON.stringify(returned.json));
    const second = await call("POST", `${root}/dispatches`, headers, { channel: "POSTAL", recipient_role_id: a.owner.role });
    assert.equal(second.status, 201, JSON.stringify(second.json));
    assert.deepEqual(await list(), [
      [1, true, false],
      [2, true, true],
    ]);
    const [stored] = await q(
      `SELECT c.street FROM process_notification_dispatches d JOIN party_contacts c ON c.id = d.recipient_contact_id WHERE d.notification_id=$1::uuid AND d.sequence=2`,
      a.notification,
    );
    assert.equal(stored.street, "Rua Corrigida 8", "o envio nº 2 aponta o endereço novo");

    const letter = await call("POST", `${root}/letter`, headers, { dispatch_id: firstId });
    assert.equal(letter.status, 200, JSON.stringify(letter.json));
    assert.equal(letter.json.data.restricted, false);
    assert.equal(letter.json.data.recipient.address.street, "Rua Vigente 8", "a carta do envio nº 1 continua com o logradouro usado naquele envio");
    assert.equal(JSON.stringify(letter.json).includes("Rua Corrigida 8"), false);
  });

  test("T-D9 envio anulado (Postgres, papel sem bypass): recordReturn → 409 dispatch_voided e a linha fica sem retorno; anular duas vezes → 409 dispatch_voided; inexistente → 404", async () => {
    const o = await chainOrg("td9");
    const n = await notification(o, "ISSUED");
    const repo = new RlsPrismaNotificationDispatchRepository(appRole().client);
    const id = await dispatchRow(o, n, 1, { party: o.party, contact: o.contact });
    const snapshot = async () =>
      (
        await q(
          `SELECT returned_at IS NULL AS open, result, voided_at IS NOT NULL AS voided, void_reason, voided_by::text AS by FROM process_notification_dispatches WHERE id=$1::uuid`,
          id,
        )
      )[0];
    const voided = await repo.void(o.tenant, o.process, n, id, "Registro lancado na notificacao errada", o.user);
    assert.ok(voided.voidedAt);
    const afterVoid = await snapshot();
    assert.deepEqual(afterVoid, { open: true, result: null, voided: true, void_reason: "Registro lancado na notificacao errada", by: o.user });
    const chained = await chain(o);

    await assert.rejects(
      () => repo.recordReturn(o.tenant, o.process, n, id, new Date(), "DELIVERED", undefined, o.user),
      (error: any) => error.statusCode === 409 && error.reason === "dispatch_voided",
      "retorno em envio anulado",
    );
    await assert.rejects(
      () => repo.void(o.tenant, o.process, n, id, "De novo", o.user),
      (error: any) => error.statusCode === 409 && error.reason === "dispatch_voided",
      "anular duas vezes é 409, não 404 (F10)",
    );
    await assert.rejects(
      () => repo.void(o.tenant, o.process, n, randomUUID(), "Nao existe", o.user),
      (error: any) => error.statusCode === 404 && error.reason === "dispatch_not_found",
    );
    assert.deepEqual(await snapshot(), afterVoid, "a linha anulada não recebe retorno nem muda de motivo");
    assert.deepEqual(await chain(o), chained, "as recusas não gravam evento nem movem a cabeça");
  });

  // ---- E4.11 passo 5: os casos restantes do banco. Todos sob o papel sem bypass, com o GUC da organização. ----
  const asTenant = <T>(tenant: string, work: Parameters<typeof withTenantRls<T>>[2]) => withTenantRls<T>(appRole().client, tenant, work);

  // Texto do erro do banco (código do Prisma, mensagem e meta), para afirmar SQLSTATE e nome de restrição.
  async function failure(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
    } catch (error: any) {
      let meta = "";
      try {
        meta = JSON.stringify(error?.meta ?? {});
      } catch {
        meta = "";
      }
      return `${error?.code ?? ""} ${error?.message ?? ""} ${meta}`;
    }
    return "";
  }

  const RAW_DISPATCH = `INSERT INTO process_notification_dispatches
       (tenant_id, process_id, notification_id, sequence, channel, recipient_party_id, recipient_role, recipient_contact_id, sent_at)
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::int,'POSTAL',$5::uuid,$6,$7::uuid,$8::timestamptz)`;

  test("T-D2 FK de três colunas: INSERT direto com contato de OUTRA pessoa → 23503; com o contato da própria pessoa, passa", async () => {
    const o = await seed("td2");
    const n = await notification(o, "ISSUED");
    const [other] = await q(
      `INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, city, state, is_current) VALUES ($1::uuid,$2::uuid,'ADDRESS','test','Rua Sintetica Dois','Cidade X','SP',true) RETURNING id::text`,
      o.tenant,
      o.party2,
    );
    const sentAt = new Date(Date.now() - 86_400_000);
    const refused = await failure(() => asTenant(o.tenant, (tx) => tx.$executeRawUnsafe(RAW_DISPATCH, o.tenant, o.process, n, 1, o.party, "OWNER", other.id, sentAt)));
    assert.match(refused, /23503|foreign key|P2003/i, `contato de outra pessoa é recusado pela FK, veio: ${refused.slice(0, 300)}`);
    assert.match(refused, /process_notification_dispatches_contact_fkey|recipient_contact|foreign key/i);
    const [none] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
    assert.equal(none.n, 0);
    // Controle: o contato da própria pessoa passa (a recusa acima não vem de outra coluna).
    await asTenant(o.tenant, (tx) => tx.$executeRawUnsafe(RAW_DISPATCH, o.tenant, o.process, n, 1, o.party, "OWNER", o.contact, sentAt));
    const [one] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
    assert.equal(one.n, 1);
  });

  test("T-D3 RLS forçada: com o GUC da organização A, SELECT não vê os envios de B e INSERT com tenant_id de B é recusado; com o GUC de B, vê", async () => {
    const a = await seed("td3a");
    const b = await seed("td3b");
    const na = await notification(a, "ISSUED");
    const nb = await notification(b, "ISSUED");
    const ida = await dispatchRow(a, na, 1, { party: a.party });
    const idb = await dispatchRow(b, nb, 1, { party: b.party });
    const [catalog] = await q(`SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE oid = 'process_notification_dispatches'::regclass`);
    assert.deepEqual(catalog, { rls: true, force: true }, "a tabela tem RLS ligada e FORÇADA");
    const seen = (tenant: string) =>
      asTenant(tenant, (tx) => tx.$queryRawUnsafe(`SELECT id::text AS id FROM process_notification_dispatches WHERE id IN ($1::uuid,$2::uuid) ORDER BY id`, ida, idb)) as Promise<
        Array<{ id: string }>
      >;
    assert.deepEqual(
      (await seen(a.tenant)).map((row) => row.id),
      [ida],
      "com o GUC de A, só o envio de A",
    );
    assert.deepEqual(
      (await seen(b.tenant)).map((row) => row.id),
      [idb],
      "controle: com o GUC de B, o envio de B aparece",
    );
    const [foreign] = (await asTenant(a.tenant, (tx) =>
      tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE tenant_id=$1::uuid`, b.tenant),
    )) as Array<{ n: number }>;
    assert.equal(foreign.n, 0);
    const refused = await failure(() =>
      asTenant(a.tenant, (tx) => tx.$executeRawUnsafe(RAW_DISPATCH, b.tenant, b.process, nb, 2, null, null, null, new Date(Date.now() - 3_600_000))),
    );
    assert.match(refused, /42501|row-level security/i, `INSERT com tenant_id de B sob o GUC de A é recusado, veio: ${refused.slice(0, 300)}`);
    const [count] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, nb);
    assert.equal(count.n, 1, "nenhuma linha nova em B");
    // Sem GUC nenhum, o papel sem bypass não lê linha nenhuma: a política falha fechada (erro) ou devolve zero.
    let bare: number | "erro" = "erro";
    try {
      const rows = (await appRole().client.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM process_notification_dispatches WHERE id IN ($1::uuid,$2::uuid)`,
        ida,
        idb,
      )) as Array<{ n: number }>;
      bare = rows[0].n;
    } catch {
      bare = "erro";
    }
    assert.ok(bare === "erro" || bare === 0, `sem GUC, nada é lido (veio ${bare})`);
  });

  test("T-D4 corrida pela rota: dois POST dispatches para a mesma pessoa, soltos juntos por barreira → um 201, um 409 dispatch_open e uma linha só", { timeout: 120_000 }, async () => {
    const o = await seed("td4");
    const n = await notification(o, "ISSUED");
    const url = new URL(roleUrl);
    url.searchParams.set("application_name", "m0805-td4-t0");
    const t0Client = createPrismaClient(url.toString());
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let t0: Promise<unknown> | undefined;
    let posts: Promise<Array<Awaited<ReturnType<typeof call>>>> | undefined;
    try {
      // T0 (papel sem bypass, GUC da organização) segura a trava do processo: os dois POST param no FOR UPDATE.
      const holding = new Promise<number>((resolve, reject) => {
        t0 = t0Client
          .$transaction(
            async (tx) => {
              await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant_id', $1, true)`, o.tenant);
              await tx.$queryRawUnsafe(`SELECT id FROM impound_processes WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE`, o.tenant, o.process);
              const [me] = (await tx.$queryRawUnsafe(`SELECT pg_backend_pid()::int AS pid`)) as Array<{ pid: number }>;
              resolve(me.pid);
              await gate;
            },
            { timeout: 90_000, maxWait: 30_000 },
          )
          .catch((error) => {
            reject(error);
            throw error;
          });
      });
      const t0Pid = await holding;
      let settled = 0;
      const post = () =>
        call("POST", `/impound-processes/${o.process}/notifications/${n}/dispatches`, o.headers, {
          channel: "POSTAL",
          recipient_role_id: o.role,
          recipient_contact_id: o.contact,
        }).finally(() => {
          settled += 1;
        });
      posts = Promise.all([post(), post()]);
      // Barreira: consulta repetida (nunca o relógio como prova), com teto de 30 s — os DOIS pedidos parados em T0.
      const deadline = Date.now() + 30_000;
      for (;;) {
        // Parado em T0 diretamente, ou atrás de quem está parado em T0 (a fila da trava da linha do processo).
        const [blocked] = await q<{ n: number }>(
          `WITH direct AS (SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid)))
           SELECT count(*)::int AS n FROM pg_stat_activity a
            WHERE $1::int = ANY(pg_blocking_pids(a.pid)) OR pg_blocking_pids(a.pid) && ARRAY(SELECT pid FROM direct)`,
          t0Pid,
        );
        if (blocked.n >= 2) break;
        if (settled > 0) assert.fail("um POST terminou sem esperar a trava do processo");
        if (Date.now() > deadline) assert.fail(`barreira não apareceu em 30 s (parados: ${blocked.n})`);
      }
      const [early] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
      assert.equal(early.n, 0, "nenhum dos dois gravou antes de a trava soltar");
      release();
      await t0;
      const results = await posts;
      assert.deepEqual(results.map((result) => result.status).sort(), [201, 409], `um 201 e um 409, veio: ${JSON.stringify(results.map((r) => [r.status, r.reason]))}`);
      assert.equal(results.find((result) => result.status === 409)?.reason, "dispatch_open");
      const rows = await q(`SELECT sequence FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
      assert.deepEqual(rows, [{ sequence: 1 }], "uma linha só");
    } finally {
      release();
      await t0?.catch(() => undefined);
      await posts?.catch(() => undefined);
      await t0Client.$disconnect();
    }
  });

  test("T-D5 CHECK do dia de São Paulo: retorno no dia anterior → 23514; no mesmo dia, inclusive com hora ANTERIOR à do envio, é aceito", async () => {
    const o = await seed("td5");
    const n = await notification(o, "ISSUED");
    // Enviado em 10/11 às 12:00 de São Paulo (15:00 UTC).
    const sentAt = new Date("2026-11-10T15:00:00.000Z");
    const id = await dispatchRow(o, n, 1, { party: o.party, sentAt });
    const giveBack = (returnedAt: string) =>
      asTenant(o.tenant, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE process_notification_dispatches SET returned_at=$1::timestamptz, result='DELIVERED', returned_by=$2::uuid WHERE tenant_id=$3::uuid AND id=$4::uuid`,
          new Date(returnedAt),
          o.user,
          o.tenant,
          id,
        ),
      );
    // 10/11 às 02:00 UTC é 09/11 às 23:00 em São Paulo: dia anterior.
    const refused = await failure(() => giveBack("2026-11-10T02:00:00.000Z"));
    assert.match(refused, /23514|check constraint/i, `retorno no dia anterior de São Paulo é recusado, veio: ${refused.slice(0, 300)}`);
    assert.match(refused, /process_notification_dispatches_return_chk/);
    const [open] = await q(`SELECT returned_at IS NULL AS open FROM process_notification_dispatches WHERE id=$1::uuid`, id);
    assert.equal(open.open, true);
    // 10/11 às 04:00 UTC é 10/11 à 01:00 em São Paulo: MESMO dia, com hora anterior à do envio.
    assert.equal(await giveBack("2026-11-10T04:00:00.000Z"), 1, "mesmo dia de São Paulo, hora anterior à do envio: aceito");
    const [row] = await q(`SELECT returned_at < sent_at AS earlier, result FROM process_notification_dispatches WHERE id=$1::uuid`, id);
    assert.deepEqual(row, { earlier: true, result: "DELIVERED" });
  });

  test("T-D7 censo: node scripts/gen-tenant-tables.mjs --check verde no banco migrado, com a tabela dos envios entre as tabelas forçadas", async () => {
    const [forced] = await q(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE c.oid = 'process_notification_dispatches'::regclass AND c.relforcerowsecurity AND a.attname = 'tenant_id' AND a.attnotnull`,
    );
    assert.equal(forced.n, 1, "a tabela nova entra no universo do censo (RLS forçada e tenant_id NOT NULL)");
    let output = "";
    try {
      output = execFileSync(process.execPath, [path.join(ROOT, "scripts", "gen-tenant-tables.mjs"), "--check"], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: targetUrl },
        stdio: "pipe",
        encoding: "utf8",
      });
    } catch (error: any) {
      assert.fail(`o censo divergiu: ${String(error?.stderr ?? error?.message ?? error).slice(0, 600)}`);
    }
    assert.match(output, /gen-tenant-tables: \d+ tabelas aprovadas, catálogo idêntico/);
  });

  test("T-D8 retorno uma vez só (Prisma): recordReturn com D1/ABSENT passa; o 2º com D2/DELIVERED → 409 return_already_registered; o banco guarda D1/ABSENT", async () => {
    const o = await seed("td8");
    const n = await notification(o, "ISSUED");
    const id = await dispatchRow(o, n, 1, { party: o.party, sentAt: new Date("2026-11-01T15:00:00.000Z") });
    const repo = new RlsPrismaNotificationDispatchRepository(appRole().client);
    const d1 = new Date("2026-11-03T15:00:00.000Z");
    const d2 = new Date("2026-11-05T15:00:00.000Z");
    const first = await repo.recordReturn(o.tenant, o.process, n, id, d1, "ABSENT", undefined, o.user);
    assert.equal(first.result, "ABSENT");
    await assert.rejects(
      () => repo.recordReturn(o.tenant, o.process, n, id, d2, "DELIVERED", undefined, o.user),
      (error: any) => error.statusCode === 409 && error.reason === "return_already_registered",
    );
    const [row] = await q(`SELECT returned_at, result FROM process_notification_dispatches WHERE id=$1::uuid`, id);
    assert.equal(new Date(row.returned_at).toISOString(), d1.toISOString());
    assert.equal(row.result, "ABSENT");
  });

  test("T-D10 filtro de organização na consulta, sem depender do RLS: com o GUC de B, find/recordReturn/void chamados com a organização A não veem nem alteram a linha de B; com B, sim", async () => {
    const a = await seed("td10a");
    const b = await seed("td10b");
    const nb = await notification(b, "ISSUED");
    const idb = await dispatchRow(b, nb, 1, { party: b.party, sentAt: new Date("2026-11-01T15:00:00.000Z") });
    const inB = <T>(work: (repo: PrismaNotificationDispatchRepository) => Promise<T>) => asTenant(b.tenant, (tx) => work(new PrismaNotificationDispatchRepository(tx)));
    const snapshot = async () =>
      (await q(`SELECT returned_at IS NULL AS open, result, voided_at IS NULL AS live, void_reason FROM process_notification_dispatches WHERE id=$1::uuid`, idb))[0];
    const untouched = { open: true, result: null, live: true, void_reason: null };
    const returnedAt = new Date("2026-11-03T15:00:00.000Z");
    const notFound = (error: any) => error?.statusCode === 404;

    // find — controle: nessa transação o RLS DEIXA ver a linha de B.
    assert.equal((await inB((repo) => repo.find(b.tenant, b.process, nb, idb)))?.id, idb, "controle: com a organização B, a linha aparece");
    assert.equal(await inB((repo) => repo.find(a.tenant, b.process, nb, idb)), undefined, "chamado com a organização A, não devolve a linha de B");

    // recordReturn — pelo método inteiro e pelo UPDATE (applyReturn), sempre com o GUC de B.
    await assert.rejects(() => inB((repo) => repo.recordReturn(a.tenant, b.process, nb, idb, returnedAt, "DELIVERED", undefined, a.user)), notFound);
    await assert.rejects(
      () => inB((repo) => repo.applyReturn(a.tenant, b.process, nb, idb, returnedAt, "DELIVERED", undefined, a.user)),
      (error: any) => error?.statusCode === 404 && error?.reason === "dispatch_not_found",
    );
    assert.deepEqual(await snapshot(), untouched, "o retorno pedido em nome de A não altera a linha de B");

    // void — idem.
    await assert.rejects(() => inB((repo) => repo.void(a.tenant, b.process, nb, idb, "Anulacao indevida", a.user)), notFound);
    await assert.rejects(
      () => inB((repo) => repo.applyVoid(a.tenant, b.process, nb, idb, "Anulacao indevida", a.user)),
      (error: any) => error?.statusCode === 404 && error?.reason === "dispatch_not_found",
    );
    assert.deepEqual(await snapshot(), untouched, "a anulação pedida em nome de A não altera a linha de B");

    // Controles: com a organização B, as mesmas chamadas alteram a linha (o RLS não as impedia).
    assert.equal((await inB((repo) => repo.recordReturn(b.tenant, b.process, nb, idb, returnedAt, "DELIVERED", undefined, b.user))).result, "DELIVERED");
    assert.ok((await inB((repo) => repo.void(b.tenant, b.process, nb, idb, "Anulacao do cenario sintetico", b.user))).voidedAt);
    assert.deepEqual(await snapshot(), { open: false, result: "DELIVERED", live: false, void_reason: "Anulacao do cenario sintetico" });
  });

  test("T-D13 vínculo da reapresentação pelo due_at (Postgres, serviço sobre os repositórios Prisma): notificação de OUTRO vencimento não marca a obrigação; a do mesmo vencimento marca", async () => {
    const o = await seed("td13");
    const day = 86_400_000;
    const now = new Date();
    const dueAt = new Date(now.getTime() - 4 * day);
    const otherDue = new Date(now.getTime() - 34 * day);
    const [source] = await q(`SELECT profile_id::text AS profile, yard_id::text AS yard FROM impound_processes WHERE id=$1::uuid`, o.process);
    const [second] = await q(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'TDT0013','Autoridade Sintética',true,'Placa legível','ACTIVE_CUSTODY',now(),0,NULL) RETURNING id::text`,
      o.tenant,
      source.profile,
      source.yard,
    );
    const obligation = async (processId: string) => {
      const [release] = await q(
        `INSERT INTO impound_releases (tenant_id, process_id, kind, status) VALUES ($1::uuid,$2::uuid,'STANDARD','IN_PROGRESS') RETURNING id::text`,
        o.tenant,
        processId,
      );
      const [row] = await q(
        `INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::timestamptz) RETURNING id::text`,
        o.tenant,
        processId,
        release.id,
        dueAt,
      );
      return row.id as string;
    };
    const mismatched = { process: o.process, presentation: await obligation(o.process) };
    const matched = { process: second.id as string, presentation: await obligation(second.id as string) };

    await db.$executeRawUnsafe(
      "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)",
      o.tenant, o.user, source.yard,
    );
    const client = appRole().client;
    const notifications = prismaService(client);
    const service = new PresentationService(
      new RlsPrismaPresentationRepository(client),
      notifications,
      new RlsPrismaImpoundRepository(client),
      new RlsUserAccessScopeRepository(client),
    );
    // No processo 1 a notificação de reapresentação vencida é de OUTRO vencimento; no processo 2, do MESMO.
    assert.ok(await notifications.markRepairPresentationOverdue(o.tenant, mismatched.process, otherDue, new Date(otherDue.getTime() + day)));
    assert.ok(await notifications.markRepairPresentationOverdue(o.tenant, matched.process, dueAt, new Date(dueAt.getTime() + day)));
    const stored = await q<{ process_id: string; due_at: Date; status: string }>(
      `SELECT process_id::text, due_at, status FROM process_notifications WHERE tenant_id=$1::uuid AND kind='REPAIR_PRESENTATION_OVERDUE' ORDER BY due_at`,
      o.tenant,
    );
    assert.deepEqual(
      stored.map((row) => [row.process_id, new Date(row.due_at).toISOString(), row.status]),
      [
        [mismatched.process, otherDue.toISOString(), "DUE"],
        [matched.process, dueAt.toISOString(), "DUE"],
      ],
      "controle: as duas notificações existem, cada uma com o seu vencimento",
    );

    const actor = { tenantId: o.tenant, userId: o.user, roles: ["manager"], permissions: ["impound:read", "impound:notify"] } as unknown as Parameters<PresentationService["list"]>[0];
    const all = await service.list(actor, {}, now);
    const of = (presentationId: string) => all.items.find((item) => item.presentation.id === presentationId);
    assert.ok(of(mismatched.presentation) && of(matched.presentation), "controle: as duas obrigações aparecem na lista");
    assert.equal(of(mismatched.presentation)?.notification, undefined, "outro vencimento: a obrigação não aparece notificada");
    assert.equal(of(matched.presentation)?.notification?.status, "DUE", "mesmo vencimento: a obrigação traz a notificação");
  });

  test("T-D17 sequência do envio: INSERT cru com sequence 0 e -1 → 23514 com process_notification_dispatches_sequence_chk no erro; com 1, passa", async () => {
    const o = await seed("td17");
    const n = await notification(o, "ISSUED");
    const sentAt = new Date(Date.now() - 86_400_000);
    for (const sequence of [0, -1]) {
      const refused = await failure(() => asTenant(o.tenant, (tx) => tx.$executeRawUnsafe(RAW_DISPATCH, o.tenant, o.process, n, sequence, null, null, null, sentAt)));
      assert.match(refused, /23514|check constraint/i, `sequence = ${sequence} é recusada, veio: ${refused.slice(0, 300)}`);
      assert.match(refused, /process_notification_dispatches_sequence_chk/, `o erro nomeia a restrição (sequence = ${sequence})`);
    }
    const [none] = await q(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
    assert.equal(none.n, 0);
    assert.equal(await asTenant(o.tenant, (tx) => tx.$executeRawUnsafe(RAW_DISPATCH, o.tenant, o.process, n, 1, null, null, null, sentAt)), 1);
    const rows = await q(`SELECT sequence FROM process_notification_dispatches WHERE notification_id=$1::uuid`, n);
    assert.deepEqual(rows, [{ sequence: 1 }]);
  });

  test("T-E421-Q1 (db) documento, telefone e sede do tenant do ator pela rota sob RLS; log com classe e propósito, sem valores; restrito sem PII; outra organização 404", async () => {
    const a = await seedLetter("1", "30040050");
    const b = await seedLetter("2", "30040060");
    const toBuyer = await dispatchTo(a, a.buyer.role, a.buyer.contact);
    const path = `/impound-processes/${a.process}/notifications/${a.notification}/letter`;
    const full = await call("POST", path, letterHeaders(a, true), { dispatch_id: toBuyer });
    assert.equal(full.status, 200, JSON.stringify(full.json));
    const data = full.json.data;
    assert.equal(data.recipient.name, "Dona Banco 1");
    assert.equal(data.recipient.documentType, "CPF");
    assert.equal(data.recipient.documentNumber, fmt(a.owner.cpf));
    assert.equal(data.recipient.phone, "(00) 90000-1001");
    assert.deepEqual(data.issuer.footer, {
      address: "Rua Sede 1, 9 - Cidade Sede 1-PR",
      phone: "(00) 3000-0001",
      email: "sede1@exemplo.test",
    });
    assert.equal(data.issuer.branchCity, "Cidade Filial 1");
    assert.equal(data.issuer.organizationName, "Filial 1");
    const text = JSON.stringify(data);
    for (const leaked of [a.tenant, a.owner.party, a.buyer.party, "Sede 2", "Banco 2", b.owner.cpf]) assert.equal(text.includes(leaked), false, `sem ${leaked}`);
    const logs = await accessLogs(a);
    assert.deepEqual(
      new Set(logs.map((row) => `${row.party_id}|${row.actor_id}|${row.field_class}|${row.purpose}`)),
      new Set([a.owner.party, a.buyer.party].map((party) => `${party}|${a.user}|NOTIFICATION_LETTER_PERSONAL|print_notification_letter`)),
    );
    const [cols] = await q<{ cols: string }>(
      `SELECT string_agg(column_name, ',' ORDER BY column_name) AS cols FROM information_schema.columns WHERE table_name='party_data_access_logs'`,
    );
    assert.equal(cols.cols, "accessed_at,actor_id,field_class,id,legal_basis,party_id,purpose,retention_until,tenant_id", "o log não tem coluna de valor");
    // Modo restrito: motivo presente, nenhuma pessoa aberta nem auditada.
    const restricted = await call("POST", path, letterHeaders(a, false), { dispatch_id: toBuyer });
    assert.equal(restricted.status, 200);
    assert.equal(restricted.json.data.restrictedReason, "personal_data_permission_required");
    assert.equal(restricted.json.data.buyer, null);
    for (const leaked of ["Dona Banco", "Comprador Banco", a.owner.cpf, fmt(a.owner.cpf), "90000-1001"])
      assert.equal(JSON.stringify(restricted.json).includes(leaked), false, `restrito sem ${leaked}`);
    assert.equal((await accessLogs(a)).length, logs.length, "restrito não grava acesso");
    // Ator da organização B no processo da A: 404 indistinguível, nos dois modos, sem log.
    for (const personal of [true, false]) {
      const cross = await call("POST", path, letterHeaders(b, personal), { dispatch_id: toBuyer });
      assert.equal(cross.status, 404);
      assert.equal(JSON.stringify(cross.json).includes("Banco"), false);
    }
    assert.equal((await accessLogs(b)).length, 0);
  });

  test("T-E421-Q2 (db) envio ao comprador preserva proprietário p.1 (endereço vigente) e comprador p.2 sem Fone; envio a condutor mantém a carta", async () => {
    const a = await seedLetter("3", "30040070");
    const path = `/impound-processes/${a.process}/notifications/${a.notification}/letter`;
    const toBuyer = await dispatchTo(a, a.buyer.role, a.buyer.contact);
    const viaBuyer = await call("POST", path, letterHeaders(a, true), { dispatch_id: toBuyer });
    assert.equal(viaBuyer.status, 200, JSON.stringify(viaBuyer.json));
    assert.equal(viaBuyer.json.data.recipient.name, "Dona Banco 3", "p.1 do proprietário");
    assert.equal(viaBuyer.json.data.recipient.address.street, "Rua Vigente 3", "endereço vigente do proprietário, não o antigo");
    assert.equal(viaBuyer.json.data.buyer.name, "Comprador Banco 3");
    assert.equal(viaBuyer.json.data.buyer.address.street, "Rua Comprador 3", "contato do envio na página da destinatária");
    assert.equal(viaBuyer.json.data.buyer.documentNumber, fmt(a.buyer.cpf));
    assert.deepEqual(Object.keys(viaBuyer.json.data.buyer).sort(), ["address", "documentNumber", "documentType", "name", "roleLabel"], "comprador sem Fone");
    assert.equal(JSON.stringify(viaBuyer.json).includes("90000-2003"), false);
    const toDriver = await dispatchTo(a, a.driver.role, a.driver.contact);
    const before = (await accessLogs(a)).length;
    const viaDriver = await call("POST", path, letterHeaders(a, true), { dispatch_id: toDriver });
    assert.equal(viaDriver.status, 200);
    assert.equal(viaDriver.json.data.recipient.name, "Dona Banco 3", "envio ao condutor mantém a carta do proprietário");
    assert.equal(viaDriver.json.data.recipient.address.street, "Rua Vigente 3");
    assert.equal(viaDriver.json.data.buyer.name, "Comprador Banco 3");
    assert.equal(JSON.stringify(viaDriver.json).includes("Condutor Banco"), false);
    const newLogs = (await accessLogs(a)).slice(before);
    assert.deepEqual(new Set(newLogs.map((row) => row.party_id)), new Set([a.owner.party, a.buyer.party]), "auditoria recai no proprietário e no comprador");
    const [d] = await q(`SELECT recipient_party_id::text AS party, recipient_contact_id::text AS contact FROM process_notification_dispatches WHERE id=$1::uuid`, toDriver);
    assert.deepEqual(d, { party: a.driver.party, contact: a.driver.contact }, "o envio registra a destinatária e o envelope");
    // Comprador encerrado: uma página só.
    await q(`UPDATE process_party_roles SET ended_at=now() WHERE id=$1::uuid`, a.buyer.role);
    const ended = await call("POST", path, letterHeaders(a, true), { dispatch_id: toDriver });
    assert.equal(ended.status, 200);
    assert.equal(ended.json.data.buyer, null);
  });
}

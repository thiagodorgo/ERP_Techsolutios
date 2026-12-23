// B-LEG-M05-06 F1 — "Registrar notificação realizada" (register-performed) contra PostgreSQL real, pelo serviço
// Prisma de produção, SOB um papel de runtime NOSUPERUSER NOBYPASSRLS (o superusuário ignora o RLS forçado e
// mascararia o isolamento). Base própria (template0 + `migrate deploy`), descartável. Nada da base viva 5432/6379.
//
// Cobre, no banco: T-01 (cria ISSUED com fato/registro/ator + evento persistido = leitura T-12), T-02 (o repositório
// recusa kind != OWNER_INITIAL), T-03 (coerência temporal/entered_at/prazo fail-closed), T-04 (matriz de prova por
// canal), T-05 (sweep posterior não duplica), T-07 (elegibilidade satisfeita mais cedo, enteredAt intacto — M-03),
// T-08 (erro no meio da tx desfaz tudo — GRAVE #738), T-09 (replay ⇒ 409 sem 2ª linha/envio/evento), T-11 (RLS isola
// dois tenants), T-16 (escopo privado recusa; frozen/JUDICIAL_HOLD registram o fato), T-18 (isolamento por pátio —
// M-13/M-14), T-20 (índice parcial único — comportamental + textual, M-11).
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { isOwnerInitialSatisfied } from "../src/modules/auction/auction.eligibility.js";
import type { NotificationActorContext, ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MS_PER_DAY = 86_400_000;

if (!connectionString) {
  test("B-LEG-M05-06 F1 (-db) exige DATABASE_URL", {
    skip: "Defina DATABASE_URL (Postgres próprio) e rode as migrações para executar este teste.",
  });
} else {
  type PrismaClientLike = import("@prisma/client").PrismaClient;

  const base = decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")) || "postgres";
  const dbName = `${base}_m0506f1_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);

  let admin: PrismaClientLike; // superusuário na base inicial (cria/descarta a base descartável)
  let seedDb: PrismaClientLike; // superusuário na base descartável (semeia fixtures, ignora RLS)
  let appPrisma: PrismaClientLike; // singleton do app, conectado como o PAPEL de runtime (sem bypass)
  let targetUrl = "";
  let roleName = "";
  let svc: import("../src/modules/impound/impound.notifications.service.js").NotificationService;
  let runSweep: (now: Date) => Promise<number>;
  let resetSweep: () => void;
  let RlsRepo: typeof import("../src/modules/impound/impound.notifications-prisma.repository.js").RlsPrismaNotificationRepository;

  before(async () => {
    admin = createPrismaClient(connectionString);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
    const u = new URL(connectionString);
    u.pathname = `/${dbName}`;
    targetUrl = u.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: targetUrl }, stdio: "pipe" });

    seedDb = createPrismaClient(targetUrl);

    // Papel de runtime NOSUPERUSER NOBYPASSRLS, com senha conhecida (base descartável; o papel é removido no after).
    roleName = `m0506f1_rt_${Date.now()}_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const rolePw = `pw_${randomUUID().replaceAll("-", "")}`;
    // Papel de cluster (pg_authid): a criação/destruição dele serializa com as demais suítes -db no advisory lock
    // da base compartilhada (a trava é por base). As concessões abaixo são ACL da base descartável, fora da trava.
    await withRoleCatalogLock(admin, async (tx) => {
      await tx.$executeRawUnsafe(`CREATE ROLE "${roleName}" LOGIN PASSWORD '${rolePw}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    });
    await seedDb.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
    await seedDb.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`);
    await seedDb.$executeRawUnsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${roleName}"`);
    const roleUrlObj = new URL(targetUrl);
    roleUrlObj.username = roleName;
    roleUrlObj.password = rolePw;

    // O singleton do app lê DATABASE_URL no import: aponta para o PAPEL antes de importar.
    process.env.DATABASE_URL = roleUrlObj.toString();
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";

    const prismaModule = await import("../src/database/prisma.js");
    appPrisma = prismaModule.prisma;
    const serviceModule = await import("../src/modules/impound/impound.notifications.service.js");
    svc = await serviceModule.createDefaultNotificationService();
    const sweepModule = await import("../src/modules/impound/impound.notifications.sweep.service.js");
    runSweep = sweepModule.runImpoundNotifyDueScan;
    const runtimeModule = await import("../src/modules/impound/impound.notifications.runtime.js");
    resetSweep = runtimeModule.resetNotificationSweepStatus;
    RlsRepo = (await import("../src/modules/impound/impound.notifications-prisma.repository.js")).RlsPrismaNotificationRepository;

    // Restaura DATABASE_URL para o superusuário (admin/seed continuam na base original/descartável).
    process.env.DATABASE_URL = connectionString;
  });

  after(async () => {
    await appPrisma?.$disconnect();
    await seedDb?.$disconnect();
    if (roleName && admin) {
      try {
        await admin.$executeRawUnsafe(`DROP OWNED BY "${roleName}"`);
      } catch {
        /* o DROP DATABASE abaixo remove os objetos; o papel é global e cai no DROP ROLE */
      }
    }
    if (targetUrl && admin) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    if (roleName && admin) {
      await withRoleCatalogLock(admin, async (tx) => {
        await tx.$executeRawUnsafe(`DROP ROLE IF EXISTS "${roleName}"`);
      });
    }
    await admin?.$disconnect();
  });

  // ── fixtures (semeadas pelo superusuário; o app roda sob o papel) ──────────────────────────────────────────────
  let seq = 0;
  const tag = () => `${Date.now().toString(36)}${(seq++).toString(36)}${randomUUID().slice(0, 4)}`;

  async function createTenant(label: string): Promise<string> {
    const t = await seedDb.tenant.create({ data: { name: `M0506F1 ${label}`, slug: `m0506f1-${label}-${tag()}` } });
    return t.id;
  }
  async function createUser(tenantId: string, label: string): Promise<string> {
    const g = tag();
    const user = await seedDb.user.create({ data: { tenant_id: tenantId, name: `U ${label} ${g}`, email: `u-${label}-${g}@example.test` } });
    return user.id;
  }
  async function createYard(tenantId: string, label: string): Promise<string> {
    const g = tag();
    const branch = await seedDb.branch.create({ data: { tenant_id: tenantId, name: `Filial ${label} ${g}`, code: `BR-${label}-${g}` } });
    const yard = await seedDb.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: `Pátio ${label} ${g}`, address: "Endereço sintético" } });
    return yard.id;
  }
  async function createProfile(tenantId: string, label: string, opts: { scope?: string; ownerDays?: number; edictDay?: number } = {}): Promise<string> {
    const p = await seedDb.jurisdictionProfile.create({
      data: { tenant_id: tenantId, name: `Perfil ${label} ${tag()}`, scope: (opts.scope ?? "PUBLIC_AGREEMENT") as never, owner_notif_days: opts.ownerDays ?? 10, notice_edict_day: opts.edictDay ?? 30 },
    });
    return p.id;
  }
  type ProcOpts = {
    tenantId: string;
    profileId: string;
    yardId?: string | null;
    enteredAt?: Date | null;
    scope?: string;
    ownerDays?: number;
    edictDay?: number;
    status?: string;
    frozenAt?: Date | null;
  };
  async function createProcess(o: ProcOpts): Promise<string> {
    const p = await seedDb.impoundProcess.create({
      data: {
        tenant_id: o.tenantId,
        profile_id: o.profileId,
        yard_id: o.yardId ?? null,
        origin_authority: "Autoridade sintética",
        vehicle_unidentified: true,
        unidentified_reason: "Aguardando vistoria",
        status: (o.status ?? "ACTIVE_CUSTODY") as never,
        entered_at: o.enteredAt === undefined ? new Date(Date.now() - 20 * MS_PER_DAY) : o.enteredAt,
        frozen_at: o.frozenAt ?? null,
        regime_scope: (o.scope ?? "PUBLIC_AGREEMENT") as never,
        regime_owner_notif_days: o.ownerDays ?? 10,
        regime_notice_edict_day: o.edictDay ?? 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H" as never,
        regime_daily_cap: "SIX_MONTHS" as never,
        regime_release_requirements: [],
      },
    });
    return p.id;
  }
  async function grant(tenantId: string, userId: string, creatorId: string, scopeType: string, resource: { yardId?: string } = {}): Promise<void> {
    await seedDb.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid,$2::uuid,$3,$4,$5::uuid,$5::uuid)`,
      tenantId,
      userId,
      scopeType,
      resource.yardId ?? null,
      creatorId,
    );
  }
  function actorOf(tenantId: string, userId: string, permissions: string[] = ["impound:read", "impound:notify"]): NotificationActorContext {
    return { tenantId, userId, roles: ["manager"], permissions };
  }
  async function countNotifications(tenantId: string, processId: string): Promise<number> {
    const rows = await seedDb.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM process_notifications WHERE tenant_id=$1::uuid AND process_id=$2::uuid`, tenantId, processId);
    return rows[0]!.n;
  }
  async function countEvents(tenantId: string, processId: string): Promise<number> {
    const rows = await seedDb.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM custody_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid`, tenantId, processId);
    return rows[0]!.n;
  }
  async function countDispatches(tenantId: string, processId: string): Promise<number> {
    const rows = await seedDb.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM process_notification_dispatches WHERE tenant_id=$1::uuid AND process_id=$2::uuid`, tenantId, processId);
    return rows[0]!.n;
  }
  async function countOutbox(tenantId: string, processId: string): Promise<number> {
    const rows = await seedDb.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM impound_outbox_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid`, tenantId, processId);
    return rows[0]!.n;
  }

  // Um processo organização-inteiro pronto para registrar (enteredAt = now-20d ⇒ marco já vencido, mas o fato é aceito).
  async function orgWideProcess(opts: { scope?: string; ownerDays?: number; enteredAt?: Date | null; status?: string; frozenAt?: Date | null; withYard?: boolean } = {}) {
    const tenantId = await createTenant("ow");
    const userId = await createUser(tenantId, "actor");
    await grant(tenantId, userId, userId, "ORGANIZATION");
    // O perfil guarda prazos VÁLIDOS (CHECK jurisdiction_profiles_positive_deadlines_chk); o regime do PROCESSO é
    // o que loadScheduleContext lê — então ownerDays (inclusive 0, p/ missing_owner_deadline) vai só no processo.
    const profileId = await createProfile(tenantId, "ow", { scope: opts.scope });
    const yardId = opts.withYard === false ? null : await createYard(tenantId, "ow");
    const processId = await createProcess({ tenantId, profileId, yardId, scope: opts.scope, ownerDays: opts.ownerDays, enteredAt: opts.enteredAt, status: opts.status, frozenAt: opts.frozenAt });
    return { tenantId, userId, processId, actor: actorOf(tenantId, userId) };
  }

  async function expectReason(fn: () => Promise<unknown>, statusCode: number, reason: string): Promise<void> {
    await assert.rejects(fn, (error: unknown) => {
      const e = error as { statusCode?: number; reason?: string };
      assert.equal(e.statusCode, statusCode, `statusCode esperado ${statusCode}, veio ${e.statusCode} (reason ${e.reason})`);
      assert.equal(e.reason, reason, `reason esperado ${reason}, veio ${e.reason}`);
      return true;
    });
  }

  // ── posture: o app roda SEM bypass de RLS ────────────────────────────────────────────────────────────────────
  test("setup: o app roda sob papel NOSUPERUSER NOBYPASSRLS", async () => {
    const posture = await appPrisma.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "o papel de runtime é NOSUPERUSER NOBYPASSRLS");
  });

  // ── T-19-db: GET real da lista por processo ────────────────────────────────────────────────────────────────
  test("T-19-db · GET autorizado lista somente as notificações do processo pedido e preserva situação/data", async (t) => {
    process.env.JWT_SECRET = process.env.JWT_SECRET ?? "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "15m";

    const tenantId = await createTenant("t19");
    const userId = await createUser(tenantId, "t19");
    const user = await seedDb.user.findUniqueOrThrow({ where: { id: userId } });
    await seedDb.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
    await grant(tenantId, userId, userId, "ORGANIZATION");

    const roleId = randomUUID();
    await seedDb.$executeRawUnsafe(
      `INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid,$2::uuid,'manager','Gestor T-19','tenant')`,
      roleId,
      tenantId,
    );
    await seedDb.$executeRawUnsafe(
      `INSERT INTO permissions (key, description) VALUES ('impound:read','Leitura T-19') ON CONFLICT (key) DO NOTHING`,
    );
    await seedDb.$executeRawUnsafe(
      `INSERT INTO role_permissions (role_id, permission_id) SELECT $1::uuid,id FROM permissions WHERE key='impound:read'`,
      roleId,
    );
    await seedDb.$executeRawUnsafe(
      `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)`,
      tenantId,
      userId,
      roleId,
    );

    const profileId = await createProfile(tenantId, "t19");
    const yardId = await createYard(tenantId, "t19");
    const requestedProcessId = await createProcess({ tenantId, profileId, yardId });
    const otherProcessId = await createProcess({ tenantId, profileId, yardId });
    const dueAt = new Date("2026-11-20T12:00:00.000Z");
    const issuedAt = new Date("2026-11-21T13:00:00.000Z");
    const createdAt = new Date("2026-12-01T14:00:00.000Z");
    const otherDueAt = new Date("2026-10-10T10:00:00.000Z");
    const [{ id: requestedNotificationId }] = await seedDb.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO process_notifications
         (tenant_id, process_id, kind, status, due_at, issued_at, channel, created_at, updated_at, created_by, updated_by)
       VALUES ($1::uuid,$2::uuid,'OWNER_INITIAL','ISSUED',$3,$4,'POSTAL',$5,$5,$6::uuid,$6::uuid)
       RETURNING id::text`,
      tenantId,
      requestedProcessId,
      dueAt,
      issuedAt,
      createdAt,
      userId,
    );
    const [{ id: otherNotificationId }] = await seedDb.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO process_notifications
         (tenant_id, process_id, kind, status, due_at, created_at, updated_at, created_by, updated_by)
       VALUES ($1::uuid,$2::uuid,'OWNER_INITIAL','DUE',$3,$4,$4,$5::uuid,$5::uuid)
       RETURNING id::text`,
      tenantId,
      otherProcessId,
      otherDueAt,
      new Date("2026-12-02T15:00:00.000Z"),
      userId,
    );

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
    ]);
    const core = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(
        appPrisma,
        new repos.TenantRepository(appPrisma),
        new repos.UserRepository(appPrisma),
        new repos.RoleRepository(appPrisma),
        new repos.UserRoleRepository(appPrisma),
        new repos.AuditLogRepository(appPrisma),
      ),
    );
    const server = createApp(core).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    t.after(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));
    const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: user.email, roles: ["manager"] as never });
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${requestedProcessId}/notifications`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const body = (await response.json()) as {
      items?: Array<{ id: string; processId: string; status: string; dueAt: string; issuedAt: string | null; createdAt: string }>;
      error?: unknown;
    };

    assert.equal(response.status, 200, JSON.stringify(body));
    assert.deepEqual(body.items?.map((item) => item.id), [requestedNotificationId], "o GET retorna somente o processo pedido");
    assert.equal(body.items?.some((item) => item.id === otherNotificationId), false, "a notificação do outro processo da mesma organização não aparece");
    assert.deepEqual(body.items?.[0], {
      ...body.items?.[0],
      id: requestedNotificationId,
      processId: requestedProcessId,
      status: "ISSUED",
      dueAt: dueAt.toISOString(),
      issuedAt: issuedAt.toISOString(),
      createdAt: createdAt.toISOString(),
    });
    assert.notEqual(body.items?.[0]?.dueAt, body.items?.[0]?.createdAt, "M-18: o prazo não pode ser substituído pela data de criação");
  });

  // ── T-01-db / T-12-db ────────────────────────────────────────────────────────────────────────────────────────
  test("T-01 register-performed cria OWNER_INITIAL ISSUED antes do marco com fato, registro e ator", async () => {
    const { tenantId, userId, processId, actor } = await orgWideProcess();
    const fact = new Date(Date.now() - 5 * MS_PER_DAY);
    const before = Date.now();
    const result = await svc.registerPerformed(actor, processId, { channel: "IN_PERSON", issued_at: fact.toISOString(), file_url: "https://provider.local/termo.pdf", proof_type: "IN_PERSON", recipient_ref: "SENTINELA-DESTINATARIO", note: "SENTINELA-NOTA" });
    assert.equal(result.kind, "OWNER_INITIAL");
    assert.equal(result.status, "ISSUED");
    assert.equal(result.channel, "IN_PERSON");
    assert.equal(result.issuedAt?.getTime(), fact.getTime(), "issued_at = o FATO informado");
    assert.ok(result.createdAt.getTime() >= before - 1000, "created_at = relógio do servidor");
    assert.equal(result.createdBy, userId, "created_by = ator autenticado");

    // Persistido no banco (oráculo pelo superusuário; o RLS forçado zera leituras cruas do papel sem GUC de tenant).
    const rows = await seedDb.$queryRawUnsafe<Array<{ id: string; status: string; issued_at: Date; due_at: Date; created_by: string; channel: string }>>(
      `SELECT id, status, issued_at, due_at, created_by, channel FROM process_notifications WHERE tenant_id=$1::uuid AND process_id=$2::uuid`,
      tenantId,
      processId,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, "ISSUED");
    assert.equal(new Date(rows[0]!.issued_at).getTime(), fact.getTime());
    assert.equal(rows[0]!.created_by, userId);

    // T-12-db: o evento de custódia persistido NÃO vaza recipient_ref/nota/PII (allowlist §2.8).
    const events = await seedDb.$queryRawUnsafe<Array<{ type: string; payload: unknown }>>(
      `SELECT type, payload FROM custody_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid`,
      tenantId,
      processId,
    );
    assert.ok(events.length >= 1, "ao menos o evento issued");
    const payloadText = JSON.stringify(events.map((e) => e.payload));
    assert.equal(payloadText.includes("SENTINELA"), false, "o evento não vaza recipient_ref/nota");
    assert.equal(payloadText.includes("recipientRef"), false);
    // E o outbox NOTIFICATION_ISSUED nasceu na mesma transação.
    assert.equal(await countOutbox(tenantId, processId), 1, "1 outbox NOTIFICATION_ISSUED");

    // M-16: coerência do notificationId do servidor — o comprovante (e, por extensão, os efeitos) referenciam
    // EXATAMENTE o id da linha persistida. Se a projeção nascer com outro id, entity_id (= notificationId real)
    // diverge do id da linha e esta asserção fica vermelha.
    assert.equal(result.id, rows[0]!.id, "o id retornado == id persistido");
    const atts = await seedDb.$queryRawUnsafe<Array<{ entity_id: string }>>(
      `SELECT entity_id FROM attachments WHERE tenant_id=$1::uuid AND entity_type='process_notification' AND entity_id=$2::uuid`,
      tenantId,
      rows[0]!.id,
    );
    assert.equal(atts.length, 1, "o comprovante referencia o MESMO id da notificação persistida (M-16)");
  });

  // ── T-02-db ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-02 register-performed recusa todo kind diferente de OWNER_INITIAL sem escrita", async () => {
    const { tenantId, userId, processId } = await orgWideProcess();
    const repo = new RlsRepo(appPrisma);
    const base = {
      tenantId,
      processId,
      dueAt: new Date(Date.now() - 10 * MS_PER_DAY),
      issuedAt: new Date(Date.now() - 5 * MS_PER_DAY),
      channel: "POSTAL" as const,
      proofType: "POSTAL" as const,
      actorId: userId,
      occurredAt: new Date(),
    };
    for (const kind of ["COMPLEMENTARY_EDICT", "AUCTION_EDICT", "REPAIR_PRESENTATION_OVERDUE"] as const) {
      await expectReason(() => repo.registerPerformed({ ...base, notificationId: randomUUID(), kind }), 400, "kind_not_allowed");
    }
    assert.equal(await countNotifications(tenantId, processId), 0, "nenhum kind recusado gravou linha");
    const ok = await repo.registerPerformed({ ...base, notificationId: randomUUID(), kind: "OWNER_INITIAL" });
    assert.equal(ok.outcome, "created");
    assert.equal(await countNotifications(tenantId, processId), 1, "controle positivo: OWNER_INITIAL grava");
  });

  // ── T-03-db ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-03 register-performed falha fechado em datas, t0 e prazo inválidos", async () => {
    const before = await orgWideProcess();
    const t0 = new Date(Date.now() - 20 * MS_PER_DAY);
    await expectReason(() => svc.registerPerformed(before.actor, before.processId, { channel: "POSTAL", issued_at: new Date(t0.getTime() - MS_PER_DAY).toISOString(), ar_number: "AR1" }), 422, "invalid_fact_date");
    await expectReason(() => svc.registerPerformed(before.actor, before.processId, { channel: "POSTAL", issued_at: new Date(Date.now() + MS_PER_DAY).toISOString(), ar_number: "AR1" }), 422, "invalid_fact_date");
    assert.equal(await countNotifications(before.tenantId, before.processId), 0, "nada gravado em datas inválidas");

    const noEntry = await orgWideProcess({ enteredAt: null });
    await expectReason(() => svc.registerPerformed(noEntry.actor, noEntry.processId, { channel: "POSTAL", issued_at: new Date(Date.now() - MS_PER_DAY).toISOString(), ar_number: "AR1" }), 422, "entered_at_required");

    // prazo <=0 (missing_owner_deadline) NÃO é representável no banco real: o gatilho
    // `impound_processes_regime_stamp` carimba o regime do PERFIL no processo ao inserir e
    // `impound_processes_regime_immutable` o torna imutável; e o perfil tem CHECK
    // (jurisdiction_profiles_positive_deadlines_chk) que proíbe owner_notif_days<=0. Logo o processo
    // sempre nasce com prazo positivo. A guarda `missing_owner_deadline` é defesa em profundidade
    // (M-24) e é provada na suíte EM MEMÓRIA, onde setProfileForTests injeta ownerNotifDays=0.
  });

  // ── T-04-db ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-04 register-performed exige a prova correta em cada canal", async () => {
    const fact = new Date(Date.now() - 5 * MS_PER_DAY).toISOString();
    const doc = (type: string) => ({ file_url: "https://provider.local/receipt.pdf", proof_type: type });

    const postalOk = await orgWideProcess();
    assert.equal((await svc.registerPerformed(postalOk.actor, postalOk.processId, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" })).status, "ISSUED");
    assert.equal(await countDispatches(postalOk.tenantId, postalOk.processId), 1, "POSTAL registra 1º envio");

    const postalNo = await orgWideProcess();
    await expectReason(() => svc.registerPerformed(postalNo.actor, postalNo.processId, { channel: "POSTAL", issued_at: fact }), 422, "proof_required");
    assert.equal(await countNotifications(postalNo.tenantId, postalNo.processId), 0);

    const sne = await orgWideProcess();
    assert.equal((await svc.registerPerformed(sne.actor, sne.processId, { channel: "SNE", issued_at: fact, ar_number: "PROTO1" })).status, "ISSUED");

    const person = await orgWideProcess();
    assert.equal((await svc.registerPerformed(person.actor, person.processId, { channel: "IN_PERSON", issued_at: fact, ...doc("IN_PERSON") })).status, "ISSUED");
    assert.equal(await countDispatches(person.tenantId, person.processId), 0, "IN_PERSON não fabrica envio");
    // M-17: o TIPO da prova é persistido no metadata do comprovante (não só validado). metadata:{} deixa isto vermelho.
    const personAtt = await seedDb.$queryRawUnsafe<Array<{ metadata: Record<string, unknown> }>>(
      `SELECT metadata FROM attachments WHERE tenant_id=$1::uuid AND entity_type='process_notification'`,
      person.tenantId,
    );
    assert.equal(personAtt.length, 1, "IN_PERSON grava 1 comprovante");
    assert.equal(personAtt[0]!.metadata.proofType, "IN_PERSON", "metadata.proofType persistido no comprovante (M-17)");

    const personAr = await orgWideProcess();
    await expectReason(() => svc.registerPerformed(personAr.actor, personAr.processId, { channel: "IN_PERSON", issued_at: fact, ar_number: "AR9" }), 422, "proof_required");

    const personWrong = await orgWideProcess();
    await expectReason(() => svc.registerPerformed(personWrong.actor, personWrong.processId, { channel: "IN_PERSON", issued_at: fact, ...doc("POSTAL") }), 422, "proof_required");

    const edict = await orgWideProcess();
    assert.equal((await svc.registerPerformed(edict.actor, edict.processId, { channel: "EDICT", issued_at: fact, ...doc("EDICT") })).status, "ISSUED");
  });

  // ── T-05-db ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-05 sweep posterior ao registro antecipado devolve created false e não duplica cadeia", async () => {
    resetSweep();
    const { tenantId, processId, actor } = await orgWideProcess(); // enteredAt now-20d, ownerDays 10 ⇒ marco vencido
    await svc.registerPerformed(actor, processId, { channel: "POSTAL", issued_at: new Date(Date.now() - 5 * MS_PER_DAY).toISOString(), ar_number: "AR9" });
    const notificationsBefore = await countNotifications(tenantId, processId);
    const issuedEventsBefore = await countEvents(tenantId, processId);
    await runSweep(new Date());
    assert.equal(await countNotifications(tenantId, processId), notificationsBefore, "o sweep não cria 2ª linha");
    assert.equal(notificationsBefore, 1, "exatamente 1 OWNER_INITIAL");
    assert.equal(await countEvents(tenantId, processId), issuedEventsBefore, "o sweep não encadeia evento novo");
  });

  // ── T-07-db (M-03) ───────────────────────────────────────────────────────────────────────────────────────────
  test("T-07 elegibilidade conserva enteredAt e dia 60 e satisfaz OWNER_INITIAL mais cedo", async () => {
    // Cenário ANTES do marco: enteredAt now-5d, ownerDays 10 ⇒ dueAt = now+5d (futuro); fato now-1d (entre entrada e agora).
    const enteredAt = new Date(Date.now() - 5 * MS_PER_DAY);
    const { tenantId, processId, actor } = await orgWideProcess({ enteredAt, ownerDays: 10 });
    const fact = new Date(Date.now() - 1 * MS_PER_DAY);

    const trailBefore = await svc.list(actor, processId);
    assert.equal(isOwnerInitialSatisfied(trailBefore), false, "sem registro: OWNER_INITIAL não satisfeito");

    const result = await svc.registerPerformed(actor, processId, { channel: "POSTAL", issued_at: fact.toISOString(), ar_number: "AR9" });
    assert.ok(result.dueAt.getTime() > fact.getTime(), "dueAt (marco do perfil) é FUTURO em relação ao fato — prova o registro antecipado");

    const trailAfter = await svc.list(actor, processId);
    assert.equal(isOwnerInitialSatisfied(trailAfter), true, "com registro ISSUED: satisfeito MAIS CEDO (M-03 mata isto exigindo issuedAt>=dueAt)");

    const rows = await seedDb.$queryRawUnsafe<Array<{ entered_at: Date }>>(`SELECT entered_at FROM impound_processes WHERE tenant_id=$1::uuid AND id=$2::uuid`, tenantId, processId);
    assert.equal(new Date(rows[0]!.entered_at).getTime(), enteredAt.getTime(), "enteredAt (relógio do leilão) INALTERADO");
  });

  // ── T-08-db (GRAVE #738) ─────────────────────────────────────────────────────────────────────────────────────
  test("T-08 erro depois da criação responde erro e deixa banco totalmente inalterado", async () => {
    const tenantId = await createTenant("rollback");
    const userId = await createUser(tenantId, "actor");
    await grant(tenantId, userId, userId, "ORGANIZATION");
    const profileId = await createProfile(tenantId, "rb");
    const yardId = await createYard(tenantId, "rb");
    const actor = actorOf(tenantId, userId);
    const p1 = await createProcess({ tenantId, profileId, yardId });
    const p2 = await createProcess({ tenantId, profileId, yardId });
    const fact = new Date(Date.now() - 5 * MS_PER_DAY).toISOString();

    // P1: registro bem-sucedido com uma chave de ação.
    const collisionActionId = randomUUID();
    await svc.registerPerformed(actor, p1, { channel: "POSTAL", issued_at: fact, ar_number: "AR1", client_action_id: collisionActionId });
    assert.equal(await countNotifications(tenantId, p1), 1);

    // P2: a MESMA chave de ação colide no índice único do envio DEPOIS que a notificação já foi criada na tx ⇒
    // a transação inteira desfaz. A resposta é erro; o banco de P2 fica VAZIO (nada de linha/evento/outbox órfãos).
    await assert.rejects(() => svc.registerPerformed(actor, p2, { channel: "POSTAL", issued_at: fact, ar_number: "AR2", client_action_id: collisionActionId }));
    assert.equal(await countNotifications(tenantId, p2), 0, "rollback total: nenhuma notificação em P2");
    assert.equal(await countEvents(tenantId, p2), 0, "rollback total: nenhum evento de custódia em P2");
    assert.equal(await countDispatches(tenantId, p2), 0, "rollback total: nenhum envio em P2");
    assert.equal(await countOutbox(tenantId, p2), 0, "rollback total: nenhum outbox em P2");
    assert.equal(await countNotifications(tenantId, p1), 1, "P1 permanece intacto");
  });

  // ── T-09-db ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-09 replay não duplica e segundo registro responde 409", async () => {
    const { tenantId, processId, actor } = await orgWideProcess();
    const r1 = await svc.registerPerformed(actor, processId, { channel: "POSTAL", issued_at: new Date(Date.now() - 5 * MS_PER_DAY).toISOString(), ar_number: "AR9", client_action_id: randomUUID() });
    assert.equal(r1.status, "ISSUED");
    await expectReason(() => svc.registerPerformed(actor, processId, { channel: "POSTAL", issued_at: new Date(Date.now() - 4 * MS_PER_DAY).toISOString(), ar_number: "AR10", client_action_id: randomUUID() }), 409, "already_registered");
    assert.equal(await countNotifications(tenantId, processId), 1, "1 notificação");
    assert.equal(await countDispatches(tenantId, processId), 1, "1 envio (sem duplicata)");
    const issued = await seedDb.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM process_notifications WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND status='ISSUED'`, tenantId, processId);
    assert.equal(issued[0]!.n, 1);
  });

  // ── T-11-db ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-11 RLS isola dois tenants sob NOSUPERUSER NOBYPASSRLS", async () => {
    const a = await orgWideProcess();
    const b = await orgWideProcess();
    const fact = new Date(Date.now() - 5 * MS_PER_DAY).toISOString();
    await svc.registerPerformed(a.actor, a.processId, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" });

    // Ator de A sobre o processo de B ⇒ 404 uniforme (nem tenant certo); nada gravado em B.
    await expectReason(() => svc.registerPerformed(a.actor, b.processId, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" }), 404, "process_not_found");
    assert.equal(await countNotifications(b.tenantId, b.processId), 0, "nada em B pela mão de A");
    assert.equal(await countNotifications(a.tenantId, a.processId), 1, "o de A existe");

    // O ator de A, lendo a trilha, só enxerga o seu tenant.
    const trailA = await svc.list(a.actor, a.processId);
    assert.equal(trailA.length, 1);
    await expectReason(() => svc.list(a.actor, b.processId), 404, "process_not_found");
  });

  // ── T-16-db ──────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-16 escopo privado recusa e frozen judicial hold registram somente o fato", async () => {
    const fact = new Date(Date.now() - 5 * MS_PER_DAY).toISOString();
    // Escopo privado ⇒ 422 (não roda o rito do art. 328).
    const priv = await orgWideProcess({ scope: "PRIVATE_CONTRACT" });
    await expectReason(() => svc.registerPerformed(priv.actor, priv.processId, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" }), 422, "private_scope_not_eligible");
    assert.equal(await countNotifications(priv.tenantId, priv.processId), 0);

    // Congelado: o FATO probatório ainda pode ser registrado (a leitura declarada do §2).
    const frozen = await orgWideProcess({ frozenAt: new Date(Date.now() - MS_PER_DAY) });
    assert.equal((await svc.registerPerformed(frozen.actor, frozen.processId, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" })).status, "ISSUED");

    // JUDICIAL_HOLD: idem — o registro do fato persiste.
    const hold = await orgWideProcess({ status: "JUDICIAL_HOLD" });
    assert.equal((await svc.registerPerformed(hold.actor, hold.processId, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" })).status, "ISSUED");
  });

  // ── T-18-db (M-13/M-14) ──────────────────────────────────────────────────────────────────────────────────────
  test("T-18 isolamento por pátio: autorizado registra, fora do alcance e outra organização ⇒ 404 uniforme", async () => {
    const fact = new Date(Date.now() - 5 * MS_PER_DAY).toISOString();
    // Organização A com dois pátios; a pessoa tem concessão SÓ de A1.
    const tenantA = await createTenant("ta");
    const userA = await createUser(tenantA, "ua");
    const profA = await createProfile(tenantA, "pa");
    const yardA1 = await createYard(tenantA, "a1");
    const yardA2 = await createYard(tenantA, "a2");
    await grant(tenantA, userA, userA, "YARD", { yardId: yardA1 });
    const pA1 = await createProcess({ tenantId: tenantA, profileId: profA, yardId: yardA1 });
    const pA2 = await createProcess({ tenantId: tenantA, profileId: profA, yardId: yardA2 });
    const actorA = actorOf(tenantA, userA);

    // Organização B (controle de outra organização).
    const tenantB = await createTenant("tb");
    const profB = await createProfile(tenantB, "pb");
    const yardB1 = await createYard(tenantB, "b1");
    const pB1 = await createProcess({ tenantId: tenantB, profileId: profB, yardId: yardB1 });

    // A1 autorizado: registra.
    assert.equal((await svc.registerPerformed(actorA, pA1, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" })).status, "ISSUED");
    // A2 fora do alcance ⇒ 404 idêntico; nada gravado.
    await expectReason(() => svc.registerPerformed(actorA, pA2, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" }), 404, "process_not_found");
    assert.equal(await countNotifications(tenantA, pA2), 0, "A2 fora do alcance: nada gravado");
    // B1 (outra organização) ⇒ 404 idêntico.
    await expectReason(() => svc.registerPerformed(actorA, pB1, { channel: "POSTAL", issued_at: fact, ar_number: "AR9" }), 404, "process_not_found");
    assert.equal(await countNotifications(tenantB, pB1), 0, "B1 outra organização: nada gravado");
    // Inexistente ⇒ 404 idêntico.
    await expectReason(() => svc.registerPerformed(actorA, randomUUID(), { channel: "POSTAL", issued_at: fact, ar_number: "AR9" }), 404, "process_not_found");
  });

  // ── T-20-db (M-11) ───────────────────────────────────────────────────────────────────────────────────────────
  test("T-20 índice parcial impede segunda OWNER_INITIAL mesmo sem o sweep", async () => {
    // Asserção TEXTUAL: a definição inteira do índice parcial único (separada da comportamental).
    const idx = await seedDb.$queryRawUnsafe<Array<{ indexdef: string }>>(`SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='process_notifications' AND indexname='process_notifications_kind_idem_key'`);
    assert.equal(idx.length, 1, "o índice existe exatamente uma vez");
    const normalized = idx[0]!.indexdef.replace(/\s+/g, " ").trim();
    assert.equal(
      normalized,
      "CREATE UNIQUE INDEX process_notifications_kind_idem_key ON public.process_notifications USING btree (tenant_id, process_id, kind) WHERE (kind IS NOT NULL)",
      "indexdef íntegro: UNIQUE, btree, (tenant,process,kind), parcial kind IS NOT NULL",
    );

    // Asserção COMPORTAMENTAL (em transações isoladas do lock da aplicação): duas inserções válidas na mesma
    // tupla (tenant,process,kind) violam a constraint; outra tupla (processo distinto) passa.
    const tenantId = await createTenant("idx");
    const profileId = await createProfile(tenantId, "idx");
    const userId = await createUser(tenantId, "idx");
    const p1 = await createProcess({ tenantId, profileId });
    const p2 = await createProcess({ tenantId, profileId });
    const insert = async (processId: string) =>
      seedDb.$executeRawUnsafe(
        `INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel, created_by, updated_by) VALUES ($1::uuid,$2::uuid,'OWNER_INITIAL','ISSUED',$3,$3,'POSTAL',$4::uuid,$4::uuid)`,
        tenantId,
        processId,
        new Date(Date.now() - 10 * MS_PER_DAY),
        userId,
      );
    await insert(p1);
    await assert.rejects(() => insert(p1), /duplicate key value|process_notifications_kind_idem_key|unique/i, "segunda OWNER_INITIAL na mesma tupla ⇒ violação única");
    await insert(p2); // outra tupla válida passa
    assert.equal(await countNotifications(tenantId, p1), 1);
    assert.equal(await countNotifications(tenantId, p2), 1);
  });
}

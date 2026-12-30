// B-SAIDA-SEM-AUTORIZACAO — 3ª entrega, avisos, no PostgreSQL pela rede e com SESSÃO REAL: a obrigação nasce na saída
// para reparo e fecha na volta; o aviso de atraso sai por cadência semanal (relógio por parâmetro) e o de mesma pessoa
// sai depois da saída `…/exits`, sempre para quem autoriza naquele pátio — num papel NOSUPERUSER NOBYPASSRLS.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { PDF_BYTES } from "./helpers/upload-fixtures.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const PASSWORD = "SenhaAvisosPatio!1";
const MS_PER_DAY = 86_400_000;

type Reply = { status: number; body: any };
type Person = { readonly tenantId: string; readonly userId: string; readonly email: string; readonly name: string; token?: string };
type Org = { readonly tenantId: string; readonly yardX: string; readonly yardY: string; readonly profile: string };

if (!connectionString) {
  test("b-avisos-saida-db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  const databaseName = `avisos_saida_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const storage = mkdtempSync(path.join(tmpdir(), "avisos-saida-"));
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const targetUrl = target.toString();
  let rootAdmin: any;
  let admin: any;
  let role: EphemeralRole | undefined;
  const servers: Server[] = [];
  let baseUrl = "";
  let a: Org;
  let b: Org;
  let plates = 0;
  let people: Record<string, Person>;

  const query = async <T = any>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
  const run = async (sql: string, ...params: unknown[]): Promise<number> => (await admin.$executeRawUnsafe(sql, ...params)) as number;
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await query<{ id: string }>(sql, ...params))[0]!.id;

  before(async () => {
    const { createPgAdapter, createPrismaClient } = await import("../src/database/pg-connection.js");
    const { PrismaClient } = await import("@prisma/client");
    rootAdmin = createPrismaClient(connectionString);
    await rootAdmin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const env = { ...process.env, DATABASE_URL: targetUrl };
    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
    execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });

    Object.assign(process.env, {
      CORE_SAAS_PERSISTENCE: "prisma", LOG_LEVEL: "silent", JWT_SECRET: process.env.JWT_SECRET || "dev-only-change-me",
      JWT_EXPIRES_IN: "60m", CHECKLIST_STORAGE_PROVIDER: "local", CHECKLIST_STORAGE_LOCAL_DIR: storage,
    });
    admin = createPrismaClient(targetUrl);
    role = await createEphemeralRole(admin, targetUrl, (url) =>
      new PrismaClient({ adapter: createPgAdapter(url), transactionOptions: { maxWait: 60_000, timeout: 60_000 } }));
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
    ]);
    const { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository } = repositories;
    const c = role.client;
    servers.push(createApp(new PrismaCoreSaasService(
      new PrismaCoreSaasStore(c, new TenantRepository(c), new UserRepository(c), new RoleRepository(c), new UserRoleRepository(c), new AuditLogRepository(c)),
      c,
    )).listen(0));
    baseUrl = await getBaseUrl(servers.at(-1)!);

    a = await seedOrg("a");
    b = await seedOrg("b");
    people = {
      supervisor: await person(a, "Supervisor Um", ["legacy_yard_supervisor"], { yard: a.yardX }),
      supervisor2: await person(a, "Supervisor Dois", ["legacy_yard_supervisor"], { yard: a.yardX }),
      gestorUnidade: await person(a, "Gestor Unidade", ["legacy_unit_manager"], { yard: a.yardX }),
      gestor: await person(a, "Gestor", ["manager"]),
      admin: await person(a, "Administrador", ["tenant_admin"]),
      supervisorY: await person(a, "Supervisor Y", ["legacy_yard_supervisor"], { yard: a.yardY }),
      supervisorB: await person(b, "Supervisor B", ["legacy_yard_supervisor"], { yard: b.yardX }),
      inativo: await person(a, "Inativo", ["legacy_yard_supervisor"], { yard: a.yardX }),
      negado: await person(a, "Negado", ["legacy_yard_supervisor"], { yard: a.yardX }),
    };
    await run(`UPDATE users SET status = 'inactive' WHERE id = $1::uuid`, people.inativo.userId);
    await run(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key = 'release:approve'`,
      a.tenantId, people.negado.userId);
  });

  after(async () => {
    try {
      for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    } finally {
      delete (globalThis as { prisma?: unknown }).prisma;
      await role?.drop();
      await admin?.$disconnect();
      await rootAdmin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin?.$disconnect();
      rmSync(storage, { recursive: true, force: true });
    }
  });

  // ── semente ──────────────────────────────────────────────────────────────────────────────────────────────────────
  async function seedOrg(tag: string): Promise<Org> {
    const slug = `avisos-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']) RETURNING id`, slug);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    const yard = (name: string) => one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, timezone, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', 'America/Sao_Paulo', $4::uuid) RETURNING id`,
      tenantId, branch, name, account);
    const profile = one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, release_requirements)
       VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '[]'::jsonb) RETURNING id`, tenantId, "Livre");
    return { tenantId, yardX: await yard("Pátio X"), yardY: await yard("Pátio Y"), profile: await profile };
  }

  async function person(org: Org, name: string, roles: readonly string[], reach: { yard?: string } = {}): Promise<Person> {
    const email = `${name.toLowerCase().replaceAll(" ", ".")}-${randomUUID().slice(0, 8)}@example.invalid`;
    const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, org.tenantId, name, email);
    for (const key of roles) {
      const assigned = await run(
        `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL`,
        org.tenantId, userId, key);
      assert.equal(assigned, 1, `perfil de sistema ${key}`);
    }
    await setReach(org.tenantId, userId, reach);
    const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../src/modules/auth/index.js");
    await new LocalAuthCredentialService(new LocalAuthCredentialRepository(admin), {
      findByIdForTenant: (id: string, tenantId: string) =>
        admin.user.findFirst({ where: { id, tenant_id: tenantId }, select: { id: true, tenant_id: true, email: true } }),
    }).createCredentialForUser({ tenant_id: org.tenantId, user_id: userId, email, password: PASSWORD });
    return { tenantId: org.tenantId, userId, email, name };
  }

  async function setReach(tenantId: string, userId: string, reach: { yard?: string }): Promise<void> {
    await admin.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, tenantId, userId);
    await admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`,
      tenantId, userId, reach.yard ? "YARD" : "ORGANIZATION", reach.yard ?? null);
  }

  // ── rede ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function tokenOf(who: Person): Promise<string> {
    if (!who.token) {
      const { entrar } = await import("./helpers/users-seg-desativado-sessao.js");
      who.token = (await entrar({ baseUrl } as never, { tenantId: who.tenantId, email: who.email, password: PASSWORD })).accessToken;
    }
    return who.token;
  }

  async function call(who: Person, method: string, route: string, body?: unknown): Promise<Reply> {
    const form = body instanceof FormData;
    const response = await fetch(`${baseUrl}/api/v1${route}`, {
      method,
      headers: { authorization: `Bearer ${await tokenOf(who)}`, ...(form ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  const ok = async (label: string, reply: Promise<Reply>, status: number): Promise<any> => {
    const got = await reply;
    assert.equal(got.status, status, `${label}: ${JSON.stringify(got.body)}`);
    return got.body;
  };
  const reason = (reply: Reply) => [reply.status, reply.body?.error?.reason];

  async function upload(who: Person, processId: string): Promise<Reply> {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "documento.pdf");
    form.set("entity_type", "custody_document");
    form.set("entity_id", processId);
    form.set("document_type", "oficio");
    return call(who, "POST", "/attachments", form);
  }
  const document = async (who: Person, processId: string): Promise<string> =>
    (await ok(`arranjo: anexar`, upload(who, processId), 201)).data.id;

  const processOf = (id: string) => (query(`SELECT plate, status FROM impound_processes WHERE id = $1::uuid`, id))[0];
  async function vehicle(options: { org?: Org; plate?: string; enteredAt?: Date } = {}): Promise<string> {
    const org = options.org ?? a;
    const t = options.plate ?? `AV${String(++plates).padStart(4, "0")}`;
    const processId = await one(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, status, entered_at, origin_authority)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'ACTIVE_CUSTODY', COALESCE($5::timestamptz, now() - interval '1 hour'), 'Órgão') RETURNING id`,
      org.tenantId, org.profile, org.yardX, t, options.enteredAt ?? null);
    await run(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 150, 150, 'BRL')`,
      org.tenantId, processId);
    await settle(processId);
    return processId;
  }
  const settle = (processId: string) => run(`UPDATE process_charges SET settled_at = now() WHERE process_id = $1::uuid`, processId);

  const recipient = { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" };
  const repairStart = (who: Person, processId: string, deadlineDays: number, version?: string) => call(who, "POST", `/impound-processes/${processId}/release/for-repair/start`, {
    ...recipient, repair_deadline: new Date(Date.now() + deadlineDays * MS_PER_DAY).toISOString(), ...(version ? { expected_version: version } : {}),
  });
  const repairReturn = (who: Person, processId: string) => call(who, "POST", `/impound-processes/${processId}/release/for-repair/return`, {});
  const approve = (who: Person, processId: string, documentId: string) =>
    call(who, "POST", `/impound-processes/${processId}/release/approve`, { authority_reference: "OF-88/2026", document_id: documentId });

  // Saída ‑/exits‑ do mesmo jeito que a 1ª entrega: documento de liberação (veículo quitado) e, para a mesma pessoa, o motivo.
  const exit = (who: Person, processId: string, body: Record<string, unknown> = {}) => call(who, "POST", `/impound-processes/${processId}/exits`, {
    destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Saída de teste", ...body,
  });
  const checkedLegacy = (processId: string, who: Person) => run(
    `INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, note, checked_by) VALUES ($1::uuid, $2::uuid, 'divergent', 'Semente', $3::uuid)`,
    who.tenantId, processId, who.userId);

  const versionOf = async (who: Person, processId: string): Promise<string> =>
    (await ok("lê a liberação", call(who, "GET", `/impound-processes/${processId}/release`), 200)).data.version;

  // Sai para reparo pela rota (monta → aprova com documento → transiciona). Devolve o release_id e o prazo.
  async function releaseForRepair(who: Person, processId: string, deadlineDays: number): Promise<{ releaseId: string; deadline: Date }> {
    await ok("monta o dossiê", repairStart(who, processId, deadlineDays), 201);
    const documentId = await document(who, processId);
    await ok("autoriza", approve(who, processId, documentId), 200);
    const version = await versionOf(who, processId);
    await ok("transiciona", repairStart(who, processId, deadlineDays, version), 200);
    const release = (await query(`SELECT id, repair_deadline FROM impound_releases WHERE process_id = $1::uuid AND kind = 'FOR_REPAIR' ORDER BY created_at DESC LIMIT 1`, processId))[0];
    return { releaseId: release.id, deadline: release.repair_deadline };
  }

  const presentationsOf = async (releaseId: string) => query(`SELECT * FROM impound_presentations WHERE release_id = $1::uuid`, releaseId);
  const repairSuspensionsOf = async (processId: string) => query(
    `SELECT started_at, ended_at FROM impound_daily_suspensions WHERE process_id = $1::uuid AND reason = 'REPAIR_EXIT'`, processId);
  const noticesOf = async (type: string, tenantId = a.tenantId, processId?: string) => query(
    `SELECT recipient_user_id, idempotency_key, message FROM notifications WHERE tenant_id = $1::uuid AND type = $2 AND ($3::uuid IS NULL OR metadata->>'processId' = $3::text) ORDER BY created_at`,
    tenantId, type, processId ?? null);

  // Varredura de atraso com RELÓGIO por parâmetro: o mesmo serviço que a varredura usa.
  async function sweep(tenantId: string, now: Date): Promise<number> {
    const { createDefaultPresentationService } = await import("../src/modules/impound/impound.presentation.service.js");
    return (await createDefaultPresentationService()).markOverdueTenant(tenantId, now);
  }

  // ── T-AV-01 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-AV-01 (banco): a saída para reparo pela rota cria a obrigação com o prazo da liberação; a saída recusada não cria", async () => {
    const who = people.supervisor;
    const processId = await vehicle();
    const { releaseId, deadline } = await releaseForRepair(who, processId, 10);
    const rows = await presentationsOf(releaseId);
    assert.equal(rows.length, 1, "cria uma obrigação");
    assert.equal(new Date(rows[0].due_at).getTime(), new Date(deadline).getTime(), "due_at é o prazo da liberação");
    assert.equal(rows[0].presented_at, null, "aberta");
    const suspensions = await repairSuspensionsOf(processId);
    assert.equal(suspensions.length, 1, "a saída suspende a diária");
    assert.equal(suspensions[0].ended_at, null);

    // Sem autorização, a saída é recusada e não cria obrigação.
    const refused = await vehicle();
    await ok("monta sem autorizar", repairStart(who, refused, 10), 201);
    const reasonReply = await repairStart(who, refused, 10, await versionOf(who, refused));
    assert.equal(reason(reasonReply)[1], "release_authority_missing");
    const all = await query(`SELECT count(*)::int AS n FROM impound_presentations p JOIN impound_releases r ON r.id = p.release_id WHERE r.process_id = $1::uuid`, refused);
    assert.equal(all[0].n, 0, "saída recusada não cria obrigação");
    assert.deepEqual(await repairSuspensionsOf(refused), [], "saída recusada não suspende diária");
  });

  // ── T-AV-02 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-AV-02 (banco): a volta fecha a obrigação, e veículo que voltou não gera aviso", async () => {
    const who = people.supervisor;
    const processId = await vehicle();
    const { releaseId } = await releaseForRepair(who, processId, 1);
    const opened = await presentationsOf(releaseId);
    assert.equal(opened[0].presented_at, null);

    await ok("volta do reparo", repairReturn(who, processId), 200);
    const closed = await presentationsOf(releaseId);
    const suspensions = await repairSuspensionsOf(processId);
    assert.equal(suspensions.length, 1);
    assert.equal(new Date(suspensions[0].ended_at).getTime(), new Date(closed[0].presented_at).getTime());
    assert.ok(closed[0].presented_at, "a volta fecha a obrigação");
    assert.equal(closed[0].presented_by, who.userId, "quem apresentou");

    // Varredura muito depois do prazo: a obrigação fechada não é candidata, nenhum aviso.
    await sweep(a.tenantId, new Date(Date.now() + 30 * MS_PER_DAY));
    const notices = await noticesOf("impound.repair_overdue", a.tenantId, processId);
    assert.equal(notices.length, 0, "veículo que voltou não gera aviso");
  });

  test("J1-1a (banco): a volta registrada pela rota reinicia o relógio de 24 horas", async () => {
    const who = people.supervisor;
    const hour = 3_600_000;
    const processId = await vehicle({ enteredAt: new Date(Date.now() - 23 * hour - hour / 2) });
    await releaseForRepair(who, processId, 1);
    await ok("volta do reparo", repairReturn(who, processId), 200);
    const [recorded] = await repairSuspensionsOf(processId);
    const returnedAt = new Date(recorded.ended_at);
    const { withTenantRls } = await import("../src/database/rls.js");
    const { PrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const { buildAccrualParams, computeDuePeriods } = await import("../src/modules/charging/charge.accrual.js");
    const context = await withTenantRls(role!.client, who.tenantId, (tx) =>
      new PrismaChargeRepository(tx).loadAccrualContext(who.tenantId, processId),
    );
    assert.ok(context);
    assert.equal(computeDuePeriods(buildAccrualParams(context, new Date(+returnedAt + hour))).length, 0);
    assert.equal(computeDuePeriods(buildAccrualParams(context, new Date(+returnedAt + MS_PER_DAY))).length, 1);
  });

  test("G2b (banco): a volta de um reparo sem intervalo registrado grava a ausência desde a saída", async () => {
    const who = people.supervisor;
    const processId = await vehicle();
    await releaseForRepair(who, processId, 1);
    await run(`DELETE FROM impound_daily_suspensions WHERE process_id = $1::uuid AND reason = 'REPAIR_EXIT'`, processId);
    const [exit] = await query(
      `SELECT occurred_at FROM custody_events WHERE process_id = $1::uuid AND type = 'STATUS_CHANGE' AND payload->>'to' = 'RELEASED_FOR_REPAIR'`, processId);
    await ok("volta do reparo", repairReturn(who, processId), 200);
    const rows = await repairSuspensionsOf(processId);
    assert.equal(rows.length, 1);
    assert.equal(+new Date(rows[0].started_at), +new Date(exit.occurred_at));
    assert.ok(rows[0].ended_at > rows[0].started_at);
  });

  test("J1-1b (banco): a rota de reparo abre e fecha só o seu intervalo diante da suspensão anterior", async () => {
    const who = people.supervisor;
    for (const closeBeforeReturn of [true, false]) {
      const processId = await vehicle();
      const older = await one(
        `INSERT INTO impound_daily_suspensions (tenant_id, process_id, reason, started_at)
         VALUES ($1::uuid, $2::uuid, 'LEGACY_FREEZE', now() - interval '10 minutes') RETURNING id`,
        who.tenantId, processId,
      );
      const readOlder = async () => (await query<{ ended_at: Date | null }>(
        `SELECT ended_at FROM impound_daily_suspensions WHERE id = $1::uuid`, older,
      ))[0]!.ended_at;
      const closeOlder = () => run(
        `UPDATE impound_daily_suspensions SET ended_at = now() WHERE id = $1::uuid AND ended_at IS NULL`, older,
      );

      await releaseForRepair(who, processId, 1);
      const [repair] = await repairSuspensionsOf(processId);
      assert.ok(repair, "a saída abre o intervalo mesmo com a suspensão anterior");
      assert.equal(repair.ended_at, null);
      if (closeBeforeReturn) {
        assert.equal(await closeOlder(), 1);
        assert.equal((await repairSuspensionsOf(processId))[0]?.ended_at, null);
      }
      const priorEnd = await readOlder();
      await ok("volta do reparo", repairReturn(who, processId), 200);
      const [closed] = await repairSuspensionsOf(processId);
      assert.ok(closed.ended_at >= repair.started_at);
      assert.deepEqual(await readOlder(), priorEnd);
      if (!closeBeforeReturn) assert.equal(await closeOlder(), 1);
    }
  });

  test("J1-3 (banco): a busca da fila encontra placa e autoridade além de 500 linhas", async () => {
    await run(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, status, entered_at, origin_authority)
       SELECT $1::uuid, $2::uuid, $3::uuid, 'NVO' || lpad(n::text, 4, '0'), 'ACTIVE_CUSTODY', now(), 'Regional'
       FROM generate_series(1, 501) AS series(n)`, a.tenantId, a.profile, a.yardX,
    );
    const target = await one(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, status, entered_at, origin_authority)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'XYZ9Z99', 'ACTIVE_CUSTODY', now() - interval '2 days', 'Trânsito Municipal')
       RETURNING id`, a.tenantId, a.profile, a.yardX,
    );
    for (const term of ["XYZ9Z99", "trânsito municipal"]) {
      const search = new URLSearchParams({
        release_queue: "true", queue_totals: "true", include_eligible: "true", status: "ACTIVE_CUSTODY",
        yard_id: a.yardX, sort_by: "entered_at", sort_dir: "desc", limit: "1", search: term,
      });
      const body = await ok("busca a fila", call(people.supervisor, "GET", `/impound-processes?${search}`), 200);
      assert.deepEqual(body.items.map(({ id }: { id: string }) => id), [target]);
      assert.equal(body.pagination.total, 1);
      assert.equal(body.queueTotals.find(({ status }: { status: string }) => status === "ACTIVE_CUSTODY")?.total, 1);
    }
  });

  // ── T-AV-03 e T-AV-05 ───────────────────────────────────────────────────────────────────────────────────────────
  test("T-AV-03 (banco): avisa depois do vencimento e a cada 7 dias; duas varreduras na mesma semana, um aviso; antes do vencimento, nenhum", async () => {
    const who = people.supervisor;
    const processId = await vehicle();
    const { releaseId } = await releaseForRepair(who, processId, 1);
    const presentation = (await presentationsOf(releaseId))[0];
    const due = new Date(presentation.due_at);
    const before = new Date(due.getTime() - 3_600_000);

    await sweep(a.tenantId, before);
    assert.equal((await noticesOf("impound.repair_overdue", a.tenantId, processId)).length, 0, "antes do vencimento, nenhum aviso");

    const after = new Date(due.getTime() + MS_PER_DAY + 3_600_000); // n=1 dia atrasado, k=0
    const expectedUsers = ["supervisor", "supervisor2", "gestorUnidade", "gestor", "admin"]
      .map((key) => people[key].userId).sort();
    const deliveries = (rows: any[]) => rows.map((row) => `${row.recipient_user_id}:${row.idempotency_key}`).sort();
    const expected = (weeks: number[]) => weeks.flatMap((week) =>
      expectedUsers.map((userId) => `${userId}:repair_overdue:${presentation.id}:${due.toISOString()}:${week}`),
    ).sort();
    await sweep(a.tenantId, after);
    let notices = await noticesOf("impound.repair_overdue", a.tenantId, processId);
    assert.deepEqual(deliveries(notices), expected([0]), "cada autorizador recebe um aviso depois do vencimento");

    // Mesma semana (k=0) de novo: idempotente por destinatário.
    await sweep(a.tenantId, new Date(due.getTime() + 2 * MS_PER_DAY));
    notices = await noticesOf("impound.repair_overdue", a.tenantId, processId);
    assert.deepEqual(deliveries(notices), expected([0]), "duas varreduras na mesma semana não duplicam");

    // Semana seguinte (k=1): um novo aviso para cada destinatário.
    await sweep(a.tenantId, new Date(due.getTime() + 8 * MS_PER_DAY));
    notices = await noticesOf("impound.repair_overdue", a.tenantId, processId);
    assert.deepEqual(deliveries(notices), expected([0, 1]), "a cada 7 dias, outro aviso por autorizador");
  });

  test("T-AV-05 (banco): recebe só quem autoriza naquele pátio, ativo e sem negação; outro pátio e outra organização não recebem", async () => {
    const who = people.supervisor;
    const processId = await vehicle();
    await releaseForRepair(who, processId, 1);
    const { repair_deadline: deadline } = (await query(`SELECT repair_deadline FROM impound_releases WHERE process_id = $1::uuid LIMIT 1`, processId))[0];

    await sweep(a.tenantId, new Date(new Date(deadline).getTime() + 3 * MS_PER_DAY));
    const recipients = (await noticesOf("impound.repair_overdue", a.tenantId, processId)).map((row) => row.recipient_user_id);
    // Quem autoriza no pátio X (e o alcance org-wide).
    for (const key of ["supervisor", "supervisor2", "gestorUnidade", "gestor", "admin"]) {
      assert.ok(recipients.includes(people[key].userId), `${key} recebe`);
    }
    // Fora do pátio, outra organização, inativo e negado ficam de fora.
    for (const key of ["supervisorY", "supervisorB", "inativo", "negado"]) {
      assert.ok(!recipients.includes(people[key].userId), `${key} não recebe`);
    }
  });

  // ── T-AV-04 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-AV-04 (banco): segundo reparo atrasado do mesmo veículo avisa de novo", async () => {
    const who = people.supervisor;
    const processId = await vehicle();
    const first = await releaseForRepair(who, processId, 1);
    const firstId = (await presentationsOf(first.releaseId))[0].id;
    await sweep(a.tenantId, new Date(new Date(first.deadline).getTime() + 3 * MS_PER_DAY));
    const firstNotices = await noticesOf("impound.repair_overdue", a.tenantId, processId);
    const expectedUsers = ["supervisor", "supervisor2", "gestorUnidade", "gestor", "admin"]
      .map((key) => people[key].userId).sort();
    const deliveries = (rows: any[]) => rows.map((row) => `${row.recipient_user_id}:${row.idempotency_key}`).sort();
    const expected = (presentationId: string, deadline: Date) => expectedUsers.map((userId) =>
      `${userId}:repair_overdue:${presentationId}:${new Date(deadline).toISOString()}:0`,
    );
    assert.deepEqual(deliveries(firstNotices), expected(firstId, first.deadline).sort(), "o primeiro reparo avisa cada autorizador");
    await ok("volta", repairReturn(who, processId), 200);
    const second = await releaseForRepair(who, processId, 1);
    const secondId = (await presentationsOf(second.releaseId))[0].id;
    await sweep(a.tenantId, new Date(new Date(second.deadline).getTime() + 3 * MS_PER_DAY));
    const notices = await noticesOf("impound.repair_overdue", a.tenantId, processId);
    assert.deepEqual(deliveries(notices), [...expected(firstId, first.deadline), ...expected(secondId, second.deadline)].sort(),
      "o segundo reparo avisa cada autorizador novamente, apesar da marca anterior");
  });

  // ── T-AV-04b ─────────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-AV-04b (banco): repetir a varredura do segundo reparo não duplica o aviso", async () => {
    const who = people.supervisor;
    const processId = await vehicle();
    const first = await releaseForRepair(who, processId, 1);
    await sweep(a.tenantId, new Date(new Date(first.deadline).getTime() + 3 * MS_PER_DAY));
    await ok("volta", repairReturn(who, processId), 200);
    const second = await releaseForRepair(who, processId, 1);
    const late = new Date(new Date(second.deadline).getTime() + 3 * MS_PER_DAY);
    await sweep(a.tenantId, late);
    const once = (await noticesOf("impound.repair_overdue", a.tenantId, processId)).length;
    await sweep(a.tenantId, late);
    assert.equal((await noticesOf("impound.repair_overdue", a.tenantId, processId)).length, once);
    assert.equal(once, 10, "cinco autorizadores, um aviso por reparo");
  });

  // ── T-AV-06 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  test("T-AV-06 (banco): mesma pessoa em `…/exits` avisa os outros, nunca o autor; pessoas diferentes, nenhum aviso", async () => {
    // Mesma pessoa: confere o antigo e autoriza, com motivo.
    const processId = await vehicle();
    const documentId = await document(people.supervisor, processId);
    await checkedLegacy(processId, people.supervisor);
    await ok("sai", exit(people.supervisor, processId, { document_id: documentId, document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-99/2026", same_person_reason: "Sozinho no plantão" }), 201);

    const recipients = (await noticesOf("impound_exit.same_person")).map((row) => row.recipient_user_id);
    assert.ok(recipients.length > 0, "os outros que autorizam no pátio são avisados");
    assert.ok(!recipients.includes(people.supervisor.userId), "o autor não é avisado");
    assert.ok(recipients.includes(people.supervisor2.userId), "o outro supervisor do pátio é avisado");
    assert.ok(!recipients.includes(people.supervisorY.userId), "outro pátio não é avisado");
    assert.ok(!recipients.includes(people.supervisorB.userId), "outra organização não é avisada");

    // Pessoas diferentes: outro autorizou; sem o motivo no ato, nenhum aviso.
    const before = (await noticesOf("impound_exit.same_person")).length;
    const second = await vehicle();
    const secondDoc = await document(people.supervisor, second);
    await checkedLegacy(second, people.supervisor);
    await ok("outra pessoa sai", exit(people.supervisor2, second, { document_id: secondDoc, document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-100/2026" }), 201);
    assert.equal((await noticesOf("impound_exit.same_person")).length, before, "pessoas diferentes não geram aviso");
  });

  test("T-AV-06 (banco): início da troca avisa exatamente os outros autorizadores ativos da origem", async () => {
    const who = people.supervisor;
    const motive = "Somente uma pessoa no plantão";
    const areaId = await one(
      `INSERT INTO yard_areas (tenant_id, yard_id, kind, name) VALUES ($1::uuid, $2::uuid, 'BLOCK', 'Quadra da troca') RETURNING id`,
      a.tenantId, a.yardY,
    );
    async function start(code: string, checkedBy: Person, samePersonReason?: string) {
      const processId = await vehicle();
      const documentId = await document(who, processId);
      await checkedLegacy(processId, checkedBy);
      const spotId = await one(
        `INSERT INTO yard_spots (tenant_id, area_id, code) VALUES ($1::uuid, $2::uuid, $3) RETURNING id`,
        a.tenantId, areaId, code,
      );
      const reply = await exit(who, processId, {
        destination_type: "SAME_TENANT_YARD", destination_yard_id: a.yardY, destination_spot_id: spotId,
        document_id: documentId, document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-TROCA-2026",
        same_person_reason: samePersonReason,
      });
      return { processId, reply };
    }

    const same = await start("1", who, motive);
    assert.equal(same.reply.status, 201, JSON.stringify(same.reply.body));
    const transfer = same.reply.body.data;
    assert.equal(transfer.fromYardId, a.yardX);
    assert.equal(transfer.status, "IN_TRANSIT");
    const type = "impound_exit.same_person";
    const notices = await noticesOf(type, a.tenantId, same.processId);
    assert.deepEqual(notices.map((row) => row.recipient_user_id).sort(),
      [people.supervisor2, people.gestorUnidade, people.gestor, people.admin].map((person) => person.userId).sort());
    assert.deepEqual(notices.map((row) => row.idempotency_key), Array(4).fill(`exit_same_person:${transfer.id}`));
    assert.ok(notices.every((row) => !row.message.includes(motive)));
    assert.deepEqual(await noticesOf(type, b.tenantId, same.processId), []);

    const [removed, reserved] = await Promise.all([
      admin.impoundProcess.findUniqueOrThrow({ where: { id: same.processId }, select: { vehicle_plate: true } }),
      admin.yardSpot.findUniqueOrThrow({ where: { id: transfer.toSpotId }, select: { code: true } }),
    ]);
    const received = await ok("recebe no destino", call(people.supervisorY, "POST",
      `/impound-processes/${same.processId}/yard-transfers/${transfer.id}/receive`, {
        plate_confirmed: true, confirmed_plate: removed.vehicle_plate, confirmed_spot_id: transfer.toSpotId,
        confirmed_spot_code: reserved.code, client_action_id: randomUUID(),
      }), 200);
    assert.equal(received.data.status, "RECEIVED");
    const { readYardApprovers } = await import("../src/modules/impound/impound-exit.notifications.js");
    assert.ok(role);
    const audience = await readYardApprovers(role.client)({
      tenantId: a.tenantId, processId: same.processId, yardId: transfer.fromYardId, excludeUserId: who.userId,
    });
    assert.deepEqual([...audience.recipientUserIds].sort(), notices.map((row) => row.recipient_user_id).sort(),
      "a audiência continua sendo a da origem depois da chegada ao destino");

    const different = await start("2", people.supervisor2, motive);
    assert.equal(different.reply.status, 201, JSON.stringify(different.reply.body));
    assert.deepEqual(await noticesOf(type, a.tenantId, different.processId), []);
    const refused = await start("3", who);
    assert.deepEqual(reason(refused.reply), [409, "release_second_person_required"]);
    assert.deepEqual(await noticesOf(type, a.tenantId, refused.processId), []);
  });
}

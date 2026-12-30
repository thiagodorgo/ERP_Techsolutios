// B-SAIDA-SEM-AUTORIZACAO (1ª entrega) — nenhum veículo deixa o pátio por outro destino, nem troca de pátio pela vaga, sem quem
// autorize e sem documento guardado. Pela rede e com SESSÃO REAL (e-mail, senha e segundo fator quando o perfil pede); a
// aplicação fala com o banco por um papel NOSUPERUSER NOBYPASSRLS. Banco descartável: `migrate deploy` + provisionamento.
//   T-01 Operador e Liberação não tiram por destino nenhum; T-02 documento, duas pessoas e as travas de hoje;
//   T-03 quitado ou ordem escrita, com diárias e guincho na conta; T-04 reparo e outro pátio têm o caminho certo;
//   T-05 ninguém muda de pátio pela vaga; T-06 disputas.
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
import type { ProcessCharge } from "@prisma/client";

import { createEphemeralRole, getBaseUrl, type EphemeralRole } from "./auth-identity-fixture.js";
import { abrirCaixa } from "./financeiro-montagem.js";
import { assertApplicationNamePropagated, buildApplicationName, countBlockedStatements, withApplicationName } from "./pg-barrier.js";
import { PDF_BYTES } from "./upload-fixtures.js";
import { recipientForStart } from "./release-recipient-start.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const connectionString = process.env.DATABASE_URL?.trim();
const PASSWORD = "SenhaSaidaPatio!1";
const LEGACY_REASON = "Só eu estava no plantão da noite";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ROUNDS = 20;

type Reply = { status: number; body: any };
type Person = { readonly tenantId: string; readonly userId: string; readonly email: string; readonly name: string; token?: string };
type Org = { readonly tenantId: string; readonly account: string; readonly yardX: string; readonly yardY: string; readonly profile: string; readonly profileNoTariff: string; readonly table: string; readonly batch: string };
type PersonKey = "operador" | "liberacao" | "supervisor" | "supervisor2" | "gestorUnidade" | "gestor" | "admin" | "supervisorY" | "doisPatios" | "operadorDois" | "negado" | "gestorB";
export function registerExitTests(group: "fluxos" | "disputas") {
  if (!connectionString) {
    test("B-SAIDA-SEM-AUTORIZACAO db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
    return;
  }
  const applicationName = buildApplicationName("saida");
  const databaseName = `saida_autorizada_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const storage = mkdtempSync(path.join(tmpdir(), "saida-autorizada-"));
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const targetUrl = target.toString();
  let rootAdmin: any;
  let admin: any;
  let locker: any;
  let role: EphemeralRole | undefined;
  const servers: Server[] = [];
  let openServer: () => Promise<void>;
  let baseUrl = "";
  let a: Org;
  let b: Org;
  let plates = 0;
  let logins = 0;
  let people: Record<PersonKey, Person>;

  const query = async <T = any>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
  const run = async (sql: string, ...params: unknown[]): Promise<number> => (await admin.$executeRawUnsafe(sql, ...params)) as number;
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await query<{ id: string }>(sql, ...params))[0]!.id;

  before(async () => {
    const { createPgAdapter, createPrismaClient } = await import("../../src/database/pg-connection.js");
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
    locker = createPrismaClient(targetUrl);
    // Nas corridas o teste segura o processo de propósito: numa máquina carregada a espera passa dos 5 s padrão da transação e
    // viraria uma recusa por tempo, que não é o que se mede aqui.
    role = await createEphemeralRole(admin, withApplicationName(targetUrl, applicationName), (url) =>
      new PrismaClient({ adapter: createPgAdapter(url), transactionOptions: { maxWait: 60_000, timeout: 60_000 } }));
    assert.deepEqual(await query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName), [{ rolsuper: false, rolbypassrls: false }]);
    await assertApplicationNamePropagated(role.client, applicationName);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
      import("../../src/app.js"),
      import("../../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../../src/modules/core-saas/repositories/index.js"),
    ]);
    const { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository } = repositories;
    const c = role.client;
    // O limite de tentativas de login é por porta de entrada: quem entra com muita gente abre outra, em vez de afrouxá-lo.
    openServer = async () => {
      servers.push(createApp(new PrismaCoreSaasService(
        new PrismaCoreSaasStore(c, new TenantRepository(c), new UserRepository(c), new RoleRepository(c), new UserRoleRepository(c), new AuditLogRepository(c)),
        c,
      )).listen(0));
      baseUrl = await getBaseUrl(servers.at(-1)!);
    };
    await openServer();

    a = await seedOrg("a");
    b = await seedOrg("b");
    await abrirCaixa(admin, a.tenantId, a.account); // B-J4: receber em dinheiro no balcão exige caixa
    people = {
      operador: await person(a, "Operador", ["legacy_yard_operator"], [a.yardX]),
      liberacao: await person(a, "Libera", ["legacy_release_operator"], [a.yardX]),
      supervisor: await person(a, "Supervisor Um", ["legacy_yard_supervisor"], [a.yardX]),
      supervisor2: await person(a, "Supervisor Dois", ["legacy_yard_supervisor"], [a.yardX]),
      gestorUnidade: await person(a, "Gestor Unidade", ["legacy_unit_manager"], [a.yardX]),
      gestor: await person(a, "Gestor", ["manager"]),
      admin: await person(a, "Administrador", ["tenant_admin"]),
      supervisorY: await person(a, "Supervisor Y", ["legacy_yard_supervisor"], [a.yardY]),
      doisPatios: await person(a, "Dois Patios", ["legacy_yard_supervisor"], [a.yardX, a.yardY]),
      operadorDois: await person(a, "Operador Dois", ["legacy_yard_operator"], [a.yardX, a.yardY]),
      negado: await person(a, "Negado", ["legacy_yard_supervisor"], [a.yardX]),
      gestorB: await person(b, "Gestor B", ["manager"]),
    };
    await run(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key = 'release:approve'`,
      a.tenantId, people.negado.userId);
  });

  after(async () => {
    try {
      for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
      const { drainCloudUsageBestEffortForTests } = await import("../../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } finally {
      delete (globalThis as { prisma?: unknown }).prisma;
      await role?.drop();
      await locker?.$disconnect();
      await admin?.$disconnect();
      await rootAdmin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin?.$disconnect();
      rmSync(storage, { recursive: true, force: true });
    }
  });

  // ── semente ──────────────────────────────────────────────────────────────────────────────────────────────────────
  async function seedOrg(tag: string): Promise<Org> {
    const slug = `superv-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']) RETURNING id`, slug);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    const yard = (name: string) => one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id`,
      tenantId, branch, name, account);
    const daily = await one(`INSERT INTO service_catalog (tenant_id, name, service_type) VALUES ($1::uuid, 'Diária', 'patio') RETURNING id`, tenantId);
    const noTariff = await one(`INSERT INTO service_catalog (tenant_id, name, service_type) VALUES ($1::uuid, 'Diária sem tarifa', 'patio') RETURNING id`, tenantId);
    const table = await one(
      `INSERT INTO price_tables (tenant_id, name, currency, status, is_active) VALUES ($1::uuid, 'Tabela', 'BRL', 'published', true) RETURNING id`, tenantId);
    await run(
      `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, currency, origin, status, is_active, billing_mode)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária', 100, 'BRL', 'teste', 'active', true, 'DAILY')`, tenantId, table, daily);
    const profile = (name: string, service: string) => one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, daily_service_catalog_id)
       VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', $3::uuid) RETURNING id`, tenantId, name, service);
    const batch = (await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "saida", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    }, select: { id: true } })).id as string;
    return {
      tenantId, account, table, batch, yardX: await yard("Pátio X"), yardY: await yard("Pátio Y"),
      profile: await profile("Com tarifa", daily), profileNoTariff: await profile("Sem tarifa", noTariff),
    };
  }

  async function person(org: Org, name: string, roles: readonly string[], yards: readonly string[] = []): Promise<Person> {
    const email = `${name.toLowerCase().replaceAll(" ", ".")}-${randomUUID().slice(0, 8)}@example.invalid`;
    const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, org.tenantId, name, email);
    for (const key of roles) {
      const assigned = await run(
        `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL`,
        org.tenantId, userId, key);
      assert.equal(assigned, 1, `perfil de sistema ${key}`);
    }
    await setReach(org.tenantId, userId, yards);
    const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../../src/modules/auth/index.js");
    await new LocalAuthCredentialService(new LocalAuthCredentialRepository(admin), {
      findByIdForTenant: (id: string, tenantId: string) =>
        admin.user.findFirst({ where: { id, tenant_id: tenantId }, select: { id: true, tenant_id: true, email: true } }),
    }).createCredentialForUser({ tenant_id: org.tenantId, user_id: userId, email, password: PASSWORD });
    return { tenantId: org.tenantId, userId, email, name };
  }

  /** Sem pátio nomeado, a organização inteira. */
  async function setReach(tenantId: string, userId: string, yards: readonly string[], client: any = admin): Promise<void> {
    await client.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, tenantId, userId);
    for (const yard of yards.length ? yards : [null]) {
      await client.$executeRawUnsafe(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`, tenantId, userId, yard ? "YARD" : "ORGANIZATION", yard);
    }
  }

  // ── rede ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function tokenOf(who: Person): Promise<string> {
    if (!who.token) {
      if (++logins % 8 === 0) await openServer();
      const { entrar } = await import("./users-seg-desativado-sessao.js");
      who.token = (await entrar({ baseUrl } as never, { tenantId: who.tenantId, email: who.email, password: PASSWORD })).accessToken;
    }
    return who.token;
  }

  async function call(who: Person, method: string, route: string, body?: unknown): Promise<Reply> {
    // A gravação da liberação exige a versão lida: o teste lê e devolve, como a tela faz.
    const versioned = method === "POST" && !(body instanceof FormData)
      && /^(\/impound-processes\/[^/]+\/release)\/(?:recipient|transport|consume|for-repair\/start)$/.exec(route);
    if (versioned) {
      const version = (await call(who, "GET", versioned[1]!)).body?.data?.version;
      if (typeof version === "string") body = { ...(body as Record<string, unknown> | undefined), expected_version: version };
    }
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

  async function upload(who: Person, processId: string, documentType: string): Promise<Reply> {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "documento.pdf");
    form.set("entity_type", "custody_document");
    form.set("entity_id", processId);
    form.set("document_type", documentType);
    return call(who, "POST", "/attachments", form);
  }
  const document = async (processId: string, type = "oficio", who = people.supervisor): Promise<string> =>
    (await ok(`arranjo: anexar ${type}`, upload(who, processId, type), 201)).data.id;

  type Vehicle = {
    readonly org?: Org; readonly status?: string; readonly days?: number; readonly profile?: string; readonly yard?: string;
    readonly paid?: boolean; readonly removal?: number | null; readonly tow?: { readonly charged: number; readonly now: number };
    readonly seizure?: { readonly report?: string; readonly authority?: string };
  };
  /** Veículo no pátio com a cobrança do guincho; `tow`: a tarifa que vale hoje; `days`: dias completos desde a entrada. */
  async function vehicle(options: Vehicle = {}): Promise<string> {
    const org = options.org ?? a;
    const state = options.status ?? "ACTIVE_CUSTODY";
    const processId = await one(
      // A quitação de balcão (recibo v2) exige identificação completa: proprietário, placa, modelo e cor.
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, vehicle_model, vehicle_color, owner_name, status, entered_at, origin_authority, incident_report_number, authority_case_number)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'Modelo', 'Cinza', 'Proprietario Teste', $5, $6, 'Órgão', $7, $8) RETURNING id`,
      org.tenantId, options.profile ?? org.profile, options.yard ?? org.yardX, `SAI${String(++plates).padStart(4, "0")}`, state,
      state === "IN_REMOVAL" ? null : new Date(Date.now() - (options.days ?? 0) * DAY - HOUR), options.seizure?.report ?? null, options.seizure?.authority ?? null);
    if (options.removal === null) return processId;
    let service: string | null = null;
    if (options.tow) {
      service = await one(`INSERT INTO service_catalog (tenant_id, name, service_type) VALUES ($1::uuid, $2, 'reboque') RETURNING id`, org.tenantId, `Guincho ${plates}`);
      await run(
        `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, currency, origin, status, is_active)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'Guincho', $4, 'BRL', 'teste', 'active', true)`, org.tenantId, org.table, service, options.tow.now);
    }
    const amount = options.tow?.charged ?? options.removal ?? 150;
    await run(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency, service_catalog_id)
       VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, $3, $3, 'BRL', $4::uuid)`, org.tenantId, processId, amount, service);
    if (options.paid ?? true) await settle(processId);
    return processId;
  }
  const settle = (processId: string) => run(`UPDATE process_charges SET settled_at = now() WHERE process_id = $1::uuid AND settled_at IS NULL`, processId);

  async function spot(yardId: string, processId?: string, org = a): Promise<string> {
    const area = await one(`INSERT INTO yard_areas (tenant_id, yard_id, kind, name) VALUES ($1::uuid, $2::uuid, 'BLOCK', $3) RETURNING id`, org.tenantId, yardId, randomUUID().slice(0, 8));
    return one(
      `INSERT INTO yard_spots (tenant_id, area_id, code, status, current_process_id) VALUES ($1::uuid, $2::uuid, 'V-1', $3, $4::uuid) RETURNING id`,
      org.tenantId, area, processId ? "OCCUPIED" : "FREE", processId ?? null);
  }
  const spotOf = async (id: string) => (await query(`SELECT status, current_process_id FROM yard_spots WHERE id = $1::uuid`, id))[0];

  const exit = (who: Person, processId: string, body: Record<string, unknown> = {}) => call(who, "POST", `/impound-processes/${processId}/exits`, {
    destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Saída de teste", ...body,
  });
  const release = async (processId: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> => ({
    document_id: extra.document_id ?? await document(processId), document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-77/2026", ...extra,
  });
  const order = (processId: string, extra: Record<string, unknown> = {}) =>
    release(processId, { document_kind: "WRITTEN_ORDER", issuer_name: "Quem mandou", issuer_body: "Órgão de trânsito", ...extra });
  const report = (processId: string, extra: Record<string, unknown> = {}) =>
    release(processId, { destination_type: "THEFT_REPORT", document_kind: "POLICE_REPORT", authority_reference: "BO 9911/2026", issuer_body: "1ª Delegacia", ...extra });

  const act = async (processId: string): Promise<any> => (await query(`SELECT * FROM process_exits WHERE process_id = $1::uuid`, processId))[0];
  const statusOf = async (processId: string): Promise<string> => (await query(`SELECT status FROM impound_processes WHERE id = $1::uuid`, processId))[0].status;
  const charges = async () => (await import("../../src/modules/charging/charge.service.js")).createDefaultChargeService();
  const dueCents = async (processId: string): Promise<number> => (await (await charges()).getPublicSummary(a.tenantId, processId)).totalDueCents;
  const checkedLegacy = (processId: string, who: Person) => run(
    `INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, note, checked_by) VALUES ($1::uuid, $2::uuid, 'divergent', 'Semente', $3::uuid)`,
    who.tenantId, processId, who.userId);
  const mapLegacy = (processId: string) => run(
    `INSERT INTO legacy_record_maps (tenant_id, source_system, source_table, source_key, source_key_normalized, target_model, target_id, relation_type, import_batch_id, updated_at)
     VALUES ($1::uuid, 'patio_legacy', 'veiculos', $2::text, $2::text, 'ImpoundProcess', ($2::text)::uuid, '1:1', $3::uuid, now())`, a.tenantId, processId, a.batch);
  const renajud = (processId: string) => one(
    `INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
     VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Restrição de trânsito', 'MANUAL', now() - interval '1 day') RETURNING id`, a.tenantId, processId);

  /** Tudo o que uma saída ou uma troca de vaga poderia gravar no veículo. */
  const snapshot = async (processId: string) => (await query(
    `SELECT (SELECT p::text FROM impound_processes p WHERE p.id = $1::uuid) AS process,
            (SELECT md5(string_agg(c::text, '|' ORDER BY c.id)) FROM process_charges c WHERE c.process_id = $1::uuid) AS charges,
            (SELECT count(*)::int FROM process_exits WHERE process_id = $1::uuid) AS exits,
            (SELECT count(*)::int FROM custody_events WHERE process_id = $1::uuid) AS events,
            (SELECT string_agg(s.id::text, '|' ORDER BY s.id) FROM yard_spots s WHERE s.current_process_id = $1::uuid) AS spots`, processId))[0];

  async function refused(label: string, processId: string, attempt: () => Promise<Reply>, expected: readonly [number, string]): Promise<void> {
    const before = await snapshot(processId);
    assert.deepEqual(reason(await attempt()), expected, label);
    assert.deepEqual(await snapshot(processId), before, `${label}: a recusa não grava`);
  }

  /** Segura o processo, deixa os pedidos chegarem à trava na ordem dada e solta. */
  const whileLocked = (processId: string, steps: ReadonlyArray<() => Promise<any>>, middle?: (tx: any) => Promise<void>) =>
    whileRowLocked("impound_processes", processId, steps, middle);
  const whileSpotLocked = (spotId: string, steps: ReadonlyArray<() => Promise<any>>) => whileRowLocked("yard_spots", spotId, steps);
  async function whileRowLocked(table: "impound_processes" | "yard_spots", rowId: string, steps: ReadonlyArray<() => Promise<any>>, middle?: (tx: any) => Promise<void>): Promise<any[]> {
    const pending: Promise<any>[] = [];
    await locker.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(`SELECT id FROM ${table} WHERE id = $1::uuid FOR UPDATE`, rowId);
      for (const [index, step] of steps.entries()) {
        const task = step();
        let done = false;
        void task.then(() => { done = true; }, () => { done = true; });
        pending.push(task);
        const deadline = Date.now() + 30_000;
        while (!done && (await countBlockedStatements(admin, { applicationName, fragment: "" })) < index + 1) {
          assert.ok(Date.now() < deadline, `o pedido ${index + 1} não chegou à trava`);
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
      }
      await middle?.(tx);
    }, { maxWait: 60_000, timeout: 60_000 });
    return Promise.all(pending);
  }
  const deadlocks = async (): Promise<number> =>
    Number((await query(`SELECT deadlocks::text AS n FROM pg_stat_database WHERE datname = current_database()`))[0].n);
  const noServerError = (label: string, replies: readonly Reply[]) => {
    for (const reply of replies) assert.ok(reply.status < 500, `${label}: ${reply.status} ${JSON.stringify(reply.body)}`);
  };
  // ── T-06 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const both = <T,>(round: number, steps: readonly T[]): T[] => (round % 2 === 0 ? [...steps] : [...steps].reverse());
  const left = async (id: string) => (await statusOf(id)) === "TRANSFERRED_OUT";

  // ── Troca de pátio: trajeto, chamado do órgão, alcance sob a trava e corridas ─────────────────────────────────────
  const start = (who: Person, processId: string, auth: Record<string, unknown>, toSpot: string, yard = a.yardY) =>
    exit(who, processId, { ...auth, destination_type: "SAME_TENANT_YARD", destination_yard_id: yard, destination_spot_id: toSpot });
  const arrivalBody = async (processId: string, transferId: string) => {
    const [shown] = await query<{ vehicle_plate: string | null; to_spot_id: string; code: string }>(`
      SELECT p.vehicle_plate, t.to_spot_id, s.code FROM yard_transfers t
      JOIN impound_processes p ON p.tenant_id = t.tenant_id AND p.id = t.process_id
      JOIN yard_spots s ON s.tenant_id = t.tenant_id AND s.id = t.to_spot_id
      WHERE t.tenant_id = $1::uuid AND t.process_id = $2::uuid AND t.id = $3::uuid
    `, a.tenantId, processId, transferId);
    assert.ok(shown);
    return {
      plate_confirmed: true, confirmed_plate: shown.vehicle_plate, confirmed_spot_id: shown.to_spot_id,
      confirmed_spot_code: shown.code, client_action_id: randomUUID(),
    };
  };
  const confirmArrival = (who: Person, processId: string, transferId: string, body: Record<string, unknown>) =>
    call(who, "POST", `/impound-processes/${processId}/yard-transfers/${transferId}/receive`, body);
  const receiveTransfer = async (who: Person, processId: string, transferId: string) =>
    confirmArrival(who, processId, transferId, await arrivalBody(processId, transferId));
  const cancelTransfer = (who: Person, processId: string, transferId: string) =>
    call(who, "POST", `/impound-processes/${processId}/yard-transfers/${transferId}/cancel`, { reason: "Viagem cancelada" });
  const transfersOf = (processId: string) => query<{ id: string; status: string; to_spot_id: string }>(
    `SELECT id, status, to_spot_id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid ORDER BY created_at, id`, a.tenantId, processId);
  const yardOf = async (processId: string) => (await query<{ yard_id: string }>(`SELECT yard_id FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.yard_id;
  const heldSpots = async (processId: string) => (await query<{ id: string }>(`SELECT id FROM yard_spots WHERE current_process_id = $1::uuid ORDER BY id`, processId)).map((row) => row.id);
  /** Veículo já em trajeto de X para Y. */
  async function inTransit(options: Vehicle = {}) {
    const processId = await vehicle(options);
    const fromSpot = await spot(a.yardX, processId);
    const toSpot = await spot(a.yardY);
    const started = await ok("arranjo: iniciar a troca", start(people.supervisor, processId, await order(processId), toSpot), 201);
    return { processId, fromSpot, toSpot, transferId: started.data.id as string };
  }

  if (group === "disputas") {
    registerDisputes();
  } else {
    registerFlows();
  }

  function registerFlows() {
    test("a troca reserva somente a vaga de destino e libera a origem", async () => {
      const { processId, fromSpot, toSpot } = await inTransit();
      assert.deepEqual(await spotOf(fromSpot), { status: "FREE", current_process_id: null });
      assert.deepEqual(await spotOf(toSpot), { status: "OCCUPIED", current_process_id: processId });
      assert.deepEqual(await heldSpots(processId), [toSpot]);
    });

    // ── T-01 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
    // Suplemento DB de T-TP-01/14: a ação e a tentativa de exclusão atravessam as rotas HTTP.
    test("troca conserva a passagem e retém o documento que a autorizou", async () => {
      const processId = await vehicle();
      const fromSpot = await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      const auth = await order(processId);
      const before = (await query(`SELECT yard_id, status, entered_at, frozen_at, daily_paid_stop_at, branch_id
        FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, processId))[0];
      await ok("iniciar troca", exit(people.supervisor, processId, { ...auth, destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: toSpot }), 201);
      const after = (await query(`SELECT yard_id, status, entered_at, frozen_at, daily_paid_stop_at, branch_id
        FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, processId))[0];
      assert.deepEqual(after, before, "a troca ainda não muda a passagem nem seus marcos de cobrança");
      assert.deepEqual(await spotOf(fromSpot), { status: "FREE", current_process_id: null });
      assert.deepEqual(await spotOf(toSpot), { status: "OCCUPIED", current_process_id: processId });
      const transfers = await query(`SELECT from_yard_id, to_yard_id, from_spot_id, to_spot_id, status, authorization_document_id
        FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, a.tenantId, processId);
      assert.deepEqual(transfers, [{ from_yard_id: a.yardX, to_yard_id: a.yardY, from_spot_id: fromSpot,
        to_spot_id: toSpot, status: "IN_TRANSIT", authorization_document_id: auth.document_id }]);
      const exits = await query<{ n: number }>(`SELECT count(*)::int AS n FROM process_exits
        WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, a.tenantId, processId);
      assert.equal(exits[0]!.n, 0, "troca não fabrica ato de saída");
      const events = await query<{ phase: string }>(`SELECT payload->>'phase' AS phase FROM custody_events
        WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND type = 'YARD_TRANSFER'`, a.tenantId, processId);
      assert.deepEqual(events, [{ phase: "started" }]);
      const deletion = await call(people.supervisor, "DELETE", `/attachments/${String(auth.document_id)}`);
      assert.deepEqual(reason(deletion), [409, "attachment_supports_release"]);
      const attachment = await query<{ deleted_at: Date | null }>(`SELECT deleted_at FROM attachments
        WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, auth.document_id);
      assert.deepEqual(attachment, [{ deleted_at: null }]);
    });

    // T-TP-17 DB complementar: preço do guincho mudou, mas nem a troca nem sua recusa lançam diferença.
    test("troca e valor confirmado divergente não reajustam o guincho", async () => {
      for (const confirmed of [undefined, "1.00"]) {
        const processId = await vehicle({ tow: { charged: 200, now: 260 } });
        const destinationSpot = await spot(a.yardY);
        const auth = await order(processId);
        const adjustmentCount = async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM process_charges
          WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND kind = 'ADJUSTMENT'`, a.tenantId, processId))[0]!.n;
        assert.equal(await adjustmentCount(), 0);
        assert.equal(await dueCents(processId), 0);
        const result = await exit(people.supervisor, processId, { ...auth, destination_type: "SAME_TENANT_YARD",
          destination_yard_id: a.yardY, destination_spot_id: destinationSpot,
          ...(confirmed === undefined ? {} : { confirmed_debt_amount: confirmed }) });
        assert.deepEqual(reason(result), confirmed === undefined ? [201, undefined] : [409, "exit_debt_changed"]);
        assert.equal(await adjustmentCount(), 0, "a recusa e a troca não lançam reajuste");
        assert.equal(await dueCents(processId), 0, "guincho quitado continua quitado");
        const rows = await query<{ status: string }>(`SELECT status FROM yard_transfers
          WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, a.tenantId, processId);
        assert.deepEqual(rows, confirmed === undefined ? [{ status: "IN_TRANSIT" }] : []);
      }
    });

    // T-TP-08 DB complementar: quem alcança só o destino confere e recebe o mesmo processo.
    test("destino confere placa e confirma a chegada da troca", async () => {
      const processId = await vehicle();
      const fromSpot = await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      await ok("iniciar", exit(people.supervisor, processId, { ...(await order(processId)), destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: toSpot }), 201);
      const transfer = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid
        AND process_id = $2::uuid AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
      const before = (await query(`SELECT status, entered_at, frozen_at, daily_paid_stop_at, branch_id FROM impound_processes
        WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, processId))[0];
      const confirmed = await arrivalBody(processId, transfer.id);
      const receive = (who: Person, plate: boolean) =>
        confirmArrival(who, processId, transfer.id, { ...confirmed, plate_confirmed: plate });
      assert.deepEqual(reason(await receive(people.supervisor, true)), [404, "not_found"]);
      assert.deepEqual(reason(await receive(people.supervisorY, false)), [422, "plate_confirmation_required"]);
      assert.equal((await query<{ yard_id: string }>(`SELECT yard_id FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.yard_id, a.yardX);
      await ok("receber com alcance apenas no destino", receive(people.supervisorY, true), 200);
      const after = (await query(`SELECT status, entered_at, frozen_at, daily_paid_stop_at, branch_id FROM impound_processes
        WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, processId))[0];
      assert.deepEqual(after, before);
      assert.equal((await query<{ yard_id: string }>(`SELECT yard_id FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.yard_id, a.yardY);
      assert.deepEqual(await spotOf(fromSpot), { status: "FREE", current_process_id: null });
      assert.deepEqual(await spotOf(toSpot), { status: "OCCUPIED", current_process_id: processId });
      const closed = await query<{ status: string; plate_confirmed: boolean; closed_by: string }>(`SELECT status, plate_confirmed, closed_by
        FROM yard_transfers WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, transfer.id);
      assert.deepEqual(closed, [{ status: "RECEIVED", plate_confirmed: true, closed_by: people.supervisorY.userId }]);
    });

    // T-TP-09 DB complementar: cancelar mantém o processo na origem, sem vaga, e desocupa o destino.
    test("cancelamento mantém a custódia de origem e libera a reserva", async () => {
      const processId = await vehicle();
      const fromSpot = await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      await ok("iniciar", exit(people.supervisor, processId, { ...(await order(processId)), destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: toSpot }), 201);
      const transfer = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid
        AND process_id = $2::uuid AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
      const cancel = (who: Person) => call(who, "POST", `/impound-processes/${processId}/yard-transfers/${transfer.id}/cancel`,
        { reason: "Caminhão não saiu" });
      assert.deepEqual(reason(await cancel(people.supervisorY)), [404, "not_found"]);
      assert.deepEqual(await spotOf(toSpot), { status: "OCCUPIED", current_process_id: processId });
      await ok("cancelar na origem", cancel(people.supervisor), 200);
      assert.equal((await query<{ yard_id: string }>(`SELECT yard_id FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.yard_id, a.yardX);
      assert.deepEqual(await spotOf(fromSpot), { status: "FREE", current_process_id: null });
      assert.deepEqual(await spotOf(toSpot), { status: "FREE", current_process_id: null });
      const closed = await query<{ status: string; closed_by: string }>(`SELECT status, closed_by FROM yard_transfers
        WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, transfer.id);
      assert.deepEqual(closed, [{ status: "CANCELLED", closed_by: people.supervisor.userId }]);
    });

    // T-TP-12 DB complementar: Renajud bloqueia tanto o começo como a chegada, não o cancelamento.
    test("restrição de trânsito bloqueia troca e chegada, mas permite cancelar", async () => {
      const blocked = await vehicle();
      const blockedFrom = await spot(a.yardX, blocked);
      const blockedTo = await spot(a.yardY);
      await renajud(blocked);
      const startBlocked = await exit(people.supervisor, blocked, { ...(await order(blocked)), destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: blockedTo });
      assert.deepEqual(reason(startBlocked), [409, "exit_blocked_by_renajud"]);
      assert.deepEqual(await spotOf(blockedFrom), { status: "OCCUPIED", current_process_id: blocked });
      assert.deepEqual(await spotOf(blockedTo), { status: "FREE", current_process_id: null });
      assert.deepEqual(await query(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, a.tenantId, blocked), []);

      const processId = await vehicle();
      await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      await ok("iniciar", exit(people.supervisor, processId, { ...(await order(processId)), destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: toSpot }), 201);
      const transfer = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid
        AND process_id = $2::uuid AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
      await renajud(processId);
      const receive = () => receiveTransfer(people.supervisorY, processId, transfer.id);
      assert.deepEqual(reason(await receive()), [409, "exit_blocked_by_renajud"]);
      assert.deepEqual(await spotOf(toSpot), { status: "OCCUPIED", current_process_id: processId });
      assert.equal((await query<{ yard_id: string }>(`SELECT yard_id FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.yard_id, a.yardX);
      assert.deepEqual(await query(`SELECT status FROM yard_transfers WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, transfer.id), [{ status: "IN_TRANSIT" }]);
      await ok("cancelar com restrição", call(people.supervisor, "POST", `/impound-processes/${processId}/yard-transfers/${transfer.id}/cancel`,
        { reason: "Viagem cancelada" }), 200);
      assert.deepEqual(await spotOf(toSpot), { status: "FREE", current_process_id: null });
      assert.equal((await query<{ yard_id: string }>(`SELECT yard_id FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.yard_id, a.yardX);
    });

    // T-TP-13 DB complementar: a outra organização usa as rotas com sua própria sessão.
    test("outra organização não lista, recebe nem cancela a troca", async () => {
      const processId = await vehicle();
      await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      await ok("iniciar", exit(people.supervisor, processId, { ...(await order(processId)), destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: toSpot }), 201);
      const transfer = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid
        AND process_id = $2::uuid AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
      const plate = (await query<{ vehicle_plate: string }>(`SELECT vehicle_plate FROM impound_processes
        WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, processId))[0]!.vehicle_plate;
      const visible = await call(people.supervisorY, "GET", "/impound-processes/yard-transfers?status=in_transit");
      assert.equal(visible.status, 200);
      assert.ok(JSON.stringify(visible.body).includes(plate), "controle: o destino alcança a troca");
      const other = await call(people.gestorB, "GET", "/impound-processes/yard-transfers?status=in_transit");
      assert.equal(other.status, 200);
      assert.equal(JSON.stringify(other.body).includes(plate), false);
      assert.equal(JSON.stringify(other.body).includes(transfer.id), false);
      assert.deepEqual(reason(await call(people.gestorB, "POST", `/impound-processes/${processId}/yard-transfers/${transfer.id}/receive`,
        { plate_confirmed: true })), [404, "not_found"]);
      assert.deepEqual(reason(await call(people.gestorB, "POST", `/impound-processes/${processId}/yard-transfers/${transfer.id}/cancel`,
        { reason: "Viagem cancelada" })), [404, "not_found"]);
      assert.deepEqual(await query(`SELECT status FROM yard_transfers WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, transfer.id), [{ status: "IN_TRANSIT" }]);
      assert.deepEqual(await spotOf(toSpot), { status: "OCCUPIED", current_process_id: processId });
      assert.equal((await query<{ yard_id: string }>(`SELECT yard_id FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.yard_id, a.yardX);
    });

    // T-TP-20 DB complementar: o vínculo impeditivo é o lote ativo, não um edital antigo.
    test("lote ativo impede troca; retirado e edital antigo não impedem", async () => {
      const processId = await vehicle();
      const fromSpot = await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      const event = await one(`INSERT INTO auction_events (tenant_id, name, auction_on, status, client_action_id, created_by, updated_by)
        VALUES ($1::uuid, 'Evento', (now() + interval '10 days')::date, 'DRAFT', $2::uuid, $3::uuid, $3::uuid) RETURNING id`,
        a.tenantId, randomUUID(), people.supervisor.userId);
      const lot = await one(`INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by)
        VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4::uuid, $4::uuid) RETURNING id`,
        a.tenantId, event, processId, people.supervisor.userId);
      const body = { ...(await order(processId)), destination_type: "SAME_TENANT_YARD", destination_yard_id: a.yardY, destination_spot_id: toSpot };
      assert.deepEqual(reason(await exit(people.supervisor, processId, body)), [409, "yard_transfer_lot_active"]);
      assert.deepEqual(await spotOf(fromSpot), { status: "OCCUPIED", current_process_id: processId });
      assert.deepEqual(await spotOf(toSpot), { status: "FREE", current_process_id: null });
      assert.deepEqual(await query(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, a.tenantId, processId), []);
      await run(`UPDATE auction_lots SET withdrawn_at = now(), withdrawn_by = $3::uuid, withdraw_reason = 'Retirado'
        WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, lot, people.supervisor.userId);
      await ok("lote retirado", exit(people.supervisor, processId, body), 201);
      assert.deepEqual(await spotOf(toSpot), { status: "OCCUPIED", current_process_id: processId });

      const returned = await vehicle();
      const returnedTo = await spot(a.yardY);
      await run(`INSERT INTO auction_edicts (tenant_id, process_id, event_id, round_number, status)
        VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 'DESIGNATED')`, a.tenantId, returned, event);
      await ok("edital antigo", exit(people.supervisor, returned, { ...(await order(returned)), destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: returnedTo }), 201);
      assert.deepEqual(await spotOf(returnedTo), { status: "OCCUPIED", current_process_id: returned });
    });

    // T-TP-05 DB complementar: saldo aberto acompanha a passagem e a parada de quem quitou sobrevive à chegada.
    test("troca leva saldo e preserva a parada da diária quitada", async () => {
      for (const paid of [false, true]) {
        const processId = await vehicle({ days: 3, paid: false });
        const accrued = await (await charges()).accrueProcess(a.tenantId, processId, new Date(), people.supervisor.userId);
        assert.equal(accrued.errors, 0);
        assert.equal(accrued.accrued, 3);
        if (paid) {
          await settle(processId);
          await run(`UPDATE impound_processes SET daily_paid_stop_at = now(), daily_paid_stop_recorded_at = now()
            WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, processId);
        }
        const beforeDue = await dueCents(processId);
        assert.equal(paid ? beforeDue === 0 : beforeDue > 0, true);
        const before = (await query(`SELECT entered_at, daily_paid_stop_at, daily_paid_stop_recorded_at FROM impound_processes
          WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, processId))[0];
        const count = async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM process_charges
          WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND kind = 'DAILY'`, a.tenantId, processId))[0]!.n;
        const beforeDays = await count();
        const toSpot = await spot(a.yardY);
        await ok("iniciar", exit(people.supervisor, processId, { ...(await order(processId)), destination_type: "SAME_TENANT_YARD",
          destination_yard_id: a.yardY, destination_spot_id: toSpot }), 201);
        assert.equal(await dueCents(processId), beforeDue);
        const transfer = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid
          AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
        await ok("receber", receiveTransfer(people.supervisorY, processId, transfer.id), 200);
        assert.equal(await dueCents(processId), beforeDue);
        assert.deepEqual((await query(`SELECT entered_at, daily_paid_stop_at, daily_paid_stop_recorded_at FROM impound_processes
          WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, processId))[0], before);
        if (paid) {
          const later = await (await charges()).accrueProcess(a.tenantId, processId, new Date(Date.now() + 5 * DAY), people.supervisor.userId);
          assert.equal(later.errors, 0);
          assert.equal(await count(), beforeDays);
          assert.equal(await dueCents(processId), 0);
        }
      }
    });

    // T-TP-06 DB complementar: os dias e o teto seguem a entrada original, também depois da chegada.
    test("troca não reinicia diárias nem o teto de cento e oitenta", async () => {
      const processId = await vehicle({ days: 179, paid: false });
      const count = async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM process_charges
        WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND kind = 'DAILY'`, a.tenantId, processId))[0]!.n;
      const first = await (await charges()).accrueProcess(a.tenantId, processId, new Date(), people.supervisor.userId);
      assert.equal(first.errors, 0);
      assert.equal(await count(), 179);
      const entry = (await query<{ entered_at: Date }>(`SELECT entered_at FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.entered_at;
      const toSpot = await spot(a.yardY);
      await ok("iniciar", exit(people.supervisor, processId, { ...(await order(processId)), destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: toSpot }), 201);
      const transfer = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid
        AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
      await ok("receber", receiveTransfer(people.supervisorY, processId, transfer.id), 200);
      const later = await (await charges()).accrueProcess(a.tenantId, processId, new Date(Date.now() + 3 * DAY), people.supervisor.userId);
      assert.equal(later.errors, 0);
      assert.equal(await count(), 180);
      assert.deepEqual((await query<{ entered_at: Date }>(`SELECT entered_at FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.entered_at, entry);
      const sequences = await query<{ period_seq: number }>(`SELECT period_seq FROM process_charges WHERE tenant_id = $1::uuid
        AND process_id = $2::uuid AND kind = 'DAILY' ORDER BY period_seq`, a.tenantId, processId);
      assert.deepEqual(sequences.map((row) => row.period_seq), Array.from({ length: 180 }, (_, index) => index + 1));
    });

    // T-TP-15 DB complementar: história imutável, uma aberta por processo e nova troca após recebimento.
    test("trocas anteriores permanecem e só uma pode estar aberta", async () => {
      const processId = await vehicle();
      await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      await ok("primeira troca", exit(people.supervisor, processId, { ...(await order(processId)), destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: toSpot }), 201);
      const first = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid
        AND process_id = $2::uuid AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
      await assert.rejects(() => run(`INSERT INTO yard_transfers (id, tenant_id, process_id, from_yard_id, to_yard_id, from_spot_id,
        to_spot_id, status, authorization_document_id, authorization_document_kind, authorization_reference,
        authorization_issuer_name, authorization_issuer_body, reason, debt_open_amount, debt_snapshot, created_by)
        SELECT gen_random_uuid(), tenant_id, process_id, from_yard_id, to_yard_id, from_spot_id, to_spot_id, status,
        authorization_document_id, authorization_document_kind, authorization_reference, authorization_issuer_name,
        authorization_issuer_body, reason, debt_open_amount, debt_snapshot, created_by FROM yard_transfers WHERE id = $1::uuid`, first.id),
        (error: unknown) => String(error).includes("yard_transfers_one_open_per_process"));
      await ok("receber primeira", receiveTransfer(people.supervisorY, processId, first.id), 200);
      const closed = (await query(`SELECT status, reason, closed_at, closed_by FROM yard_transfers WHERE id = $1::uuid`, first.id))[0];
      assert.equal(closed.status, "RECEIVED");
      await assert.rejects(() => run(`UPDATE yard_transfers SET reason = 'Alterado' WHERE id = $1::uuid`, first.id));
      await assert.rejects(() => run(`DELETE FROM yard_transfers WHERE id = $1::uuid`, first.id));
      assert.deepEqual((await query(`SELECT status, reason, closed_at, closed_by FROM yard_transfers WHERE id = $1::uuid`, first.id))[0], closed);
      const backSpot = await spot(a.yardX);
      const doc = await document(processId, "oficio", people.supervisorY);
      await ok("segunda troca", exit(people.supervisorY, processId, { document_kind: "WRITTEN_ORDER", document_id: doc,
        authority_reference: "OFICIO-2", issuer_name: "Autoridade", issuer_body: "Orgao", destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardX, destination_spot_id: backSpot }), 201);
      const history = await query<{ id: string; status: string }>(`SELECT id, status FROM yard_transfers
        WHERE tenant_id = $1::uuid AND process_id = $2::uuid ORDER BY created_at, id`, a.tenantId, processId);
      assert.equal(history.length, 2);
      assert.equal(history.find((row) => row.id === first.id)?.status, "RECEIVED");
      assert.equal(history.filter((row) => row.status === "IN_TRANSIT").length, 1);
    });

    // T-TP-18 DB complementar: após receber, a liberação usa o guincho da filial de entrada.
    test("liberação após troca reconcilia guincho pela filial de entrada", async () => {
      const processId = await vehicle({ tow: { charged: 200, now: 260 } });
      await spot(a.yardX, processId);
      const entryBranch = (await query<{ branch_id: string }>(`SELECT branch_id FROM yards WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, a.yardX))[0]!.branch_id;
      const suffix = randomUUID();
      const destinationBranch = await one(`INSERT INTO branches (tenant_id, name, code, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`,
        a.tenantId, `Filial destino ${suffix}`, suffix);
      const destinationYard = await one(`INSERT INTO yards (tenant_id, branch_id, name, address, timezone, active)
        VALUES ($1::uuid, $2::uuid, $3, 'Rua', 'America/Sao_Paulo', true) RETURNING id`, a.tenantId, destinationBranch, `Destino ${suffix}`);
      const toSpot = await spot(destinationYard);
      const serviceId = (await query<{ service_catalog_id: string }>(`SELECT service_catalog_id FROM process_charges
        WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND kind = 'REMOVAL'`, a.tenantId, processId))[0]!.service_catalog_id;
      for (const [branchId, price] of [[entryBranch, 200], [destinationBranch, 900]] as const) {
        const table = await one(`INSERT INTO price_tables (tenant_id, branch_id, name, currency, version, status, is_active)
          VALUES ($1::uuid, $2::uuid, $3, 'BRL', 1, 'published', true) RETURNING id`, a.tenantId, branchId, `Tabela ${randomUUID()}`);
        await run(`INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, currency, origin, status, is_active)
          VALUES ($1::uuid, $2::uuid, $3::uuid, 'Guincho', $4, 'BRL', 'test', 'active', true)`, a.tenantId, table, serviceId, price);
      }
      await ok("iniciar", exit(people.admin, processId, { ...(await order(processId)), destination_type: "SAME_TENANT_YARD",
        destination_yard_id: destinationYard, destination_spot_id: toSpot }), 201);
      const transfer = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid
        AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
      await ok("receber", receiveTransfer(people.admin, processId, transfer.id), 200);
      const adjustments = async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM process_charges
        WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND kind = 'ADJUSTMENT'`, a.tenantId, processId))[0]!.n;
      assert.equal(await adjustments(), 0);
      await ok("abrir liberação", call(people.admin, "POST", `/impound-processes/${processId}/release/start`, recipientForStart), 201);
      assert.equal(await adjustments(), 0, "o valor da filial de destino não pode gerar diferença de guincho");
      assert.equal(await dueCents(processId), 0);
    });

    // T-TP-19 DB complementar: a referência da diária não troca de data ao mudar o fuso do pátio.
    test("data da diária após chegada usa fuso do pátio de entrada", async () => {
      const entryZone = "Pacific/Kiritimati";
      const destinationZone = "America/Adak";
      const localDate = (instant: Date, zone: string) => {
        const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
        const part = (kind: string) => parts.find((item) => item.type === kind)!.value;
        return `${part("year")}-${part("month")}-${part("day")}`;
      };
      let entered = new Date(Date.now() - 49 * 60 * 60 * 1000);
      let third = new Date(entered.getTime() + 2 * DAY);
      if (localDate(third, entryZone) === localDate(third, destinationZone)) {
        entered = new Date(entered.getTime() - 2 * 60 * 60 * 1000);
        third = new Date(entered.getTime() + 2 * DAY);
      }
      assert.notEqual(localDate(third, entryZone), localDate(third, destinationZone), "controle: os fusos precisam produzir datas distintas");
      const branchId = (await query<{ branch_id: string }>(`SELECT branch_id FROM yards WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, a.yardX))[0]!.branch_id;
      const yard = async (zone: string) => one(`INSERT INTO yards (tenant_id, branch_id, name, address, timezone, active)
        VALUES ($1::uuid, $2::uuid, $3, 'Rua', $4, true) RETURNING id`, a.tenantId, branchId, `Fuso ${randomUUID()}`, zone);
      const fromYard = await yard(entryZone);
      const toYard = await yard(destinationZone);
      const processId = await vehicle({ paid: false });
      await run(`UPDATE impound_processes SET yard_id = $3::uuid, entered_at = $4::timestamptz
        WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, processId, fromYard, entered);
      await spot(fromYard, processId);
      const toSpot = await spot(toYard);
      const initial = await (await charges()).accrueProcess(a.tenantId, processId, new Date(), people.admin.userId);
      assert.equal(initial.errors, 0);
      assert.equal(initial.accrued, 2);
      const doc = await document(processId, "oficio", people.admin);
      await ok("iniciar", exit(people.admin, processId, { document_kind: "WRITTEN_ORDER", document_id: doc,
        authority_reference: "OFICIO-3", issuer_name: "Autoridade", issuer_body: "Orgao", destination_type: "SAME_TENANT_YARD",
        destination_yard_id: toYard, destination_spot_id: toSpot }), 201);
      const transfer = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid
        AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
      await ok("receber", receiveTransfer(people.admin, processId, transfer.id), 200);
      const later = await (await charges()).accrueProcess(a.tenantId, processId, new Date(entered.getTime() + 73 * 60 * 60 * 1000), people.admin.userId);
      assert.equal(later.errors, 0);
      const rows = await query<{ period_seq: number; ref_date: string }>(`SELECT period_seq, ref_date::text AS ref_date FROM process_charges
        WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND kind = 'DAILY' ORDER BY period_seq`, a.tenantId, processId);
      assert.equal(rows.length, 3);
      assert.deepEqual(rows.map((row) => row.period_seq), [1, 2, 3]);
      assert.equal(rows[2]!.ref_date, localDate(third, entryZone));
      assert.notEqual(rows[2]!.ref_date, localDate(third, destinationZone));
      // Controles complementares das mesmas fontes usadas pelo relatório e pelo recibo.
      const { YardTransferReader } = await import("../../src/modules/impound/impound-yard-transfer.js");
      const [{ PrismaReportRepository }, { loadSettlementReceiptSourcesInTx }, { withTenantRls }] = await Promise.all([
        import("../../src/modules/reports/report.repository.js"), import("../../src/modules/charging/charge-prisma.repository.js"),
        import("../../src/database/rls.js"),
      ]);
      const report = await new PrismaReportRepository(role!.client as never).listStock({ tenantId: a.tenantId, recorte: "estoque", now: new Date() });
      const row = report.processes.find((item) => item.processId === processId);
      assert.ok(row);
      assert.equal(row.timezone, entryZone);
      assert.equal(row.yardId, toYard, "o relatório ainda descreve o pátio atual");
      const receiptSources = await withTenantRls(role!.client as never, a.tenantId,
        async (tx) => loadSettlementReceiptSourcesInTx(tx, a.tenantId, processId, [],
          await new YardTransferReader(tx).entryTimezone(a.tenantId, processId)));
      assert.equal(receiptSources.yardTimezone, entryZone);
      assert.equal(receiptSources.branch?.branchId, branchId);
    });

    // T-DIARIA-ENTRADA DB complementar: tabela da filial de entrada continua valendo depois da chegada.
    test("diária após a troca usa tarifa da filial do pátio de entrada", async () => {
      const makeYard = async (value: number) => {
        const suffix = randomUUID();
        const branchId = await one(`INSERT INTO branches (tenant_id, name, code, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`,
          a.tenantId, `Filial ${suffix}`, suffix);
        const yardId = await one(`INSERT INTO yards (tenant_id, branch_id, name, address, timezone, active)
          VALUES ($1::uuid, $2::uuid, $3, 'Rua', 'America/Sao_Paulo', true) RETURNING id`, a.tenantId, branchId, `Pátio ${suffix}`);
        const serviceId = (await query<{ daily_service_catalog_id: string }>(`SELECT daily_service_catalog_id FROM jurisdiction_profiles
          WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, a.profile))[0]!.daily_service_catalog_id;
        const table = await one(`INSERT INTO price_tables (tenant_id, branch_id, name, currency, version, status, is_active)
          VALUES ($1::uuid, $2::uuid, $3, 'BRL', 1, 'published', true) RETURNING id`, a.tenantId, branchId, `Tabela ${suffix}`);
        await run(`INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, currency, origin, status, is_active, billing_mode)
          VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária', $4, 'BRL', 'test', 'active', true, 'DAILY')`, a.tenantId, table, serviceId, value);
        return { branchId, yardId };
      };
      const origin = await makeYard(11);
      const destination = await makeYard(99);
      const processId = await vehicle({ yard: origin.yardId });
      await spot(origin.yardId, processId);
      const toSpot = await spot(destination.yardId);
      const entered = (await query<{ entered_at: Date }>(`SELECT entered_at FROM impound_processes WHERE id = $1::uuid`, processId))[0]!.entered_at;
      const doc = await document(processId, "oficio", people.admin);
      await ok("iniciar", exit(people.admin, processId, { document_kind: "WRITTEN_ORDER", document_id: doc,
        authority_reference: "OFICIO-4", issuer_name: "Autoridade", issuer_body: "Orgao", destination_type: "SAME_TENANT_YARD",
        destination_yard_id: destination.yardId, destination_spot_id: toSpot }), 201);
      const transfer = (await query<{ id: string }>(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid
        AND status = 'IN_TRANSIT'`, a.tenantId, processId))[0]!;
      await ok("receber", receiveTransfer(people.admin, processId, transfer.id), 200);
      const accrued = await (await charges()).accrueProcess(a.tenantId, processId, new Date(entered.getTime() + 25 * HOUR), people.admin.userId);
      assert.equal(accrued.errors, 0);
      assert.equal(accrued.accrued, 1);
      const rows = await query<{ unit_amount: string; total_amount: string }>(`SELECT unit_amount::text, total_amount::text FROM process_charges
        WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND kind = 'DAILY'`, a.tenantId, processId);
      assert.deepEqual(rows, [{ unit_amount: "11.00", total_amount: "11.00" }]);
      assert.equal(await dueCents(processId), 1100);
    });

    // T-TP-02 DB complementar: a mesma permissão da saída e o recorte da origem são obrigatórios.
    test("início exige transição, aprovação e alcance da origem", async () => {
      const processId = await vehicle();
      const fromSpot = await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      const body = { ...(await order(processId)), destination_type: "SAME_TENANT_YARD", destination_yard_id: a.yardY, destination_spot_id: toSpot };
      for (const who of [people.operador, people.liberacao, people.negado]) {
        assert.deepEqual(reason(await exit(who, processId, body)), [403, "exit_authorization_required"]);
        assert.deepEqual(await spotOf(fromSpot), { status: "OCCUPIED", current_process_id: processId });
        assert.deepEqual(await spotOf(toSpot), { status: "FREE", current_process_id: null });
      }
      assert.deepEqual(reason(await exit(people.supervisorY, processId, body)), [404, "not_found"]);
      assert.deepEqual(await query(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, a.tenantId, processId), []);
      await ok("supervisor da origem", exit(people.supervisor, processId, body), 201);
      assert.deepEqual(await spotOf(toSpot), { status: "OCCUPIED", current_process_id: processId });
    });

    // T-TP-03 DB complementar: documento, referência e separação de funções também valem para a troca.
    test("troca exige documento e motivo para quem conferiu sozinho", async () => {
      const processId = await vehicle();
      const fromSpot = await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      const body = { ...(await order(processId)), destination_type: "SAME_TENANT_YARD", destination_yard_id: a.yardY, destination_spot_id: toSpot };
      for (const [override, expected] of [
        [{ document_id: undefined }, [422, "release_document_required"]],
        [{ authority_reference: " " }, [422, "authority_reference_required"]],
        [{ document_kind: "POLICE_REPORT" }, [422, "exit_document_kind_mismatch"]],
      ] as const) {
        assert.deepEqual(reason(await exit(people.supervisor, processId, { ...body, ...override })), expected);
        assert.deepEqual(await spotOf(fromSpot), { status: "OCCUPIED", current_process_id: processId });
        assert.deepEqual(await spotOf(toSpot), { status: "FREE", current_process_id: null });
      }
      await checkedLegacy(processId, people.supervisor);
      assert.deepEqual(reason(await exit(people.supervisor, processId, body)), [409, "release_second_person_required"]);
      assert.deepEqual(await query(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, a.tenantId, processId), []);
      await ok("motivo", exit(people.supervisor, processId, { ...body, same_person_reason: LEGACY_REASON }), 201);
      const rows = await query<{ same_person_reason: string; authorization_document_id: string }>(`SELECT same_person_reason, authorization_document_id
        FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, a.tenantId, processId);
      assert.deepEqual(rows, [{ same_person_reason: LEGACY_REASON, authorization_document_id: body.document_id }]);
    });

    // T-TP-04 DB complementar: destino deve ser ativo, da organização, diferente e conter a vaga escolhida.
    test("início rejeita destino inválido sem alterar ocupação", async () => {
      const processId = await vehicle();
      const fromSpot = await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      const otherSpot = await spot(a.yardX);
      const entryBranch = (await query<{ branch_id: string }>(`SELECT branch_id FROM yards WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, a.yardX))[0]!.branch_id;
      const inactiveYard = await one(`INSERT INTO yards (tenant_id, branch_id, name, address, active)
        VALUES ($1::uuid, $2::uuid, $3, 'Rua', false) RETURNING id`, a.tenantId, entryBranch, `Inativo ${randomUUID()}`);
      const inactiveSpot = await spot(inactiveYard);
      const body = await order(processId);
      for (const [yardId, spotId, expected] of [
        [a.yardX, fromSpot, [422, "destination_yard_invalid"]],
        [inactiveYard, inactiveSpot, [404, "destination_yard_not_found"]],
        [b.yardX, toSpot, [404, "destination_yard_not_found"]],
        [a.yardY, otherSpot, [400, "destination_spot_yard_mismatch"]],
      ] as const) {
        assert.deepEqual(reason(await exit(people.supervisor, processId, { ...body, destination_type: "SAME_TENANT_YARD",
          destination_yard_id: yardId, destination_spot_id: spotId })), expected);
        assert.deepEqual(await spotOf(fromSpot), { status: "OCCUPIED", current_process_id: processId });
        assert.deepEqual(await spotOf(toSpot), { status: "FREE", current_process_id: null });
        assert.deepEqual(await query(`SELECT id FROM yard_transfers WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, a.tenantId, processId), []);
      }
      await ok("destino válido", exit(people.supervisor, processId, { ...body, destination_type: "SAME_TENANT_YARD",
        destination_yard_id: a.yardY, destination_spot_id: toSpot }), 201);
    });

    test("operador nao tira o veiculo por destino nenhum", async () => {
      // Lista escrita à mão: quem o banco deixa autorizar a saída.
      const holders = await query(
        `SELECT r.key FROM roles r WHERE r.tenant_id IS NULL AND r.key NOT IN ('super_admin', 'platform_admin')
            AND (SELECT count(DISTINCT p.key) FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                  WHERE rp.role_id = r.id AND p.key IN ('impound:transition', 'release:approve')) = 2 ORDER BY r.key`);
      assert.deepEqual(holders.map((row) => row.key), ["legacy_unit_manager", "legacy_yard_supervisor", "manager", "tenant_admin"]);

      for (const state of ["ACTIVE_CUSTODY", "RELEASED_FOR_REPAIR"]) {
        const processId = await vehicle({ status: state });
        await spot(a.yardX, processId);
        const spotY = await spot(a.yardY);
        const body = await order(processId);
        for (const who of [people.operador, people.liberacao, people.negado]) {
          for (const destination_type of ["AUTHORITY", "SAME_TENANT_YARD", "REPAIR", "THEFT_REPORT", "OTHER"]) {
            await refused(`${who.name} · ${destination_type} · ${state}`, processId,
              () => exit(who, processId, { ...body, destination_type, destination_yard_id: a.yardY, destination_spot_id: spotY }), [403, "exit_authorization_required"]);
          }
        }
        assert.equal(await statusOf(processId), state);
      }
      for (const who of [people.supervisor, people.gestorUnidade, people.gestor, people.admin]) {
        const processId = await vehicle();
        await ok(`${who.name} autoriza com documento`, exit(who, processId, await release(processId)), 201);
      }
    });

    // ── T-02 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
    test("T-G01-db: a saída com documento aceita a diária de valor zero", async () => {
      const processId = await vehicle({ removal: null });
      await run(
        `INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount, currency)
         VALUES ($1::uuid, $2::uuid, 'DAILY', 1, CURRENT_DATE, 1, 0, 0, 'BRL')`, a.tenantId, processId);
      assert.equal(await dueCents(processId), 0);
      await ok("saída documentada sem débito", exit(people.supervisor, processId, {
        ...(await release(processId)), confirmed_debt_amount: "0.00",
      }), 201);
      const row = await act(processId);
      assert.deepEqual(
        [Number(row.debt_open_amount), row.debt_snapshot.debtsSettled, row.debt_snapshot.openCount],
        [0, true, 0],
      );
    });

    test("quem autoriza precisa do documento, e as travas de hoje continuam (documento)", async () => {
      const processId = await vehicle();
      const other = await vehicle();
      const foreign = await vehicle({ org: b });
      const good = await release(processId);
      const documents = {
        ausente: undefined, "não é identificador": "abc", inexistente: randomUUID(), "de outro veículo": await document(other),
        "de outra organização": await document(foreign, "oficio", people.gestorB), "de outro tipo": await document(processId, "crlv"),
      };
      for (const [label, document_id] of Object.entries(documents)) {
        await refused(label, processId, () => exit(people.supervisor, processId, { ...good, document_id }), [422, "release_document_required"]);
      }
      const pending = await document(processId);
      await run(`UPDATE attachments SET status = 'pending_review' WHERE id = $1::uuid`, pending);
      await refused("não guardado", processId, () => exit(people.supervisor, processId, { ...good, document_id: pending }), [422, "release_document_required"]);
      const deleted = await document(processId);
      assert.ok((await call(people.supervisor, "DELETE", `/attachments/${deleted}`)).status < 300);
      await refused("apagado", processId, () => exit(people.supervisor, processId, { ...good, document_id: deleted }), [422, "release_document_required"]);
      for (const authority_reference of [undefined, "", "   "]) {
        await refused("sem número", processId, () => exit(people.supervisor, processId, { ...good, authority_reference }), [422, "authority_reference_required"]);
      }
      for (const document_kind of [undefined, "OFICIO", "POLICE_REPORT"]) {
        await refused(`tipo ${document_kind}`, processId, () => exit(people.supervisor, processId, { ...good, document_kind, issuer_body: "1ª Delegacia" }), [422, "exit_document_kind_mismatch"]);
      }
      await refused("fora do pátio", processId, () => exit(people.supervisorY, processId, good), [404, "not_found"]);
      await refused("outra organização", processId, () => exit(people.gestorB, processId, good), [404, "not_found"]);

      const done = await ok("sai", exit(people.supervisor, processId, good), 201);
      assert.equal(done.data.authorizationDocumentKind, "RELEASE_DOCUMENT");
      for (const field of ["debtOpenAmount", "debtSnapshot", "authorization", "authorizationReference", "authorizationIssuerName", "samePersonReason"]) {
        assert.equal(field in done.data, false, `a resposta não traz ${field}`);
      }
      assert.equal(JSON.stringify(done).includes("OF-77"), false);
      const row = await act(processId);
      assert.deepEqual(
        [row.created_by, row.authorization_document_id, row.authorization_document_kind, row.authorization_reference, row.authorization_issuer_name, row.same_person_reason, Number(row.debt_open_amount)],
        [people.supervisor.userId, good.document_id, "RELEASE_DOCUMENT", "OF-77/2026", null, null, 0]);
      const audits = await query(`SELECT metadata::text AS text FROM audit_logs WHERE action = 'impound.exit_to_other_destination' AND entity_id = $1`, row.id);
      assert.equal(audits.length, 1);
      assert.match(audits[0].text, /"authorized": ?true/);
      assert.equal(/OF-77|Saída de teste/.test(audits[0].text), false, "a auditoria não leva número nem motivo");

      assert.deepEqual(reason(await call(people.supervisor, "DELETE", `/attachments/${good.document_id}`)), [409, "attachment_supports_release"], "o documento da saída não se apaga");
    });

    test("quem autoriza precisa do documento, e as travas de hoje continuam (duas pessoas e alcance)", async () => {
      const processId = await vehicle();
      await checkedLegacy(processId, people.supervisor);
      const body = await release(processId);
      for (const same_person_reason of [undefined, "", "ab", "... ---", "a".repeat(501)]) {
        await refused("conferiu e não escreveu o motivo", processId, () => exit(people.supervisor, processId, { ...body, same_person_reason }), [409, "release_second_person_required"]);
      }
      await ok("com motivo", exit(people.supervisor, processId, { ...body, same_person_reason: LEGACY_REASON }), 201);
      assert.equal((await act(processId)).same_person_reason, LEGACY_REASON);

      const second = await vehicle();
      await checkedLegacy(second, people.supervisor);
      await ok("outra pessoa", exit(people.supervisor2, second, await release(second, { same_person_reason: LEGACY_REASON })), 201);
      assert.equal((await act(second)).same_person_reason, null, "o motivo só fica quando foi preciso");

      // A pessoa perde o pátio depois do portão da rota e antes da trava.
      const third = await vehicle();
      const moved = await person(a, "Mudou de patio", ["legacy_yard_supervisor"], [a.yardX]);
      await tokenOf(moved);
      const thirdBody = await release(third);
      const [reply] = await whileLocked(third, [() => exit(moved, third, thirdBody)], (tx) => setReach(a.tenantId, moved.userId, [a.yardY], tx));
      assert.deepEqual(reason(reply), [404, "not_found"]);
      assert.equal(await statusOf(third), "ACTIVE_CUSTODY");
    });

    test("quem autoriza precisa do documento, e as travas de hoje continuam (furto)", async () => {
      const processId = await vehicle({ paid: false, seizure: { report: "BO-123.456/2026", authority: "AP 77/26" } });
      const good = await report(processId);
      const tries: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
        ["ofício sem dizer que é boletim", { document_kind: "RELEASE_DOCUMENT" }, "exit_document_kind_mismatch"],
        ["ordem escrita no furto", { document_kind: "WRITTEN_ORDER", issuer_name: "Quem" }, "exit_document_kind_mismatch"],
        ["sem número", { authority_reference: "" }, "authority_reference_required"],
        ["sem delegacia", { issuer_body: " " }, "police_report_station_required"],
        ["o boletim da apreensão", { authority_reference: "BO-123.456/2026" }, "police_report_is_seizure_number"],
        ["o mesmo, escrito de outro jeito", { authority_reference: "bo 123456 2026" }, "police_report_is_seizure_number"],
        ["o ofício da apreensão", { authority_reference: "ap-77.26" }, "police_report_is_seizure_number"],
        ["boletim em outro destino", { destination_type: "OTHER" }, "exit_document_kind_mismatch"],
        ["mandado como boletim", { document_id: await document(processId, "mandado") }, "release_document_required"],
      ];
      for (const [label, change, why] of tries) {
        await refused(label, processId, () => exit(people.supervisor, processId, { ...good, ...change }), [422, why]);
      }
      await ok("furto completo sai devendo", exit(people.supervisor, processId, good), 201);
      const row = await act(processId);
      assert.deepEqual(
        [row.destination_type, row.authorization_document_kind, row.authorization_reference, row.authorization_issuer_body, row.authorization_issuer_name, Number(row.debt_open_amount)],
        ["THEFT_REPORT", "POLICE_REPORT", "BO 9911/2026", "1ª Delegacia", null, 150]);
      assert.equal(await dueCents(processId), 15_000, "a dívida continua no processo");

      // Limite declarado: sem número de apreensão na ficha, não há com o que comparar. O resto continua exigido.
      const blank = await vehicle({ paid: false });
      await ok("ficha sem número de apreensão", exit(people.supervisor, blank, await report(blank)), 201);
    });

    test("quem autoriza precisa do documento, e as travas de hoje continuam (outras travas)", async () => {
      for (const bodyOf of [order, report]) {
        const attempt = async (label: string, id: string, expected: readonly [number, string]) => {
          const body = await bodyOf(id);
          await refused(`${label} · ${body.document_kind}`, id, () => exit(people.supervisor, id, body), expected);
        };
        const restricted = await vehicle();
        await renajud(restricted);
        await attempt("Renajud", restricted, [409, "exit_blocked_by_renajud"]);
        const held = await vehicle({ status: "JUDICIAL_HOLD" });
        await run(
          `INSERT INTO impound_holds (tenant_id, process_id, origin_status, foundation, created_by, updated_at) VALUES ($1::uuid, $2::uuid, 'ACTIVE_CUSTODY', 'Ordem', $3::uuid, now())`,
          a.tenantId, held, people.gestor.userId);
        await attempt("bloqueio", held, [409, "impound_exit_held"]);
        for (const [state, why] of [
          ["AUCTION_ELIGIBLE", "exit_blocked_by_active_auction"], ["LOTTED", "exit_blocked_by_active_auction"],
          ["RELEASE_IN_PROGRESS", "exit_blocked_by_active_release"], ["AUCTION_CLOSED", "exit_requires_auction_pickup"],
        ] as const) await attempt(state, await vehicle({ status: state }), [409, why]);
        const unchecked = await vehicle();
        await mapLegacy(unchecked);
        await attempt("conferência do antigo", unchecked, [409, "legacy_billed_period_unconfirmed"]);
      }
      // A ordem judicial é outra porta: o Operador registra devendo, e agora só com o mandado do veículo anexado
      // (B-SAIDA-JUDICIAL-MANDADO). Sem o documento de autorização de liberação — a trava da saída por outro destino
      // não se aplica aqui.
      const court = await vehicle({ paid: false });
      const judicial = await ok("ordem judicial", call(people.operador, "POST", `/impound-processes/${court}/judicial-exit`, {
        court_case_number: "0001234-55.2026", court_name: "1ª Vara", officer_name: "Oficial", officer_functional_id: "123", order_reference: "Mandado 9", exit_at: new Date().toISOString(), document_id: await document(court, "mandado"),
      }), 201);
      assert.equal("authorizationDocumentKind" in judicial.data, false);
      assert.deepEqual([await statusOf(court), (await act(court)).authorization_document_id], ["RELEASED_BY_COURT", null]);
    });

    // ── T-03 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
    test("T-CONTRATO33 · 409 exit_debt_changed mantém só o débito devido e o reenvio não duplica", async (t) => {
      for (const kind of ["judicial", "outro destino"] as const) {
        await t.test(kind, async (caseTest) => {
          const judicial = kind === "judicial";
          // Guincho de 200,00 já pago, tarifa atual de 260,00 e três períodos completos de 100,00.
          const processId = await vehicle({ days: 3, tow: { charged: 200, now: 260 } });
          const spotId = await spot(a.yardX, processId);
          const body = { confirmed_debt_amount: "0.00", exit_at: new Date().toISOString() };
          const request = judicial
            ? { ...body, document_id: await document(processId, "mandado"), court_case_number: "0001",
                court_name: "1ª Vara", officer_name: "Oficial de teste", officer_functional_id: "M1", order_reference: "Mandado 1" }
            : { ...(await order(processId)), ...body };
          const attempt = () => judicial
            ? call(people.gestor, "POST", `/impound-processes/${processId}/judicial-exit`, request)
            : exit(people.supervisor, processId, request);
          const where = { tenant_id: a.tenantId, process_id: processId };
          const readCharges = (): Promise<ProcessCharge[]> => admin.processCharge.findMany({
            where, orderBy: [{ kind: "asc" }, { period_seq: "asc" }, { id: "asc" }],
          });
          const chargeShape = (line: ProcessCharge) =>
            [line.kind, line.period_seq, line.total_amount.toFixed(2)];
          const original = await readCharges();
          assert.deepEqual(original.map(chargeShape), [["REMOVAL", null, "200.00"]]);
          const removal = original[0]!;
          assert.ok(removal.settled_at);
          assert.equal(await dueCents(processId), 0);
          const readCustody = () => admin.impoundProcess.findFirstOrThrow({
            where: { tenant_id: a.tenantId, id: processId },
            select: { status: true, frozen_at: true, daily_paid_stop_at: true, yard_id: true },
          });
          const before = await readCustody();
          const spotBefore = await spotOf(spotId);
          const events = () => admin.custodyEvent.findMany({ where, orderBy: { seq: "asc" }, select: { id: true, type: true } });
          const beforeEvents = await events();
          const dailyLines = [1, 2, 3].map((period) => ["DAILY", period, "100.00"]);
          const expected = judicial ? dailyLines : [["ADJUSTMENT", null, "60.00"], ...dailyLines];

          const assertRefusalWithoutExit = async () => {
            assert.deepEqual(reason(await attempt()), [409, "exit_debt_changed"]);
            assert.deepEqual(await readCustody(), before, "custódia e congelamento permanecem iguais");
            assert.equal(await admin.processExit.count({ where }), 0);
            assert.equal(await admin.impoundProcessDocument.count({ where }), 0, "sem termo emitido");
            assert.deepEqual(await spotOf(spotId), spotBefore, "a vaga continua ocupada");
          };
          await assertRefusalWithoutExit();
          const afterFirst = await readCharges();
          assert.deepEqual(afterFirst.find((line) => line.id === removal.id), removal, "guincho original intacto");
          const newLines = afterFirst.filter((line) => line.id !== removal.id);
          assert.deepEqual(newLines.map(chargeShape), expected);
          assert.ok(newLines.every((line) => line.settled_at === null), "lançamentos em aberto");
          if (!judicial) assert.equal(newLines[0]!.adjustment_of_charge_id, removal.id, "reajuste vinculado ao guincho");
          const afterEvents = await events();
          const dailyEvents = ["CHARGE_ACCRUAL", "CHARGE_ACCRUAL", "CHARGE_ACCRUAL"];
          assert.deepEqual(
            afterEvents.slice(beforeEvents.length).map((event: { type: string }) => event.type),
            judicial ? dailyEvents : [...dailyEvents, "ADJUSTMENT"],
            "a trilha registra apenas os lançamentos de cobrança",
          );
          const expectedDue = judicial ? 30_000 : 36_000;
          assert.equal(await dueCents(processId), expectedDue);

          await assertRefusalWithoutExit();
          assert.deepEqual(await readCharges(), afterFirst, "repetir o mesmo 409 preserva as linhas e seus IDs");
          assert.deepEqual(await events(), afterEvents, "repetir o mesmo 409 não duplica a trilha de cobrança");
          assert.equal(await dueCents(processId), expectedDue);
          caseTest.diagnostic(`2 × 409 exit_debt_changed; novas linhas ${JSON.stringify(expected)}; saldo ${expectedDue} centavos; 0 ato e 0 termo`);
        });
      }
    });

    test("para fora so quitado ou com ordem escrita (diarias)", async () => {
      const debts: readonly [number, string] = [409, "exit_debts_unsettled"];
      const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
      // Guincho 50,00 pago e três diárias vencidas de 100,00 que ninguém lançou.
      const processId = await vehicle({ days: 3, removal: 50 });
      const body = await release(processId);
      assert.deepEqual(reason(await exit(people.supervisor, processId, body)), debts, "dia vencido não lançado conta");
      assert.equal(await dueCents(processId), 30_000, "a recusa deixou os três dias no extrato");
      assert.deepEqual(reason(await exit(people.supervisor, processId, body)), debts);
      assert.equal(await dueCents(processId), 30_000, "repetir não duplica");
      await settle(processId);
      await ok("quitado sai", exit(people.supervisor, processId, { ...body, exit_at: daysAgo(2) }), 201);
      const [closed] = await query(
        `SELECT p.frozen_at, e.recorded_at, e.exit_at FROM impound_processes p JOIN process_exits e ON e.process_id = p.id WHERE p.id = $1::uuid`, processId);
      assert.equal(closed.frozen_at.getTime(), closed.recorded_at.getTime(), "o congelamento é a hora do registro");
      assert.ok(closed.exit_at < closed.recorded_at, "a data digitada fica no ato");

      const past = await vehicle({ days: 3 });
      assert.deepEqual(reason(await exit(people.supervisor, past, await release(past, { exit_at: daysAgo(3) }))), debts, "saída digitada três dias atrás não apaga diária");
      assert.equal(await dueCents(past), 30_000);

      // Ordem judicial com data de três dias atrás: o ato leva as diárias apuradas até o registro, e o congelamento é a hora dele.
      const court = await vehicle({ days: 3 });
      const mandate = await document(court, "mandado");
      const offered = await ok("a ficha oferece o documento desta passagem", call(people.gestor, "GET", `/impound-processes/${court}`), 200);
      assert.deepEqual(offered.data.exitDocuments.map((item: any) => [item.id, item.documentType]), [[mandate, "mandado"]]);
      await ok("ordem judicial retroativa", call(people.gestor, "POST", `/impound-processes/${court}/judicial-exit`, {
        court_case_number: "0001", court_name: "1ª Vara", officer_name: "Oficial de teste", officer_functional_id: "M1",
        order_reference: "Mandado 1", document_id: mandate, exit_at: daysAgo(3),
      }), 201);
      const [judged] = await query(
        `SELECT p.frozen_at, e.recorded_at, e.exit_at, e.debt_open_amount FROM impound_processes p JOIN process_exits e ON e.process_id = p.id WHERE p.id = $1::uuid`, court);
      assert.equal(Number(judged.debt_open_amount), 300, "a data digitada não apaga diária");
      assert.equal(judged.frozen_at.getTime(), judged.recorded_at.getTime());
      assert.ok(judged.exit_at < judged.recorded_at);
      const reread = await ok("a ficha reaberta traz o ato", call(people.gestor, "GET", `/impound-processes/${court}`), 200);
      assert.deepEqual([reread.data.exitAct.document.id, reread.data.exitAct.debtOpenAmount, reread.data.exitAct.kind], [mandate, "300.00", "JUDICIAL"]);
      assert.ok(reread.data.exitAct.document.uploadedByName, "quem enviou o documento");
      assert.equal("exitDocuments" in reread.data, false);

      const partial = await vehicle({ paid: false });
      await run(
        `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency, settled_at)
         VALUES ($1::uuid, $2::uuid, 'ADDITIONAL', 1, 10, 10, 'BRL', now())`, a.tenantId, partial);
      const partialBody = await release(partial);
      await refused("pago em parte", partial, () => exit(people.supervisor, partial, partialBody), debts);

      const nothing = await vehicle({ removal: null });
      const nothingBody = await release(nothing);
      await refused("sem cobrança nenhuma", nothing, () => exit(people.supervisor, nothing, nothingBody), [409, "exit_no_charges_posted"]);
      const legacy = await vehicle({ removal: null, days: 2 });
      await mapLegacy(legacy);
      await run(
        `INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, legacy_billed_through, other_charges, checked_by)
         VALUES ($1::uuid, $2::uuid, 'confirmed', CURRENT_DATE, 'none', $3::uuid)`, a.tenantId, legacy, people.gestor.userId);
      await ok("pagou tudo no antigo", exit(people.supervisor, legacy, await release(legacy)), 201);

      const unpriced = await vehicle({ days: 2, profile: a.profileNoTariff });
      for (const bodyOf of [release, order]) {
        const unpricedBody = await bodyOf(unpriced);
        await refused("sem tarifa", unpriced, () => exit(people.supervisor, unpriced, unpricedBody), [409, "charges_missing"]);
      }
    });

    test("para fora so quitado ou com ordem escrita (ordem)", async () => {
      const processId = await vehicle({ days: 3, removal: 50, paid: false });
      const good = await order(processId);
      for (const [label, change, why] of [
        ["sem nome", { issuer_name: undefined }, "order_issuer_required"], ["sem órgão", { issuer_body: "" }, "order_issuer_required"],
        ["só o nome e o órgão, sem o documento", { document_id: undefined }, "release_document_required"],
      ] as const) {
        await refused(label, processId, () => exit(people.supervisor, processId, { ...good, ...change }), [422, why]);
      }
      await ok("ordem completa sai devendo", exit(people.supervisor, processId, { ...good, destination_type: "AUTHORITY" }), 201);
      const row = await act(processId);
      assert.deepEqual(
        [Number(row.debt_open_amount), row.authorization_issuer_name, row.authorization_issuer_body, row.debt_snapshot.debtsSettled, row.debt_snapshot.openCount],
        [350, "Quem mandou", "Órgão de trânsito", false, 4]);
      assert.equal(await dueCents(processId), 35_000, "a dívida segue inteira no processo");

      // Diária dispensada e desconto parcial: o valor do ato é o da tela de débitos.
      const reduced = await vehicle({ days: 2, removal: 50, paid: false });
      await (await charges()).accrueProcess(a.tenantId, reduced, new Date());
      const [first] = await query(`SELECT id FROM process_charges WHERE process_id = $1::uuid AND kind = 'DAILY' ORDER BY period_seq`, reduced);
      const [removal] = await query(`SELECT id FROM process_charges WHERE process_id = $1::uuid AND kind = 'REMOVAL'`, reduced);
      for (const [target, amount] of [[first.id, -100], [removal.id, -20]] as const) {
        await run(
          `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency, adjustment_of_charge_id, created_by)
           VALUES ($1::uuid, $2::uuid, 'ADJUSTMENT', 1, abs($3::numeric), $3::numeric, 'BRL', $4::uuid, $5::uuid)`, a.tenantId, reduced, amount, target, people.gestor.userId);
      }
      const shown = await dueCents(reduced);
      assert.equal(shown, 13_000);
      await ok("ordem com desconto", exit(people.supervisor, reduced, await order(reduced)), 201);
      assert.equal(Math.round(Number((await act(reduced)).debt_open_amount) * 100), shown);
    });

    async function refusedDebtChanged(processId: string, body: Record<string, unknown>) {
      assert.deepEqual(reason(await exit(people.supervisor, processId, body)), [409, "exit_debt_changed"]);
    }

    test("para fora so quitado ou com ordem escrita (guincho)", async () => {
      const risen = { charged: 200, now: 260 };
      const processId = await vehicle({ tow: risen });
      const body = await release(processId);
      for (const attempt of [1, 2]) {
        assert.deepEqual(reason(await exit(people.supervisor, processId, body)), [409, "exit_debts_unsettled"], `tentativa ${attempt}`);
        assert.equal(await dueCents(processId), 6_000, "o extrato passa a dever 60,00, uma vez só");
      }
      await ok("o caixa recebe a diferença", call(people.liberacao, "POST", `/impound-processes/${processId}/charges/settle`, {
        account_id: a.account, payment_method: "cash", amount: "60.00", client_action_id: randomUUID(),
      }), 200);
      await ok("paga a diferença, sai", exit(people.supervisor, processId, body), 201);

      for (const bodyOf of [order, report]) {
        const owing = await vehicle({ tow: risen });
        await ok("sai devendo", exit(people.supervisor, owing, await bodyOf(owing)), 201);
        const row = await act(owing);
        assert.deepEqual([Number(row.debt_open_amount), row.debt_snapshot.towIncreasePosted, await dueCents(owing)], [60, "60.00", 6_000]);
      }
      // Valor conferido na tela diferente do apurado na hora: não sai, e a diferença fica no extrato para conferir de novo.
      const changed = await vehicle({ tow: risen });
      const confirmed = await order(changed);
      await refusedDebtChanged(changed, { ...confirmed, confirmed_debt_amount: "0.00" });
      assert.equal(await dueCents(changed), 6_000, "o extrato mostra o valor novo");
      await ok("confirmado o valor novo, sai", exit(people.supervisor, changed, { ...confirmed, confirmed_debt_amount: "60.00" }), 201);

      const fallen = await vehicle({ tow: { charged: 200, now: 150 } });
      await ok("tarifa caiu", exit(people.supervisor, fallen, await release(fallen)), 201);
      assert.deepEqual([Number((await act(fallen)).debt_open_amount), await dueCents(fallen)], [0, 0]);

      // Outra saída concluiu entre a recusa e o lançamento: nada entra num processo encerrado.
      const { RlsPrismaImpoundRepository } = await import("../../src/modules/impound/impound-prisma.repository.js");
      const late = await vehicle({ tow: risen });
      await run(`UPDATE impound_processes SET status = 'TRANSFERRED_OUT' WHERE id = $1::uuid`, late);
      await new RlsPrismaImpoundRepository(role!.client as never).postRefusedExitDebt({
        tenantId: a.tenantId, processId: late, actorId: people.supervisor.userId, occurredAt: new Date(), includeRemoval: true,
      });
      assert.equal(await dueCents(late), 0);
    });

    // ── T-04 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
    test("reparo e outro patio tem o caminho certo, e quem esta fora volta", async () => {
      const processId = await vehicle();
      const free = await spot(a.yardY);
      const body = await order(processId);
      for (const who of [people.supervisor, people.gestorUnidade, people.gestor, people.admin]) {
        await refused(`${who.name}: reparo`, processId, () => exit(who, processId, { ...body, destination_type: "REPAIR" }), [409, "repair_uses_release_flow"]);
        await refused(`${who.name}: o próprio pátio não é troca`, processId,
          () => exit(who, processId, { ...body, destination_type: "SAME_TENANT_YARD", destination_yard_id: a.yardX, destination_spot_id: free }), [422, "destination_yard_invalid"]);
      }
      assert.equal((await spotOf(free)).status, "FREE");

      // O reparo de verdade sai com autorização e volta ao mesmo processo.
      const repair = (step: string, extra: Record<string, unknown>) => call(people.liberacao, "POST", `/impound-processes/${processId}/release/for-repair/${step}`, extra);
      const contact = { recipient_name: "Oficina", recipient_phone: "11987654321", recipient_street: "Rua Um", repair_deadline: new Date(Date.now() + 10 * DAY).toISOString() };
      const drafted = await repair("start", contact);
      const documentId = await document(processId);
      await ok("autoriza", call(people.supervisor, "POST", `/impound-processes/${processId}/release/approve`, { authority_reference: "OF-1", document_id: documentId }), 200);
      const started = await repair("start", contact);
      assert.equal(await statusOf(processId), "RELEASED_FOR_REPAIR", JSON.stringify([drafted.body, started.body]));
      await refused("o documento do reparo não serve a outra saída", processId, () => exit(people.supervisor, processId, { ...body, document_id: documentId }), [422, "release_document_required"]);
      const back = await repair("return", { spot_id: await spot(a.yardX) });
      assert.equal(await statusOf(processId), "ACTIVE_CUSTODY", JSON.stringify(back.body));

      // Saiu como "Reparo" pela porta antiga (linha sem documento): volta como nova entrada, como hoje.
      const old = await vehicle({ status: "TRANSFERRED_OUT" });
      await run(
        `INSERT INTO process_exits (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, reason)
         VALUES ($1::uuid, $2::uuid, 'OTHER_DESTINATION', 'REPAIR', 'Reparo', now(), now(), 'Antiga')`, a.tenantId, old);
      const again = await call(people.gestor, "POST", `/impound-processes/${old}/reentry`, { reason: "NEW_REMOVAL", client_action_id: randomUUID() });
      assert.ok(again.status < 300, JSON.stringify(again.body));
    });

    // ── T-05 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
    test("ninguem muda de patio pela vaga", async () => {
      const closed: readonly [number, string] = [409, "yard_transfer_unavailable"];
      const assign = (who: Person, id: string, spot_id: string) => call(who, "POST", `/impound-processes/${id}/spot`, { spot_id });
      const move = (who: Person, id: string, from_spot_id: string, to_spot_id: string) => call(who, "POST", `/impound-processes/${id}/spot/move`, { from_spot_id, to_spot_id });
      const done = (label: string, reply: Reply) => assert.ok(reply.status < 300, `${label}: ${JSON.stringify(reply.body)}`);
      for (const who of [people.operadorDois, people.doisPatios, people.gestor, people.admin]) {
        for (const state of ["RECEPTION", "ACTIVE_CUSTODY", "AUCTION_CLOSED"]) {
          const id = await vehicle({ status: state });
          const [there, here] = [await spot(a.yardY), await spot(a.yardX, id)];
          await refused(`${who.name} · mover · ${state}`, id, () => move(who, id, here, there), closed);
          assert.deepEqual([(await spotOf(there)).status, (await spotOf(here)).current_process_id], ["FREE", id]);
          const loose = await vehicle({ status: state });
          await refused(`${who.name} · ocupar · ${state}`, loose, () => assign(who, loose, there), closed);
          assert.equal((await spotOf(there)).status, "FREE");
        }
      }
      // Em dois passos também não: desocupa aqui e tenta ocupar lá.
      const two = await vehicle();
      done("desocupa", await call(people.doisPatios, "DELETE", `/impound-processes/${two}/spot`, { spot_id: await spot(a.yardX, two) }));
      const beyond = await spot(a.yardY);
      await refused("ocupa lá", two, () => assign(people.doisPatios, two, beyond), closed);

      // O que continua: a primeira vaga, trocar de vaga no mesmo pátio e corrigir o pátio ainda em remoção.
      const [first, second] = [await spot(a.yardX), await spot(a.yardX)];
      done("primeira vaga", await assign(people.operador, two, first));
      done("mesmo pátio", await move(people.operador, two, first, second));
      const towing = await vehicle({ status: "IN_REMOVAL" });
      const [reserved, right] = [await spot(a.yardX, towing), await spot(a.yardY)];
      done("em remoção", await move(people.operadorDois, towing, reserved, right));
      assert.equal((await query(`SELECT yard_id::text AS id FROM impound_processes WHERE id = $1::uuid`, towing))[0].id, a.yardY);

      // A ordem dos motivos de hoje não muda.
      const restricted = await vehicle();
      const [mine, target, others] = [await spot(a.yardX, restricted), await spot(a.yardY), await spot(a.yardX, await vehicle())];
      await refused("vaga de outro veículo", restricted, () => move(people.doisPatios, restricted, others, target), [409, "spot_process_mismatch"]);
      await renajud(restricted);
      await refused("Renajud", restricted, () => move(people.doisPatios, restricted, mine, target), [409, "exit_blocked_by_renajud"]);
      await refused("pátio alheio", restricted, () => move(people.supervisor, restricted, mine, target), [404, "not_found"]);
      await refused("outra organização", restricted, () => move(people.gestorB, restricted, mine, target), [404, "not_found"]);
    });
    // T-TP-07 DB: cada porta, uma linha.
    test("em trajeto, cada porta que move o veículo responde a mesma recusa e nada muda", async () => {
      const { processId, fromSpot, toSpot, transferId } = await inTransit();
      const other = await spot(a.yardX);
      const otherInY = await spot(a.yardY);
      const auth = await order(processId);
      const path = `/impound-processes/${processId}`;
      const event = await one(`INSERT INTO auction_events (tenant_id, name, auction_on, status, client_action_id, created_by, updated_by)
        VALUES ($1::uuid, 'Evento do trajeto', (now() + interval '10 days')::date, 'DRAFT', $2::uuid, $3::uuid, $3::uuid) RETURNING id`,
        a.tenantId, randomUUID(), people.admin.userId);
      const doors: ReadonlyArray<readonly [string, () => Promise<Reply>]> = [
        ["saída para outro destino", () => exit(people.supervisor, processId, auth)],
        ["nova troca", () => start(people.supervisor, processId, auth, otherInY)],
        ["dar vaga", () => call(people.admin, "POST", `${path}/spot`, { spot_id: other })],
        ["mudar a vaga", () => call(people.admin, "POST", `${path}/spot/move`, { from_spot_id: toSpot, to_spot_id: otherInY })],
        ["tirar a vaga", () => call(people.admin, "DELETE", `${path}/spot`, { spot_id: toSpot })],
        ["abrir a liberação", () => call(people.admin, "POST", `${path}/release/start`, recipientForStart)],
        ["incluir em lote", () => call(people.admin, "POST", `/auction-events/${event}/lots`, { process_id: processId })],
      ];
      const answers: unknown[] = [];
      const before = await snapshot(processId);
      for (const [label, door] of doors) {
        answers.push([label, ...reason(await door())]);
        assert.deepEqual(await snapshot(processId), before, `${label}: a recusa não grava`);
      }
      assert.deepEqual(answers, doors.map(([label]) => [label, 409, "yard_transfer_in_transit"]));
      // Apto a leilão (depende antes das notificações) e inclusão em massa: a recusa é medida no repositório, sob a trava.
      const { createPrismaAuctionRepository, createPrismaAuctionEventRepository } = await import("../../src/modules/auction/auction-prisma.repository.js");
      const inTransitRefusal = (error: any) => { assert.equal(error.reason, "yard_transfer_in_transit"); return true; };
      await assert.rejects(async () => (await createPrismaAuctionRepository()).markEligibleAtomic({
        tenantId: a.tenantId, processId, expectedFrom: "ACTIVE_CUSTODY", actorId: people.admin.userId, occurredAt: new Date() } as never), inTransitRefusal);
      await assert.rejects(async () => (await createPrismaAuctionEventRepository()).addLots(a.tenantId, event, [processId], people.admin.userId, new Map()), inTransitRefusal);
      assert.deepEqual(await snapshot(processId), before);
      // Anular só chega à trava sem cobrança lançada.
      const { processId: mistaken } = await inTransit({ removal: null });
      await refused("anular", mistaken, () => call(people.gestorUnidade, "POST", `/impound-processes/${mistaken}/void`,
        { reason: "Lançado por engano", client_action_id: randomUUID() }), [409, "yard_transfer_in_transit"]);
      // A saída judicial só chega à trava com débito em aberto: outro veículo, também em trajeto.
      const { processId: court } = await inTransit({ paid: false });
      const mandate = await document(court, "mandado");
      await refused("saída judicial", court, () => call(people.gestor, "POST", `/impound-processes/${court}/judicial-exit`, {
        court_case_number: "0001234-55.2026", court_name: "1ª Vara", officer_name: "Oficial", officer_functional_id: "123",
        order_reference: "Mandado 9", exit_at: new Date().toISOString(), document_id: mandate }), [409, "yard_transfer_in_transit"]);
      assert.deepEqual([(await spotOf(fromSpot)).status, (await spotOf(other)).status, (await spotOf(otherInY)).status], ["FREE", "FREE", "FREE"]);

      // Bloqueio e desbloqueio judicial não movem o veículo: passam, e a chegada também.
      await ok("bloquear", call(people.gestor, "POST", `${path}/hold`, { foundation: "Ordem do juízo" }), 201);
      const freed = await call(people.gestor, "POST", `${path}/hold/release`, { reason: "Ordem revogada", document_reference: "Ofício 12" });
      assert.ok(freed.status < 300, JSON.stringify(freed.body));
      await ok("receber", receiveTransfer(people.supervisorY, processId, transferId), 200);
      await ok("depois da chegada a vaga muda", call(people.operadorDois, "POST", `${path}/spot/move`, { from_spot_id: toSpot, to_spot_id: otherInY }), 200);
    });

    // Decisão do dono: o chamado do órgão que ainda está aberto acompanha o veículo.
    test("a chegada leva o chamado aberto do órgão e deixa o encerrado e o de outra organização", async () => {
      const seed = async (org: Org, status: string, workOrderId?: string) => {
        const tag = randomUUID().slice(0, 8);
        // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
        const unit = await one(`INSERT INTO authority_units (tenant_id, kind, name)
          VALUES ($1::uuid, 'ORGAO', $2) RETURNING id`, org.tenantId, `Unidade ${tag}`);
        const credential = await one(`INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
          VALUES ($1::uuid, 'Órgão de teste', $2, 'scrypt$1024$8$1$c2FsdA$aGFzaA', $3::uuid) RETURNING id`, org.tenantId, `orgao-${tag}`, unit);
        const order = workOrderId ?? await one(`INSERT INTO work_orders (tenant_id, code, title, status) VALUES ($1::uuid, $2, 'Remoção', 'open') RETURNING id`, org.tenantId, `WO-${tag}`);
        const id = await one(`INSERT INTO authority_removal_requests (tenant_id, credential_id, work_order_id, plate, status, yard_id, received_at, received_by)
          VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::uuid, $7, $8::uuid) RETURNING id`, org.tenantId, credential, order, `T${tag.slice(0, 6).toUpperCase()}`, status, org.yardX,
          status === "RECEIVED" ? new Date() : null, status === "RECEIVED" ? people.admin.userId : null);
        return { id, order };
      };
      const yardOfCall = async (id: string) => (await query<{ yard_id: string }>(`SELECT yard_id FROM authority_removal_requests WHERE id = $1::uuid`, id))[0]!.yard_id;
      const open = await seed(a, "OPEN");
      const received = await seed(a, "RECEIVED", open.order);
      const done = await seed(a, "DISPATCHED", open.order);
      const unrelated = await seed(a, "OPEN");
      const foreign = await seed(b, "OPEN");

      const processId = await vehicle();
      await run(`UPDATE impound_processes SET service_order_id = $2::uuid WHERE id = $1::uuid`, processId, open.order);
      const toSpot = await spot(a.yardY);
      const begun = await ok("iniciar", start(people.supervisor, processId, await order(processId), toSpot), 201);
      assert.equal(await yardOfCall(open.id), a.yardX, "durante o trajeto o chamado segue no pátio de saída");
      await ok("receber", receiveTransfer(people.supervisorY, processId, begun.data.id), 200);
      assert.deepEqual(await Promise.all([open, received, done, unrelated, foreign].map((row) => yardOfCall(row.id))),
        [a.yardY, a.yardY, a.yardX, a.yardX, b.yardX]);
    });

    // T-TP-02 e T-TP-08 DB: o alcance vale na hora de gravar, não na hora do pedido.
    test("alcance retirado enquanto a troca espera a trava: ninguém inicia, recebe nem cancela", async () => {
      const processId = await vehicle();
      await spot(a.yardX, processId);
      const toSpot = await spot(a.yardY);
      const auth = await order(processId);
      const waiting = async (who: Person, home: string, elsewhere: string, step: () => Promise<Reply>) => {
        const before = await snapshot(processId);
        try {
          const [reply] = await whileLocked(processId, [step], () => setReach(a.tenantId, who.userId, [elsewhere]));
          assert.deepEqual(reason(reply), [404, "not_found"]);
          assert.deepEqual(await snapshot(processId), before);
        } finally {
          await setReach(a.tenantId, who.userId, [home]);
        }
      };
      await waiting(people.supervisor, a.yardX, a.yardY, () => start(people.supervisor, processId, auth, toSpot));
      assert.deepEqual(await transfersOf(processId), []);
      const begun = await ok("iniciar", start(people.supervisor, processId, auth, toSpot), 201);
      const id = begun.data.id as string;
      await waiting(people.supervisorY, a.yardY, a.yardX, () => receiveTransfer(people.supervisorY, processId, id));
      await waiting(people.supervisor, a.yardX, a.yardY, () => cancelTransfer(people.supervisor, processId, id));
      assert.deepEqual((await transfersOf(processId)).map((row) => row.status), ["IN_TRANSIT"]);
      await ok("receber", receiveTransfer(people.supervisorY, processId, id), 200);
    });

    // T-TP-18 DB, controle: a tarifa da filial de entrada sobe, e a diferença é a de quem não trocou, mesmo com duas trocas.
    test("guincho depois de duas trocas é o do pátio de entrada", async () => {
      const third = await one(`INSERT INTO branches (tenant_id, name, code, status) VALUES ($1::uuid, 'Filial cara', $2, 'active') RETURNING id`, a.tenantId, randomUUID());
      const far = await one(`INSERT INTO yards (tenant_id, branch_id, name, address, active) VALUES ($1::uuid, $2::uuid, 'Pátio caro', 'Rua', true) RETURNING id`, a.tenantId, third);
      const removal = async (processId: string) => (await query<{ service_catalog_id: string }>(
        `SELECT service_catalog_id FROM process_charges WHERE process_id = $1::uuid AND kind = 'REMOVAL'`, processId))[0]!.service_catalog_id;
      const adjustments = (processId: string) => query<{ total: string }>(
        `SELECT total_amount::text AS total FROM process_charges WHERE process_id = $1::uuid AND kind = 'ADJUSTMENT'`, processId);
      const expensive = async (service: string) => {
        const table = await one(`INSERT INTO price_tables (tenant_id, branch_id, name, currency, version, status, is_active)
          VALUES ($1::uuid, $2::uuid, $3, 'BRL', 1, 'published', true) RETURNING id`, a.tenantId, third, `Cara ${randomUUID()}`);
        await run(`INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, currency, origin, status, is_active)
          VALUES ($1::uuid, $2::uuid, $3::uuid, 'Guincho', 900, 'BRL', 'test', 'active', true)`, a.tenantId, table, service);
      };
      const still = await vehicle({ tow: { charged: 150, now: 170 } });
      await expensive(await removal(still));
      await ok("sem troca", call(people.admin, "POST", `/impound-processes/${still}/release/start`, recipientForStart), 201);

      const moved = await vehicle({ tow: { charged: 150, now: 170 } });
      await expensive(await removal(moved));
      for (const yard of [a.yardY, far]) {
        const auth = await order(moved, { document_id: await document(moved, "oficio", people.admin) });
        const begun = await ok("iniciar", start(people.admin, moved, auth, await spot(yard), yard), 201);
        await ok("receber", receiveTransfer(people.admin, moved, begun.data.id), 200);
      }
      assert.deepEqual(await adjustments(moved), [], "trocar de pátio não lança guincho");
      await ok("depois de duas trocas", call(people.admin, "POST", `/impound-processes/${moved}/release/start`, recipientForStart), 201);
      const totals = async (processId: string) => (await adjustments(processId)).map((row) => Number(row.total));
      assert.deepEqual([await totals(still), await totals(moved)], [[20], [20]]);
    });
  }

  function registerDisputes() {
    // T-TP-10 DB: 10 voltas, sem impasse.
    test("dois inícios ao mesmo tempo: um vence, o outro recebe 409 e a ocupação dos pátios fecha", async () => {
      const before = await deadlocks();
      for (let round = 0; round < 10; round += 1) {
        // O mesmo veículo para duas vagas.
        const processId = await vehicle();
        const fromSpot = await spot(a.yardX, processId);
        const [one1, two] = [await spot(a.yardY), await spot(a.yardY)];
        const auth = await order(processId);
        const same = await whileLocked(processId, both(round, [
          () => start(people.supervisor, processId, auth, one1), () => start(people.supervisor2, processId, auth, two),
        ]));
        assert.deepEqual(same.map((reply) => reply.status).sort(), [201, 409], JSON.stringify(same.map((reply) => reply.body)));
        const [kept, ...rest] = await transfersOf(processId);
        assert.deepEqual([kept!.status, rest.length], ["IN_TRANSIT", 0]);
        assert.deepEqual(await heldSpots(processId), [kept!.to_spot_id]);
        assert.equal((await spotOf(fromSpot)).status, "FREE");
        assert.equal((await spotOf(kept!.to_spot_id === one1 ? two : one1)).status, "FREE");

        // Dois veículos para a mesma vaga: a barreira é a própria vaga de destino.
        const [first, second] = [await vehicle(), await vehicle()];
        await spot(a.yardX, first);
        await spot(a.yardX, second);
        const wanted = await spot(a.yardY);
        const [authFirst, authSecond] = [await order(first), await order(second)];
        const rivals = await whileSpotLocked(wanted, both(round, [
          () => start(people.supervisor, first, authFirst, wanted), () => start(people.supervisor2, second, authSecond, wanted),
        ]));
        assert.deepEqual(rivals.map((reply) => reply.status).sort(), [201, 409], JSON.stringify(rivals.map((reply) => reply.body)));
        const owner = (await spotOf(wanted)).current_process_id;
        const loser = owner === first ? second : first;
        assert.deepEqual([await heldSpots(owner), (await transfersOf(owner)).length], [[wanted], 1]);
        assert.deepEqual([(await heldSpots(loser)).length, (await transfersOf(loser)).length], [1, 0], "quem perdeu continua na vaga de origem");
      }
      assert.equal(await deadlocks(), before, "sem impasse");
    });

    test("J1-3 PostgreSQL: vaga corrigida sob trava recusa chegada e a mesma chave recebe uma só vez", async () => {
      const { processId, toSpot, transferId } = await inTransit();
      const confirmed = await arrivalBody(processId, transferId);
      const attempt = { ...confirmed, divergence_note: "Retrovisor danificado" };
      const before = await snapshot(processId);
      const transferBefore = await transfersOf(processId);
      const code = "J-" + randomUUID().slice(0, 8);
      const receive = (body: typeof attempt) => confirmArrival(people.supervisorY, processId, transferId, body);
      const [stale] = await whileRowLocked("yard_spots", toSpot, [() => receive(attempt)], (tx) =>
        tx.$executeRaw`UPDATE yard_spots SET code = ${code} WHERE tenant_id = ${a.tenantId}::uuid AND id = ${toSpot}::uuid`);
      assert.deepEqual(reason(stale), [409, "yard_transfer_arrival_changed"]);
      assert.deepEqual(stale.body.error.details.current, {
        vehiclePlate: confirmed.confirmed_plate, toSpotId: toSpot, toSpotCode: code, available: true,
      });
      assert.deepEqual(await snapshot(processId), before);
      assert.deepEqual(await spotOf(toSpot), { status: "OCCUPIED", current_process_id: processId });

      assert.deepEqual(await transfersOf(processId), transferBefore);

      const reconfirmed = { ...attempt, confirmed_spot_code: code };
      const replies = await whileSpotLocked(toSpot, [() => receive(reconfirmed), () => receive(reconfirmed)]);
      assert.deepEqual(replies.map((reply) => reply.status), [200, 200], JSON.stringify(replies.map((reply) => reply.body)));
      assert.deepEqual(replies[1].body, replies[0].body);
      assert.deepEqual((await receive(reconfirmed)).body, replies[0].body);
      assert.equal(replies[0].body.data.divergenceNote, attempt.divergence_note);
      assert.equal(await yardOf(processId), a.yardY);
      assert.deepEqual(await heldSpots(processId), [toSpot]);
      const events = await query<{ phase: string }>(`SELECT payload->>'phase' AS phase FROM custody_events
        WHERE process_id = $1::uuid AND type = 'YARD_TRANSFER' ORDER BY seq`, processId);
      assert.deepEqual(events.map((event) => event.phase), ["started", "received"]);
    });

    // T-TP-11 DB
    test("receber e cancelar ao mesmo tempo: um fecho só", async () => {
      const before = await deadlocks();
      for (let round = 0; round < 10; round += 1) {
        const { processId, toSpot, transferId } = await inTransit();
        const confirmed = await arrivalBody(processId, transferId);
        const replies = await whileSpotLocked(toSpot, both(round, [
          () => confirmArrival(people.supervisorY, processId, transferId, confirmed),
          () => cancelTransfer(people.supervisor, processId, transferId),
        ]));
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409], JSON.stringify(replies.map((reply) => reply.body)));
        assert.equal(replies.find((reply) => reply.status === 409)!.body.error.reason, "yard_transfer_closed");
        const [closed] = await transfersOf(processId);
        const phases = (await query<{ phase: string }>(`SELECT payload->>'phase' AS phase FROM custody_events
          WHERE process_id = $1::uuid AND type = 'YARD_TRANSFER' ORDER BY seq`, processId)).map((row) => row.phase);
        assert.deepEqual(closed!.status === "RECEIVED"
          ? [await yardOf(processId), await heldSpots(processId), phases]
          : [await yardOf(processId), await heldSpots(processId), phases],
        closed!.status === "RECEIVED" ? [a.yardY, [toSpot], ["started", "received"]] : [a.yardX, [], ["started", "cancelled"]]);
      }
      assert.equal(await deadlocks(), before, "sem impasse");
    });
    test("saida disputando com pagamento, taxa e varredura (dinheiro)", async () => {
      const before = await deadlocks();
      for (let round = 0; round < ROUNDS; round += 1) {
        const paying = await vehicle({ paid: false });
        const payBody = { account_id: a.account, payment_method: "cash", amount: "150.00", client_action_id: randomUUID() };
        const payingBody = await release(paying);
        const payment = both(round, await whileLocked(paying, both(round, [
          () => call(people.liberacao, "POST", `/impound-processes/${paying}/charges/settle`, payBody), () => exit(people.supervisor, paying, payingBody),
        ])));
        noServerError(`pagamento ${round}`, payment);
        assert.equal(payment[0].status, 200, JSON.stringify(payment[0].body));
        if (round % 2 === 1) assert.deepEqual(reason(payment[1]), [409, "exit_debts_unsettled"], "a saída que chegou antes do pagamento recusa");
        assert.equal(await left(paying), payment[1].status === 201);
        if (payment[1].status === 201) assert.equal(await dueCents(paying), 0, "só sai quitado");

        const fee = await vehicle();
        const feeBody = await release(fee);
        const taxed = both(round, await whileLocked(fee, both(round, [
          () => call(people.gestor, "POST", `/impound-processes/${fee}/charges`, { kind: "ADDITIONAL", quantity: "1", unit_amount: "25.00" }), () => exit(people.supervisor, fee, feeBody),
        ])));
        noServerError(`taxa ${round}`, taxed);
        if (round % 2 === 0) {
          assert.equal(taxed[0].status, 201, JSON.stringify(taxed[0].body));
          assert.deepEqual([reason(taxed[1]), await left(fee)], [[409, "exit_debts_unsettled"], false], "taxa confirmada enquanto a saída esperava");
        } else {
          assert.deepEqual([taxed[1].status, Number((await act(fee)).debt_open_amount)], [201, 0]);
        }
      }
      assert.equal(await deadlocks(), before, "sem impasse");
    });

    test("saida disputando com pagamento, taxa e varredura (diaria, guincho e estorno)", async () => {
      const before = await deadlocks();
      const service = await charges();
      for (let round = 0; round < 6; round += 1) {
        const daily = await vehicle({ days: 2 });
        const dailyBody = await release(daily);
        const swept = both(round, await whileLocked(daily, both<() => Promise<any>>(round, [
          () => service.accrueProcess(a.tenantId, daily, new Date()), () => exit(people.supervisor, daily, dailyBody),
        ])));
        assert.deepEqual([reason(swept[1]), await dueCents(daily)], [[409, "exit_debts_unsettled"], 20_000], "dois dias, uma vez cada");

        const tow = await vehicle({ tow: { charged: 200, now: 260 } });
        const towBody = await release(tow);
        const twice = await whileLocked(tow, [() => exit(people.supervisor, tow, towBody), () => exit(people.supervisor2, tow, towBody)]);
        assert.deepEqual([twice.map(reason), await dueCents(tow)], [[[409, "exit_debts_unsettled"], [409, "exit_debts_unsettled"]], 6_000], "duas recusas lançam uma diferença");
        const byOrder = await order(tow);
        noServerError(`recusa e ordem ${round}`, await whileLocked(tow, both(round, [() => exit(people.supervisor, tow, towBody), () => exit(people.supervisor2, tow, byOrder)])));
        assert.deepEqual([await left(tow), Number((await act(tow)).debt_open_amount), await dueCents(tow)], [true, 60, 6_000]);

        const reversed = await vehicle({ paid: false });
        const receipt = await ok("quita", call(people.liberacao, "POST", `/impound-processes/${reversed}/charges/settle`, {
          account_id: a.account, payment_method: "cash", amount: "150.00", client_action_id: randomUUID(),
        }), 200);
        const undoBody = { client_action_id: randomUUID(), reason: "Lançada no veículo errado" };
        const reversedBody = await release(reversed);
        const undo = () => call(people.admin, "POST", `/impound-processes/${reversed}/settlement-receipt/${receipt.data.settlement.id}/reverse`, undoBody);
        const leave = () => exit(people.supervisor, reversed, reversedBody);
        const [UNDONE, LEFT] = [[[201, undefined], [409, "exit_debts_unsettled"]], [[409, "reversal_not_allowed"], [201, undefined]]];
        if (round === 0) {
          assert.deepEqual([reason(await undo()), reason(await leave())], UNDONE, "estornado primeiro, não sai");
          continue;
        }
        // O estorno lê o recibo numa transação e desfaz noutra: a saída pode entrar entre as duas. Um dos dois vence, nunca os dois.
        const pair = both(round, await whileLocked(reversed, both(round, [undo, leave]))).map(reason);
        assert.deepEqual(pair, pair[1]![0] === 201 ? LEFT : UNDONE);
        if (round % 2 === 1) assert.deepEqual(pair, LEFT, "a saída que chegou antes vence");
      }
      assert.equal(await deadlocks(), before, "sem impasse");
    });

    test("saida disputando com pagamento, taxa e varredura (saida, vaga, documento e liberacao)", async () => {
      const before = await deadlocks();
      for (let round = 0; round < ROUNDS; round += 1) {
        const double = await vehicle();
        const doubleBody = await release(double);
        const exits = await whileLocked(double, [() => exit(people.supervisor, double, doubleBody), () => exit(people.supervisor2, double, doubleBody)]);
        assert.deepEqual(exits.map((reply) => reply.status).sort(), [201, 409]);
        assert.equal((await query(`SELECT id FROM process_exits WHERE process_id = $1::uuid`, double)).length, 1);

        // Sem segurar nada: os dois pedidos correm de verdade. O veículo que saiu não pode ficar com vaga.
        const parked = await vehicle();
        const [here, next] = [await spot(a.yardX, parked), await spot(a.yardX)];
        const parkedBody = await release(parked);
        const change = round % 3 === 0
          ? () => call(people.operador, "DELETE", `/impound-processes/${parked}/spot`, { spot_id: here })
          : () => call(people.operador, "POST", `/impound-processes/${parked}/spot/move`, { from_spot_id: here, to_spot_id: next });
        const together = both(round, await Promise.all(both(round, [change, () => exit(people.supervisor, parked, parkedBody)]).map((step) => step())));
        noServerError(`vaga ${round}`, together);
        const occupied = (await query(`SELECT id FROM yard_spots WHERE current_process_id = $1::uuid`, parked)).length;
        if (await left(parked)) assert.equal(occupied, 0, "quem saiu não ocupa vaga");
        else assert.deepEqual(reason(together[1]!), [409, "concurrent_custody_append"]);

        // A troca de vaga já parada no processo e a saída atrás dela: na ordem trocada das travas, isto é impasse.
        const queued = await vehicle();
        const [q1, q2] = [await spot(a.yardX, queued), await spot(a.yardX)];
        const queuedBody = await release(queued);
        noServerError(`fila da vaga ${round}`, await whileLocked(queued, [
          () => call(people.operador, "POST", `/impound-processes/${queued}/spot/move`, { from_spot_id: q1, to_spot_id: q2 }), () => exit(people.supervisor, queued, queuedBody),
        ]));

        const file = await vehicle();
        const fileBody = await release(file);
        const [removed, departed] = both(round, await whileLocked(file, both(round, [
          () => call(people.supervisor, "DELETE", `/attachments/${String(fileBody.document_id)}`), () => exit(people.supervisor, file, fileBody),
        ])));
        noServerError(`documento ${round}`, [removed!, departed!]);
        // A exclusão marca o anexo (ele some na hora); a varredura apaga os bytes e grava `deleted_at` depois.
        const [{ apagado }] = await query(
          `SELECT purge_requested_at IS NOT NULL OR deleted_at IS NOT NULL AS apagado FROM attachments WHERE id = $1::uuid`, fileBody.document_id);
        const saiu = await left(file);
        const respostas = JSON.stringify([removed, departed].map((reply) => reason(reply!)));
        assert.notEqual(saiu, apagado, `ou saiu, ou apagou ${respostas}`);
        assert.deepEqual([removed!.status < 300, departed!.status < 300], [apagado, saiu], `a resposta diz o que o banco gravou ${respostas}`);
      }
      assert.equal(await deadlocks(), before, "sem impasse");
    });

    test("saida disputando com pagamento, taxa e varredura (primeira vaga e revogacao)", async () => {
      // Primeira vaga pedida enquanto o veículo sai: depois da saída ninguém ocupa.
      const leaving = await vehicle();
      const slot = await spot(a.yardX);
      const leavingBody = await release(leaving);
      const [gone, late] = await whileLocked(leaving, [
        () => exit(people.supervisor, leaving, leavingBody), () => call(people.operador, "POST", `/impound-processes/${leaving}/spot`, { spot_id: slot }),
      ]);
      assert.deepEqual([gone.status, reason(late), (await spotOf(slot)).status], [201, [409, "process_left_yard"], "FREE"]);

      // Liberação aberta na frente trava a saída; revogada, o documento volta a servir.
      const opening = await vehicle();
      const openingBody = await release(opening);
      const [opened, waiting] = await whileLocked(opening, [
        () => call(people.liberacao, "POST", `/impound-processes/${opening}/release/start`, recipientForStart), () => exit(people.supervisor, opening, openingBody),
      ]);
      assert.equal(opened.status, 201, JSON.stringify(opened.body));
      assert.deepEqual(reason(waiting), [409, "exit_blocked_by_active_release"]);
      await ok("autoriza a liberação", call(people.supervisor, "POST", `/impound-processes/${opening}/release/approve`, { authority_reference: "OF-2", document_id: openingBody.document_id }), 200);
      // Revogar exige outra pessoa, a referência do ato e a decisão da autoridade registrada.
      // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
      const unit = await one(
        `INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', 'Unidade') RETURNING id`, a.tenantId);
      const credential = await one(
        `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id) VALUES ($1::uuid, 'Autoridade', $2, 'sem-senha', $3::uuid) RETURNING id`, a.tenantId, randomUUID(), unit);
      await run(
        `INSERT INTO release_authority_decisions (tenant_id, release_id, credential_id, decision, decided_at)
         SELECT tenant_id, id, $2::uuid, 'APPROVED', now() FROM impound_releases WHERE process_id = $1::uuid`, opening, credential);
      const revocation = { reason: "Autorizada por engano", reference: "OF-2", client_action_id: randomUUID() };
      const [revoked, trying] = await whileLocked(opening, [
        () => call(people.supervisor2, "POST", `/impound-processes/${opening}/release/revert`, revocation), () => exit(people.supervisor, opening, openingBody),
      ]);
      assert.ok(revoked.status < 300, JSON.stringify(revoked.body));
      assert.deepEqual(reason(trying), [409, "exit_blocked_by_active_release"], "enquanto a revogação não confirma, a liberação aberta trava");
      await ok("revogada, sai com o mesmo documento", exit(people.supervisor, opening, openingBody), 201);
    });
  }
}

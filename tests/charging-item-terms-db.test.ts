// B-LEG-M03-03b — T-14 do plano v3 (§9), mais A-11, A-12, A-15 e o lado Postgres de A-33, pela ROTA REAL no PostgreSQL,
// sob papel efêmero NOSUPERUSER NOBYPASSRLS (o dono do banco atravessa a RLS e não provaria nada).
//
// O app real (`createApp`) roda no modo `prisma` sobre uma base PRÓPRIA (template0 + `migrate deploy`), com o singleton do
// Prisma apontado para o cliente do papel (molde: tests/ass-08c-charge-route-db.test.ts). Casos:
//   T-14a (A-11, M-13) — teto com lançado e NÃO pago: 3 de 5 lançadas → o pedido de 4 cobra 2;
//   T-14b (A-12, M-16) — dois POST simultâneos do mesmo item, com barreira causal no `pg_stat_activity` (os dois
//          esperam a trava do processo) → a soma cobrada não passa do teto;
//   T-14c (A-09, M-37) — INSERT direto, pelo papel de runtime, com cobrada maior que a informada → 23514;
//   T-14d (A-15) — a diária nova do motor grava o serviço de diária e `billing_mode = 'DAILY'`, quantidade 1;
//   T-14e — a linha com item grava as 5 colunas de proveniência; 404 entre organizações sob RLS, nada gravado;
//   T-41/A-33 (Postgres) — as linhas de `audit_logs` das duas ações, metadata só da allowlist, sem o texto-sentinela;
//   T-17 (Postgres) — a simulação não grava (contagem do ledger e da cadeia antes e depois).
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PERMISSIONS = "charging:create,charging:read,charging:project,screen:impound_charges";
const TEXT_SENTINEL = "SENTINELA-TEXTO-M0303B-DB-91c2";
const DAY = 86_400_000;

type Json = Record<string, any>;

if (!connectionString) {
  test("B-LEG-M03-03b · termos do item no Postgres exigem DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let db: any;
  let role: EphemeralRole;
  let databaseName = "";
  let server: Server | undefined;
  let baseUrl = "";

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } catch {
      // o módulo de uso de nuvem é opcional para esta suíte
    }
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  type Org = {
    tenantId: string;
    userId: string;
    processId: string;
    km: string; // DISTANCE, franquia 10, tarifa 2,50
    unit: string; // UNIT, teto 5, tarifa 10,00
    daily: string; // DAILY, tarifa 30,00 (serviço de diária do perfil)
  };

  async function call(org: Pick<Org, "tenantId" | "userId">, method: string, route: string, body?: unknown): Promise<{ status: number; body: Json }> {
    const response = await fetch(baseUrl + route, {
      method,
      headers: { "content-type": "application/json", "x-tenant-id": org.tenantId, "x-user-id": org.userId, "x-role": "tenant_admin", "x-permissions": PERMISSIONS },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
  }

  async function seedOrg(tag: string, enteredDaysAgo = 0.05): Promise<Org> {
    const slug = `m03b-${tag}-${randomUUID().slice(0, 8)}`;
    const one = async (sql: string, ...params: unknown[]): Promise<string> => ((await db.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    const userId = await one(`INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'Operador', $2) RETURNING id`, tenantId, `${slug}@example.com`);
    // recorte-patio-03r semente: concessão ORGANIZATION ao ator (só semente; nenhuma asserção muda).
    await db.$executeRawUnsafe(`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`, tenantId, userId);
    const service = (name: string, free: string | null, cap: string | null) =>
      one(`INSERT INTO service_catalog (tenant_id, name, free_allowance, quantity_cap) VALUES ($1::uuid, $2, $3::numeric, $4::numeric) RETURNING id`, tenantId, name, free, cap);
    const km = await service("Km rodado", "10", null);
    const unit = await service("Movimentação", null, "5");
    const daily = await service("Diária", null, null);
    const table = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
    for (const [serviceId, price, mode] of [
      [km, "2.50", "DISTANCE"],
      [unit, "10.00", "UNIT"],
      [daily, "30.00", "DAILY"],
    ]) {
      await db.$executeRawUnsafe(
        `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Tarifa', $4::numeric, 'test', $5)`,
        tenantId,
        table,
        serviceId,
        price,
        mode,
      );
    }
    const profileId = await one(
      `INSERT INTO jurisdiction_profiles
         (tenant_id, name, scope, owner_notif_days, notice_edict_day, auction_eligible_day, auction_edict_business_days,
          daily_model, daily_cap, release_requirements, daily_service_catalog_id)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 5, 10, 60, 15, 'ROLLING_24H', 'SIX_MONTHS',
               '[{"code":"crlv","label":"CRLV","required":true}]'::jsonb, $2::uuid) RETURNING id`,
      tenantId,
      daily,
    );
    const processId = await one(
      `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_unidentified, unidentified_reason, status, origin_authority)
       VALUES ($1::uuid, $2::uuid, true, 'Aguardando vistoria', 'IN_REMOVAL', 'Órgão') RETURNING id`,
      tenantId,
      profileId,
    );
    await db.$executeRawUnsafe(
      `UPDATE impound_processes SET entered_at = $2::timestamptz, status = 'ACTIVE_CUSTODY' WHERE id = $1::uuid`,
      processId,
      new Date(Date.now() - enteredDaysAgo * DAY).toISOString(),
    );
    return { tenantId, userId, processId, km, unit, daily };
  }

  async function ledger(org: Org): Promise<Array<Record<string, string | null>>> {
    return (await db.$queryRawUnsafe(
      `SELECT kind, quantity::text AS quantity, unit_amount::text AS unit_amount, total_amount::text AS total_amount,
              service_catalog_id::text AS service_catalog_id, billing_mode, informed_quantity::text AS informed_quantity,
              franchise_applied::text AS franchise_applied, cap_applied::text AS cap_applied, tariff_id::text AS tariff_id
         FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid ORDER BY created_at, id`,
      org.tenantId,
      org.processId,
    )) as Array<Record<string, string | null>>;
  }

  async function counts(org: Org): Promise<[number, number]> {
    const [row] = (await db.$queryRawUnsafe(
      `SELECT (SELECT count(*)::int FROM process_charges WHERE process_id = $1::uuid) AS charges,
              (SELECT count(*)::int FROM custody_events WHERE process_id = $1::uuid) AS events`,
      org.processId,
    )) as Array<{ charges: number; events: number }>;
    return [row!.charges, row!.events];
  }

  function codigoDe(error: unknown): string | undefined {
    const shape = error as { code?: string; meta?: { code?: string; driverAdapterError?: { code?: string; cause?: { code?: string } } }; cause?: { code?: string } };
    const embutido = shape.meta?.driverAdapterError?.cause?.code ?? shape.meta?.driverAdapterError?.code ?? shape.meta?.code ?? shape.cause?.code;
    if (embutido) return embutido;
    return shape.code !== undefined && shape.code !== "P2010" ? shape.code : undefined;
  }

  const route = (org: Org, suffix = "") => `/api/v1/impound-processes/${org.processId}/charges${suffix}`;

  test("setup: base própria migrada, papel NOSUPERUSER NOBYPASSRLS e o app real no modo prisma", async () => {
    const { PrismaClient } = await import("@prisma/client");
    const { createPgAdapter } = await import("../src/database/pg-connection.js");
    admin = new PrismaClient({ adapter: createPgAdapter(connectionString!) });
    const base = decodeURIComponent(new URL(connectionString!).pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_m03b_it_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const url = new URL(connectionString!);
    url.pathname = `/${databaseName}`;
    const targetUrl = url.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: targetUrl }, stdio: "pipe" });
    db = new PrismaClient({ adapter: createPgAdapter(targetUrl) });
    role = await createEphemeralRole(db, targetUrl);
    const [posture] = (await db.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.DATABASE_URL = targetUrl;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("T-14e/A-10/A-13: a linha com item grava as 5 colunas de proveniência e a tarifa resolvida no servidor", async () => {
    const org = await seedOrg("prov");
    const created = await call(org, "POST", route(org), { kind: "ADDITIONAL", serviceCatalogId: org.km, informedQuantity: "30.00" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const [line] = await ledger(org);
    assert.equal(line!.tariff_id !== null, true, "a tarifa do servidor ficou registrada");
    assert.deepEqual({ ...line, tariff_id: undefined }, {
      kind: "ADDITIONAL",
      quantity: "20.00",
      unit_amount: "2.50",
      total_amount: "50.00",
      service_catalog_id: org.km,
      billing_mode: "DISTANCE",
      informed_quantity: "30.00",
      franchise_applied: "10.000000",
      cap_applied: "0.000000",
      tariff_id: undefined,
    });
  });

  test("T-14a/A-11 (M-13): o teto conta o lançado e NÃO pago — 3 de 5 lançadas, o pedido de 4 cobra 2", async () => {
    const org = await seedOrg("teto");
    const first = await call(org, "POST", route(org), { kind: "ADDITIONAL", serviceCatalogId: org.unit, informedQuantity: "3.00" });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const [unpaid] = (await db.$queryRawUnsafe(`SELECT settled_at FROM process_charges WHERE process_id = $1::uuid`, org.processId)) as Array<{ settled_at: Date | null }>;
    assert.equal(unpaid!.settled_at, null, "controle: a primeira linha não está paga");
    const second = await call(org, "POST", route(org), { kind: "ADDITIONAL", serviceCatalogId: org.unit, informedQuantity: "4.00" });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.equal(second.body.data.capReached, true);
    const rows = await ledger(org);
    assert.deepEqual(rows.map((row) => [row.quantity, row.informed_quantity, row.cap_applied, row.total_amount]), [
      ["3.00", "3.00", "0.000000", "30.00"],
      ["2.00", "4.00", "2.000000", "20.00"],
    ]);
  });

  test("T-14b/A-12 (M-16): dois POST simultâneos do mesmo item, com barreira na trava do processo, não passam do teto", async () => {
    const org = await seedOrg("corrida");
    const { Client } = (await import("pg")) as any;
    const holder = new Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE`, [org.processId]);
      const both = Promise.all([
        call(org, "POST", route(org), { kind: "ADDITIONAL", serviceCatalogId: org.unit, informedQuantity: "4.00" }),
        call(org, "POST", route(org), { kind: "ADDITIONAL", serviceCatalogId: org.unit, informedQuantity: "4.00" }),
      ]);
      // Barreira causal: os DOIS pedidos do papel esperam a trava do processo antes de o detentor soltar.
      const deadline = Date.now() + 8_000;
      let waiting = 0;
      while (Date.now() < deadline) {
        const rows = (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'`, role.roleName)) as Array<{ n: number }>;
        waiting = rows[0]!.n;
        if (waiting >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      assert.equal(waiting >= 2, true, `a barreira não fechou: ${waiting} pedido(s) na trava`);
      await holder.query("COMMIT");
      const responses = await both;
      assert.deepEqual(responses.map((response) => response.status), [201, 201], JSON.stringify(responses.map((r) => r.body)));
      const charged = responses.map((response) => response.body.data.quantity).sort();
      assert.deepEqual(charged, ["1.00", "4.00"], "o segundo leu a base JÁ com a linha do primeiro");
      const [sum] = (await db.$queryRawUnsafe(`SELECT sum(quantity)::text AS total FROM process_charges WHERE process_id = $1::uuid`, org.processId)) as Array<{ total: string }>;
      assert.equal(sum!.total, "5.00", "a soma cobrada é exatamente o teto");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      await holder.end();
    }
  });

  test("T-14c/A-09 (M-37): INSERT direto pelo papel de runtime com cobrada maior que a informada → 23514", async () => {
    const org = await seedOrg("check");
    const insert = (quantity: string, informed: string) =>
      role.client.$transaction(async (tx: any) => {
        await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${org.tenantId}, true)`;
        await tx.$executeRawUnsafe(
          `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, informed_quantity)
           VALUES ($1::uuid, $2::uuid, 'ADDITIONAL', $3::numeric, 1, $3::numeric, $4::numeric)`,
          org.tenantId,
          org.processId,
          quantity,
          informed,
        );
      });
    await assert.rejects(insert("5.01", "5.00"), (error: unknown) => codigoDe(error) === "23514");
    await insert("5.00", "5.00"); // controle: cobrada = informada passa, sob RLS, pelo mesmo papel
    assert.deepEqual((await ledger(org)).map((row) => [row.quantity, row.informed_quantity]), [["5.00", "5.00"]]);
  });

  test("T-14d/A-15: a diária nova do motor grava o serviço de diária e billing_mode DAILY, quantidade 1", async () => {
    const org = await seedOrg("diaria", 2 + 1 / 24);
    const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
    const result = await (await createDefaultChargeService()).accrueProcess(org.tenantId, org.processId, new Date());
    assert.equal(result.accrued, 2);
    const dailies = (await ledger(org)).filter((row) => row.kind === "DAILY");
    assert.deepEqual(dailies.map((row) => [row.service_catalog_id, row.billing_mode, row.quantity, row.unit_amount]), [
      [org.daily, "DAILY", "1.00", "30.00"],
      [org.daily, "DAILY", "1.00", "30.00"],
    ]);
  });

  test("T-14e/A-32: processo de outra organização → 404 sob RLS, nada gravado na outra", async () => {
    const a = await seedOrg("rls-a");
    const b = await seedOrg("rls-b");
    const cross = await call(a, "POST", route(b), { kind: "ADDITIONAL", serviceCatalogId: a.unit, informedQuantity: "1.00" });
    assert.equal(cross.status, 404, JSON.stringify(cross.body));
    assert.equal(cross.body.error.reason, "process_not_found");
    const crossStatement = await call(a, "GET", route(b, "/statement"));
    assert.equal(crossStatement.status, 404, JSON.stringify(crossStatement.body));
    assert.deepEqual(await counts(b), [0, 0]);
  });

  test("T-17 (Postgres): a simulação não grava — ledger e cadeia de custódia iguais antes e depois", async () => {
    const org = await seedOrg("simula", 1 + 1 / 24);
    await call(org, "POST", route(org), { kind: "ADDITIONAL", serviceCatalogId: org.unit, informedQuantity: "1.00" });
    const before = await counts(org);
    const asOf = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + 3 * DAY));
    const simulated = await call(org, "GET", route(org, `/statement?asOf=${asOf}`));
    assert.equal(simulated.status, 200, JSON.stringify(simulated.body));
    assert.equal(simulated.body.asOfSource, "requested");
    assert.ok(simulated.body.projectedLines.length >= 3, JSON.stringify(simulated.body.projectedLines));
    assert.equal(simulated.body.balance, "10.00");
    assert.deepEqual(await counts(org), before);
  });

  test("T-41/A-33 (Postgres): audit_logs das duas ações com metadata só da allowlist e sem o texto-sentinela", async () => {
    const org = await seedOrg("audit");
    const withItem = await call(org, "POST", route(org), { kind: "ADDITIONAL", serviceCatalogId: org.km, informedQuantity: "12.00", description: TEXT_SENTINEL });
    assert.equal(withItem.status, 201, JSON.stringify(withItem.body));
    const manual = await call(org, "POST", route(org), { kind: "ADDITIONAL", quantity: "1", unit_amount: "7.00", description: TEXT_SENTINEL });
    assert.equal(manual.status, 201, JSON.stringify(manual.body));
    const asOf = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + DAY));
    assert.equal((await call(org, "GET", route(org, `/statement?asOf=${asOf}`))).status, 200);
    const rows = (await db.$queryRawUnsafe(
      `SELECT action, entity, entity_id, actor_user_id::text AS actor, metadata FROM audit_logs
        WHERE tenant_id = $1::uuid AND action IN ('charging.charge.created', 'charging.statement.projected') ORDER BY created_at, id`,
      org.tenantId,
    )) as Array<{ action: string; entity: string; entity_id: string; actor: string; metadata: Json }>;
    assert.deepEqual(rows.map((row) => [row.action, row.entity, row.entity_id, row.actor]), [
      ["charging.charge.created", "process_charge", withItem.body.data.id, org.userId],
      ["charging.charge.created", "process_charge", manual.body.data.id, org.userId],
      ["charging.statement.projected", "process_charge_statement", org.processId, org.userId],
    ]);
    assert.deepEqual(rows.map((row) => [row.metadata.kind, row.metadata.hasCatalogItem, row.metadata.asOfDate]), [
      ["ADDITIONAL", true, undefined],
      ["ADDITIONAL", false, undefined],
      [undefined, undefined, asOf],
    ]);
    const envelope = new Set(["actorType", "actorEmail", "outcome", "severity", "correlationId", "requestId", "ipAddress", "userAgent", "resourceType", "resourceId"]);
    const allowed: Record<string, string[]> = { "charging.charge.created": ["kind", "hasCatalogItem"], "charging.statement.projected": ["asOfDate"] };
    for (const row of rows) {
      const extra = Object.keys(row.metadata).filter((key) => !envelope.has(key) && !allowed[row.action]!.includes(key));
      assert.deepEqual(extra, [], `${row.action}: ${JSON.stringify(row.metadata)}`);
    }
    const [hits] = (await db.$queryRawUnsafe(
      `SELECT (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1::uuid AND metadata::text LIKE $2) AS audit,
              (SELECT count(*)::int FROM custody_events WHERE tenant_id = $1::uuid AND payload::text LIKE $2) AS events`,
      org.tenantId,
      `%${TEXT_SENTINEL}%`,
    )) as Array<{ audit: number; events: number }>;
    assert.deepEqual(hits, { audit: 0, events: 0 }, "o texto-sentinela não vai para auditoria nem para a cadeia de custódia");
  });
}

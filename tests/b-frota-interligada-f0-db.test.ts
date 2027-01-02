import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-FROTA-INTERLIGADA F0a — combustível do tanque próprio baixado duas vezes (testes -db).
// Modelo: tests/b-grv-cobranca-manual-reenvio-db.test.ts (HTTP-level, app real, papel efêmero NOSUPERUSER NOBYPASSRLS).
//   T-02  [FI-02] mesma chave, em sequência e em corrida: um abastecimento, um movimento, saldo abatido uma vez (CA-2).
//   T-15  [F0-15] falha depois da baixa desfaz abastecimento, movimento e saldo (CA-15, falha forçada no banco, nos dois sentidos).
//   T-16  [F0-16] reativar tanque próprio devolvido recusa e o saldo não muda (CA-16).
// T-17 (oficina, F0b) entra neste arquivo no PR da F0b — F0a e F0b são dois PRs.
// VERMELHO de hoje (antes do conserto): T-02 dá 2 abastecimentos/2 movimentos/saldo 800 no reenvio e 409/400 viram 201;
// T-15(A) deixa 1 movimento + 1 estorno sem abastecimento; T-15(D) desativa sem devolver o combustível;
// T-16 reativa tanque devolvido com 200 ("ativo com o estoque devolvido").
// A Frota é um módulo contratado e o acesso vem do banco: cada organização nasce com o módulo `vehicles` e cada pessoa entra
// com token assinado e concessão nominal das permissões do abastecimento.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import type { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { assertApplicationNamePropagated, buildApplicationName, countBlockedStatements, dropHarnessObjects, runHarnessDdl, withApplicationName } from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const databaseUrl = process.env.DATABASE_URL;
const applicationName = buildApplicationName("frota-interligada-f0");
const GRANTED = ["fuel_logs:create", "fuel_logs:read", "fuel_logs:update", "screen:fleet.fuel", "maintenance_orders:create", "maintenance_orders:update", "screen:fleet.maintenance"] as const;
const FALHA = "frota_f0_falha_forcada";

type Json = Record<string, any>;
type Actor = { readonly tenantId: string; readonly userId: string; readonly token: string };
type Reply = { readonly status: number; readonly body: Json };

if (!databaseUrl) {
  test("B-FROTA-INTERLIGADA-F0 exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  const connectionString = withApplicationName(databaseUrl, applicationName);
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let memStore: InMemoryCoreSaasStore | undefined;
  const tenants: string[] = [];

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    for (const tenantId of tenants) {
      await admin.$transaction(
        async (tx: any) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx, tenantId, []);
        },
        { timeout: 60_000 },
      );
    }
    await role?.drop();
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  async function call(actor: Actor, method: string, route: string, body?: unknown): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1${route}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${actor.token}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
  }

  const rows = async <T>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await rows<{ id: string }>(sql, ...params))[0]!.id;

  async function seedActor(tenantId: string, roleId: string, name: string): Promise<Actor> {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const email = `${name}@example.invalid`;
    const userId = await one(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`,
      tenantId,
      name,
      email,
    );
    memStore!.saveUser({
      id: userId, tenantId, name, email, roles: ["operator"], branchIds: [], teams: [],
      status: "active", createdAt: new Date(),
    });
    await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleId } });
    for (const key of GRANTED) {
      const permission = await ensurePermission(admin, key);
      await admin.$executeRawUnsafe(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 minute', now() + interval '1 day', 'Arranjo do teste do abastecimento', $2::uuid, $2::uuid)`,
        tenantId,
        userId,
        permission.id,
      );
    }
    return { tenantId, userId, token: await signAccessToken({ user_id: userId, tenant_id: tenantId, email, roles: ["operator"] }) };
  }

  /**
   * Falha forçada no COMMIT (gatilho de restrição adiado): o ato inteiro já rodou, e só então o banco recusa. Vale só
   * para a organização dada, e some no fim do caso.
   */
  async function falhandoNoCommit<T>(w: { readonly tenantId: string }, tabela: "fuel_logs" | "stock_movements" | "maintenance_order_items" | "financial_titles", work: () => Promise<T>): Promise<T> {
    const nome = `${FALHA}_${randomUUID().slice(0, 8)}`;
    let erroDoCorpo: unknown;
    try {
      await runHarnessDdl(admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION '${FALHA}'; END $f$`);
      await runHarnessDdl(
        admin,
        `CREATE CONSTRAINT TRIGGER ${nome} AFTER INSERT OR UPDATE ON ${tabela} DEFERRABLE INITIALLY DEFERRED
           FOR EACH ROW WHEN (NEW.tenant_id = '${w.tenantId}'::uuid) EXECUTE FUNCTION ${nome}()`,
      );
      return await work();
    } catch (error) {
      erroDoCorpo = error;
      throw error;
    } finally {
      await dropHarnessObjects(admin, erroDoCorpo, [`DROP TRIGGER IF EXISTS ${nome} ON ${tabela}`, `DROP FUNCTION IF EXISTS ${nome}()`]);
    }
  }

  type World = Awaited<ReturnType<typeof seedFrota>>;

  async function seedFrota() {
    const slug = `f0-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['vehicles']) RETURNING id`, slug);
    tenants.push(tenantId);
    // O portão de módulos lê a organização pelo serviço em memória injetado no app: o INSERT no banco, sozinho, não o satisfaz.
    memStore!.saveTenant({ id: tenantId, name: slug, status: "active", modules: ["vehicles"], createdAt: new Date() });
    // Papel da organização SEM permissão nenhuma: tudo o que a pessoa pode vem da concessão nominal dela.
    const roleId = await one(`INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'operator', 'Operação', 'tenant') RETURNING id`, tenantId);
    const autorA = await seedActor(tenantId, roleId, `${slug}-autor-a`);
    const autorB = await seedActor(tenantId, roleId, `${slug}-autor-b`);
    const vehicleId = await one(
      `INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1::uuid, $2, 'Guincho') RETURNING id`,
      tenantId,
      slug.slice(3, 10).toUpperCase(),
    );
    const itemId = await one(
      `INSERT INTO inventory_items (tenant_id, sku, name, unit, is_fuel, avg_cost) VALUES ($1::uuid, $2, 'Diesel', 'L', true, 5.5) RETURNING id`,
      tenantId,
      slug,
    );
    await rows(
      `INSERT INTO stock_movements (tenant_id, item_id, type, quantidade_sinalizada, unit_cost) VALUES ($1::uuid, $2::uuid, 'entrada', 1000::numeric, 5.5)`,
      tenantId,
      itemId,
    );
    const bodyInterno = (overrides: Json = {}) => ({
      vehicle_id: vehicleId,
      operator_id: autorA.userId,
      fueled_at: "2026-01-02T10:00:00.000Z",
      fuel_type: "diesel",
      liters: 100,
      total_value: 550,
      odometer: 50000,
      station_type: "internal",
      stock_item_id: itemId,
      ...overrides,
    });
    return { slug, tenantId, autorA, autorB, vehicleId, itemId, bodyInterno };
  }

  type Estado = { readonly abastecimentos: number; readonly movimentos: number; readonly estornos: number; readonly saldo: number };

  async function estado(w: World): Promise<Estado> {
    const [c] = await rows<{ abastecimentos: number; movimentos: number; estornos: number; saldo: number }>(
      `SELECT
         (SELECT count(*)::int FROM fuel_logs WHERE tenant_id = $1::uuid) AS abastecimentos,
         (SELECT count(*)::int FROM stock_movements WHERE tenant_id = $1::uuid AND item_id = $2::uuid
            AND source_type = 'fuel_log' AND source_id IS NOT NULL) AS movimentos,
         (SELECT count(*)::int FROM stock_movements WHERE tenant_id = $1::uuid AND reverses_movement_id IS NOT NULL) AS estornos,
         (SELECT COALESCE(SUM(quantidade_sinalizada), 0)::float8 FROM stock_movements WHERE tenant_id = $1::uuid AND item_id = $2::uuid
            AND custody_type = 'base' AND custody_vehicle_id IS NULL) AS saldo`,
      w.tenantId,
      w.itemId,
    );
    return { abastecimentos: c!.abastecimentos, movimentos: c!.movimentos, estornos: c!.estornos, saldo: c!.saldo };
  }

  const ativo = async (w: World, fuelLogId: string): Promise<boolean> =>
    (await rows<{ is_active: boolean }>(`SELECT is_active FROM fuel_logs WHERE tenant_id = $1::uuid AND id = $2::uuid`, w.tenantId, fuelLogId))[0]!
      .is_active;

  test("setup: papel NOSUPERUSER NOBYPASSRLS e o app real no modo prisma", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    assert.deepEqual(await rows(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName), [{ rolsuper: false, rolbypassrls: false }]);
    await assertApplicationNamePropagated(role.client as never, applicationName);

    (globalThis as { prisma?: unknown }).prisma = role.client;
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
    memStore = new InMemoryCoreSaasStore();
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(memStore))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("[G2.2-db] GET /fuel-logs em Prisma encontra o combustível pelo rótulo Diesel S10", async () => {
    const w = await seedFrota();
    const targetId = randomUUID();
    const shared = {
      tenant_id: w.tenantId,
      vehicle_id: w.vehicleId,
      fueled_at: new Date("2026-01-02T10:00:00Z"),
      liters: 10,
      total_value: 55,
      odometer: 50000,
    };
    await admin.fuelLog.createMany({ data: [
      { ...shared, id: targetId, fuel_type: "diesel_s10" },
      { ...shared, fuel_type: "diesel", fueled_at: new Date("2026-01-03T10:00:00Z"), odometer: 50100 },
    ] });

    for (const term of ["Diesel S10", "dIeSeL s", "diesel_s10"]) {
      const result = await call(w.autorA, "GET", `/fuel-logs?search=${encodeURIComponent(term)}`);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.pagination.total, 1, term);
      assert.deepEqual(result.body.items.map((item: { id: string }) => item.id), [targetId], term);
    }
  });

  test("[FI-01-db] conta automática e replay no mesmo ato", async () => {
    const w = await seedFrota();
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
    const request = {
      vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10,
      total_value: 123.45, odometer: 50000, client_action_id: randomUUID(),
    };
    const first = await call(w.autorA, "POST", "/fuel-logs", request);
    const replay = await call(w.autorA, "POST", "/fuel-logs", request);
    assert.deepEqual([first.status, replay.status], [201, 200], JSON.stringify([first.body, replay.body]));
    assert.equal(first.body.data.id, replay.body.data.id);
    const actual = await rows<{ amount: number; source_id: string; competencia: string }>(
      `SELECT amount::float8 AS amount, source_id::text, competencia FROM financial_titles
        WHERE tenant_id = $1::uuid AND source_type = 'fuel_log' AND deleted_at IS NULL`, w.tenantId,
    );
    assert.deepEqual(actual, [{ amount: 123.45, source_id: first.body.data.id, competencia: "2026-01" }]);
  });

  test("[FI-01] abastecer cria a conta na mesma transação, sem permissão de título", async () => {
    const w = await seedFrota();
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
    const request = { vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10, total_value: 123.45, odometer: 50000, client_action_id: randomUUID() };
    const failed = await falhandoNoCommit(w, "financial_titles", () => call(w.autorA, "POST", "/fuel-logs", request));
    assert.ok(failed.status >= 400, JSON.stringify(failed));
    const count = async () => rows<{ fuels: number; titles: number }>(
      `SELECT (SELECT count(*)::int FROM fuel_logs WHERE tenant_id=$1::uuid) fuels,
              (SELECT count(*)::int FROM financial_titles WHERE tenant_id=$1::uuid AND deleted_at IS NULL) titles`, w.tenantId,
    );
    assert.deepEqual(await count(), [{ fuels: 0, titles: 0 }]);
    const created = await call(w.autorA, "POST", "/fuel-logs", request);
    assert.equal(created.status, 201, JSON.stringify(created));
    assert.deepEqual(await count(), [{ fuels: 1, titles: 1 }]);
  });

  test("[FI-04] desativar retira a conta e reativar cria outra", async () => {
    const w = await seedFrota();
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
    const created = await call(w.autorA, "POST", "/fuel-logs", { vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10, total_value: 123.45, odometer: 50000 });
    assert.equal(created.status, 201, JSON.stringify(created));
    const titleIds = () => rows<{ id: string }>(`SELECT id::text FROM financial_titles WHERE tenant_id=$1::uuid AND source_type='fuel_log' AND source_id=$2::uuid AND deleted_at IS NULL`, w.tenantId, created.body.data.id);
    const first = await titleIds();
    assert.equal(first.length, 1);
    const disabled = await call(w.autorA, "PATCH", `/fuel-logs/${created.body.data.id}`, { is_active: false });
    assert.equal(disabled.status, 200, JSON.stringify(disabled));
    assert.deepEqual(await titleIds(), []);
    const enabled = await call(w.autorA, "PATCH", `/fuel-logs/${created.body.data.id}`, { is_active: true });
    assert.equal(enabled.status, 200, JSON.stringify(enabled));
    const second = await titleIds();
    assert.equal(second.length, 1);
    assert.notEqual(second[0]!.id, first[0]!.id);
  });

  test("[FI-07-db] mês fechado: o gasto tardio guarda a data real e a conta entra no mês aberto (D-DONO-2212-RODADA-14 item 3)", async () => {
    const w = await seedFrota();
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
    await admin.$executeRawUnsafe(`INSERT INTO financial_period_closes (tenant_id, period, status) VALUES ($1::uuid, '2026-01', 'closed')`, w.tenantId);
    const reply = await call(w.autorA, "POST", "/fuel-logs", {
      vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10,
      total_value: 123.45, odometer: 50000, client_action_id: randomUUID(),
    });
    assert.equal(reply.status, 201, JSON.stringify(reply));
    const posting = (reply.body.data as { accountingPosting?: { incurredPeriod: string; postedPeriod: string } }).accountingPosting;
    assert.equal(posting?.incurredPeriod, "2026-01");
    assert.notEqual(posting?.postedPeriod, "2026-01");
    const actual = await rows<{ fuel_date: string; competencia: string; amount: number }>(
      `SELECT f.fueled_at::text AS fuel_date, t.competencia, t.amount::float8 AS amount FROM fuel_logs f
         JOIN financial_titles t ON t.tenant_id = f.tenant_id AND t.source_id = f.id AND t.source_type = 'fuel_log' AND t.deleted_at IS NULL
        WHERE f.tenant_id = $1::uuid`, w.tenantId,
    );
    assert.equal(actual.length, 1, "um gasto e uma conta");
    assert.ok(actual[0]!.fuel_date.startsWith("2026-01-02 10:00:00"), "a data real do abastecimento fica");
    assert.equal(actual[0]!.competencia, posting?.postedPeriod, "a conta entra no mês aberto, nunca no fechado");
    assert.equal(actual[0]!.amount, 123.45);
  });

  test("[FI-03-db] corrigir gasto corrige a conta", async () => {
    const w = await seedFrota();
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
    const created = await call(w.autorA, "POST", "/fuel-logs", {
      vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10, total_value: 123.45, odometer: 50000,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    const changed = await call(w.autorA, "PATCH", `/fuel-logs/${created.body.data.id}`, { total_value: 100 });
    assert.equal(changed.status, 200, JSON.stringify(changed));
    const actual = await rows<{ fuel: number; title: number }>(
      `SELECT f.total_value::float8 AS fuel, t.amount::float8 AS title FROM fuel_logs f
       JOIN financial_titles t ON t.tenant_id=f.tenant_id AND t.source_id=f.id AND t.source_type='fuel_log' AND t.deleted_at IS NULL
       WHERE f.tenant_id=$1::uuid AND f.id=$2::uuid`, w.tenantId, created.body.data.id,
    );
    assert.deepEqual(actual, [{ fuel: 100, title: 100 }]);
  });

  test("[FI-05-db] conta com pagamento recusa correção e desfaz gasto pela rota", async () => {
    const w = await seedFrota();
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
    const created = await call(w.autorA, "POST", "/fuel-logs", {
      vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10, total_value: 123.45, odometer: 50000,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    await admin.$executeRawUnsafe(`UPDATE financial_titles SET paid_amount=10, status='partially_paid' WHERE tenant_id=$1::uuid AND source_type='fuel_log' AND source_id=$2::uuid`, w.tenantId, created.body.data.id);
    const refused = await call(w.autorA, "PATCH", `/fuel-logs/${created.body.data.id}`, { total_value: 100 });
    assert.equal(refused.status, 409, JSON.stringify(refused));
    assert.equal(refused.body.error?.reason, "fleet_cost_already_paid");
    const actual = await rows<{ fuel: number; title: number; paid: number }>(
      `SELECT f.total_value::float8 AS fuel, t.amount::float8 AS title, t.paid_amount::float8 AS paid FROM fuel_logs f
       JOIN financial_titles t ON t.tenant_id=f.tenant_id AND t.source_id=f.id AND t.source_type='fuel_log' AND t.deleted_at IS NULL
       WHERE f.tenant_id=$1::uuid AND f.id=$2::uuid`, w.tenantId, created.body.data.id,
    );
    assert.deepEqual(actual, [{ fuel: 123.45, title: 123.45, paid: 10 }]);
  });

  test("[FI-05-db] abatimento ou cheque pendente impede alteração do custo", async () => {
    for (const kind of ["abatement", "cheque"] as const) {
      const w = await seedFrota();
      await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
      const created = await call(w.autorA, "POST", "/fuel-logs", {
        vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10, total_value: 123.45, odometer: 50000,
      });
      assert.equal(created.status, 201, JSON.stringify(created));
      const fuelId = created.body.data.id;
      const titleId = await one(`SELECT id FROM financial_titles WHERE tenant_id=$1::uuid AND source_type='fuel_log' AND source_id=$2::uuid AND deleted_at IS NULL`, w.tenantId, fuelId);
      const accountId = await one(`INSERT INTO financial_accounts (tenant_id, name) VALUES ($1::uuid, 'Conta de teste') RETURNING id`, w.tenantId);
      if (kind === "cheque") {
        await admin.$executeRawUnsafe(`INSERT INTO cheques (tenant_id, account_id, title_id, direction, cheque_number, bank, amount, status) VALUES ($1::uuid, $2::uuid, $3::uuid, 'issued', '1', '001', 10, 'registered')`, w.tenantId, accountId, titleId);
      } else {
        const entryId = await one(`INSERT INTO financial_entries (tenant_id, account_id, title_id, direction, amount, payment_method, competencia) VALUES ($1::uuid, $2::uuid, $3::uuid, 'out', 10, 'pix', '2026-01') RETURNING id`, w.tenantId, accountId, titleId);
        await admin.$executeRawUnsafe(`INSERT INTO financial_title_abatements (tenant_id, title_id, settlement_entry_id, amount, reason, created_by) VALUES ($1::uuid, $2::uuid, $3::uuid, 5, 'teste', $4::uuid)`, w.tenantId, titleId, entryId, w.autorA.userId);
      }
      const refused = await call(w.autorA, "PATCH", `/fuel-logs/${fuelId}`, { total_value: 100 });
      assert.equal(refused.status, 409, `${kind}: ${JSON.stringify(refused)}`);
      assert.equal(refused.body.error?.reason, "fleet_cost_already_paid");
      const actual = await rows<{ fuel: number; title: number }>(`SELECT f.total_value::float8 AS fuel, t.amount::float8 AS title FROM fuel_logs f JOIN financial_titles t ON t.tenant_id=f.tenant_id AND t.source_id=f.id AND t.source_type='fuel_log' AND t.deleted_at IS NULL WHERE f.tenant_id=$1::uuid AND f.id=$2::uuid`, w.tenantId, fuelId);
      assert.deepEqual(actual, [{ fuel: 123.45, title: 123.45 }]);
    }
  });

  test("[FI-05-db] permissão recusada não altera o custo nem a conta", async () => {
    const w = await seedFrota();
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
    const created = await call(w.autorA, "POST", "/fuel-logs", { vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10, total_value: 123.45, odometer: 50000 });
    assert.equal(created.status, 201, JSON.stringify(created));
    await admin.$executeRawUnsafe(`DELETE FROM user_permission_grants WHERE tenant_id=$1::uuid AND user_id=$2::uuid AND permission_id IN (SELECT id FROM permissions WHERE key='fuel_logs:update')`, w.tenantId, w.autorB.userId);
    const refused = await call(w.autorB, "PATCH", `/fuel-logs/${created.body.data.id}`, { total_value: 100 });
    assert.equal(refused.status, 403, JSON.stringify(refused));
    const actual = await rows<{ fuel: number; title: number }>(`SELECT f.total_value::float8 AS fuel, t.amount::float8 AS title FROM fuel_logs f JOIN financial_titles t ON t.tenant_id=f.tenant_id AND t.source_id=f.id AND t.source_type='fuel_log' AND t.deleted_at IS NULL WHERE f.tenant_id=$1::uuid AND f.id=$2::uuid`, w.tenantId, created.body.data.id);
    assert.deepEqual(actual, [{ fuel: 123.45, title: 123.45 }]);
  });

  test("[FI-05-db] duas baixas concorrentes do mesmo custo geram um pagamento", async () => {
    const w = await seedFrota();
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
    const created = await call(w.autorA, "POST", "/fuel-logs", { vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10, total_value: 100, odometer: 50000 });
    assert.equal(created.status, 201, JSON.stringify(created));
    const titleId = await one(`SELECT id FROM financial_titles WHERE tenant_id=$1::uuid AND source_type='fuel_log' AND source_id=$2::uuid AND deleted_at IS NULL`, w.tenantId, created.body.data.id);
    const accountId = await one(`INSERT INTO financial_accounts (tenant_id, name) VALUES ($1::uuid, 'Conta de teste') RETURNING id`, w.tenantId);
    const { concederOrganizacao } = await import("./helpers/financeiro-montagem.js");
    await concederOrganizacao(admin, w.tenantId, w.autorA.userId);
    const { createDefaultFinancialEntryService } = await import("../src/modules/financial-entries/financial-entry.service.js");
    const service = await createDefaultFinancialEntryService();
    const actor = { tenantId: w.tenantId, userId: w.autorA.userId, roles: [], permissions: ["financial_payables:read" as const] };
    const body = { account_id: accountId, amount: 100, payment_method: "pix" };
    let pending: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      await admin.$transaction(async (tx: any) => {
        await tx.$queryRawUnsafe(`SELECT id FROM financial_titles WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE`, w.tenantId, titleId);
        pending = Promise.allSettled([service.payTitle(actor, titleId, body), service.payTitle(actor, titleId, body)]);
        const deadline = Date.now() + 4000;
        let blocked = 0;
        do {
          blocked = await countBlockedStatements(admin, { applicationName, fragment: "SELECT id FROM financial_titles" });
          if (blocked >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        } while (Date.now() < deadline);
        assert.equal(blocked, 2, `os dois pagamentos devem aguardar a trava do título; observados: ${blocked}`);
      }, { timeout: 10000 });
    } catch (error) {
      await pending;
      throw error;
    }
    assert.ok(pending);
    const outcomes = await pending;
    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1, JSON.stringify(outcomes));
    assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1);
    const actual = await rows<{ paid: number; entries: number }>(`SELECT t.paid_amount::float8 AS paid, (SELECT count(*)::int FROM financial_entries e WHERE e.tenant_id=t.tenant_id AND e.title_id=t.id) AS entries FROM financial_titles t WHERE t.tenant_id=$1::uuid AND t.id=$2::uuid`, w.tenantId, titleId);
    assert.deepEqual(actual, [{ paid: 100, entries: 1 }]);
  });

  test("[FI-07-db] mudança de competência fechada não altera gasto nem conta", async () => {
    for (const period of ["2026-01", "2026-02"]) {
      const w = await seedFrota();
      await admin.$executeRawUnsafe(`UPDATE tenants SET modules = ARRAY['vehicles','finance'] WHERE id = $1::uuid`, w.tenantId);
      const created = await call(w.autorA, "POST", "/fuel-logs", {
        vehicle_id: w.vehicleId, operator_id: w.autorA.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10, total_value: 123.45, odometer: 50000,
      });
      assert.equal(created.status, 201, JSON.stringify(created));
      await admin.$executeRawUnsafe(`INSERT INTO financial_period_closes (tenant_id, period, status) VALUES ($1::uuid, $2, 'closed')`, w.tenantId, period);
      const refused = await call(w.autorA, "PATCH", `/fuel-logs/${created.body.data.id}`, { fueled_at: "2026-02-02T10:00:00Z" });
      assert.equal(refused.status, 422, JSON.stringify(refused));
      assert.equal(refused.body.error?.reason, "period_closed");
      const actual = await rows<{ fuel_date: string; issue_date: string; competencia: string }>(
        `SELECT f.fueled_at::text AS fuel_date, t.issue_date::text AS issue_date, t.competencia FROM fuel_logs f
         JOIN financial_titles t ON t.tenant_id=f.tenant_id AND t.source_id=f.id AND t.source_type='fuel_log' AND t.deleted_at IS NULL
         WHERE f.tenant_id=$1::uuid AND f.id=$2::uuid`, w.tenantId, created.body.data.id,
      );
      assert.equal(actual.length, 1);
      assert.ok(actual[0]!.fuel_date.startsWith("2026-01-02 10:00:00"));
      assert.ok(actual[0]!.issue_date.startsWith("2026-01-02 10:00:00"));
      assert.equal(actual[0]!.competencia, "2026-01");
      if (period === "2026-01") {
        const note = await call(w.autorA, "PATCH", `/fuel-logs/${created.body.data.id}`, { notes: "observação" });
        assert.equal(note.status, 200, JSON.stringify(note));
      }
    }
  });

  test("[F0-17] item de estoque da oficina repetido: um item, um movimento, saldo uma vez", async () => {
    for (const concurrent of [false, true]) {
      const w = await seedFrota();
      const orderId = await one(`INSERT INTO maintenance_orders (tenant_id, vehicle_id, type, description) VALUES ($1::uuid, $2::uuid, 'corretiva', 'Revisão') RETURNING id`, w.tenantId, w.vehicleId);
      const route = `/maintenance-orders/${orderId}/items`;
      const body = { client_action_id: randomUUID(), item_type: "stock", description: "Peça", stock_item_id: w.itemId, quantity: 100, unit_value: 5.5 };
      const replies = concurrent
        ? await Promise.all([call(w.autorA, "POST", route, body), call(w.autorA, "POST", route, body)])
        : [await call(w.autorA, "POST", route, body), await call(w.autorA, "POST", route, body)];
      assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 201], JSON.stringify(replies));
      assert.equal(replies[0]!.body.data?.id, replies[1]!.body.data?.id);
      const [actual] = await rows<{ items: number; movements: number; balance: number }>(`SELECT
        (SELECT count(*)::int FROM maintenance_order_items WHERE tenant_id = $1::uuid) AS items,
        (SELECT count(*)::int FROM stock_movements WHERE tenant_id = $1::uuid AND source_type = 'maintenance_item') AS movements,
        (SELECT COALESCE(sum(quantidade_sinalizada), 0)::float8 FROM stock_movements WHERE tenant_id = $1::uuid AND item_id = $2::uuid AND custody_type = 'base' AND custody_vehicle_id IS NULL) AS balance`, w.tenantId, w.itemId);
      assert.deepEqual(actual, { items: 1, movements: 1, balance: 900 });
      const conflict = await call(w.autorA, "POST", route, { ...body, quantity: 101 });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.body.error?.reason, "client_action_conflict");
    }
  });

  test("[F0-17] falha na criação da peça desfaz item e baixa", async () => {
    const w = await seedFrota();
    const orderId = await one(`INSERT INTO maintenance_orders (tenant_id, vehicle_id, type, description) VALUES ($1::uuid, $2::uuid, 'corretiva', 'Revisão') RETURNING id`, w.tenantId, w.vehicleId);
    const route = `/maintenance-orders/${orderId}/items`;
    const body = { client_action_id: randomUUID(), item_type: "stock", description: "Peça", stock_item_id: w.itemId, quantity: 100, unit_value: 5.5 };
    const reply = await falhandoNoCommit(w, "maintenance_order_items", () => call(w.autorA, "POST", route, body));
    assert.ok(reply.status >= 400);
    const [actual] = await rows<{ items: number; movements: number; balance: number }>(`SELECT
      (SELECT count(*)::int FROM maintenance_order_items WHERE tenant_id = $1::uuid) AS items,
      (SELECT count(*)::int FROM stock_movements WHERE tenant_id = $1::uuid AND source_type = 'maintenance_item') AS movements,
      (SELECT COALESCE(sum(quantidade_sinalizada), 0)::float8 FROM stock_movements WHERE tenant_id = $1::uuid AND item_id = $2::uuid AND custody_type = 'base' AND custody_vehicle_id IS NULL) AS balance`, w.tenantId, w.itemId);
    assert.deepEqual(actual, { items: 0, movements: 0, balance: 1000 });
    assert.equal((await call(w.autorA, "POST", route, body)).status, 201);
  });

  test("[FI-02] mesma chave, em sequência e em corrida: um abastecimento, um movimento, saldo abatido uma vez", async () => {
    // (a) reenvio em sequência: mesma chave + mesmo conteúdo → o abastecimento do primeiro, com 200 e replayed.
    {
      const w = await seedFrota();
      const chave = randomUUID();
      const first = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno({ client_action_id: chave }));
      const second = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno({ client_action_id: chave }));
      assert.deepEqual([first.status, second.status], [201, 200], JSON.stringify([first.body, second.body]));
      assert.equal(second.body.replayed, true);
      assert.equal(second.body.data?.id, first.body.data?.id);
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 0, saldo: 900 });
      assert.doesNotMatch(JSON.stringify([first.body, second.body]), new RegExp(chave, "i"), "a chave não volta na resposta");
    }
    // (b) reenvio em corrida: duas requisições simultâneas com a mesma chave → um ato só.
    {
      const w = await seedFrota();
      const chave = randomUUID();
      const replies = await Promise.all([
        call(w.autorA, "POST", "/fuel-logs", w.bodyInterno({ client_action_id: chave })),
        call(w.autorA, "POST", "/fuel-logs", w.bodyInterno({ client_action_id: chave })),
      ]);
      assert.deepEqual(replies.map((r) => r.status).sort(), [200, 201]);
      const ids = new Set(replies.map((r) => r.body.data?.id));
      assert.equal(ids.size, 1, "as duas respostas devolvem o mesmo abastecimento");
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 0, saldo: 900 });
    }
    // (b2) corrida com o tanque no fim: só há combustível para UM; o segundo envio devolve o primeiro, não "saldo insuficiente".
    for (let i = 0; i < 5; i += 1) {
      const w = await seedFrota();
      const pedido = w.bodyInterno({ client_action_id: randomUUID(), liters: 1000, total_value: 5500 });
      const replies = await Promise.all([call(w.autorA, "POST", "/fuel-logs", pedido), call(w.autorA, "POST", "/fuel-logs", pedido)]);
      assert.deepEqual(replies.map((r) => r.status).sort(), [200, 201], JSON.stringify(replies.map((r) => r.body)));
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 0, saldo: 0 });
    }
    // (b3) dois abastecimentos DIFERENTES do mesmo tanque ao mesmo tempo: os dois gravam, sem impasse.
    for (let i = 0; i < 5; i += 1) {
      const w = await seedFrota();
      const replies = await Promise.all([
        call(w.autorA, "POST", "/fuel-logs", w.bodyInterno({ client_action_id: randomUUID() })),
        call(w.autorB, "POST", "/fuel-logs", w.bodyInterno({ operator_id: w.autorB.userId, client_action_id: randomUUID() })),
      ]);
      assert.deepEqual(replies.map((r) => r.status), [201, 201], JSON.stringify(replies.map((r) => r.body)));
      assert.deepEqual(await estado(w), { abastecimentos: 2, movimentos: 2, estornos: 0, saldo: 800 });
    }
    // (c) mesma chave com conteúdo diferente, ou de outra pessoa → 409 sem detalhes do outro pedido.
    {
      const w = await seedFrota();
      const chave = randomUUID();
      const first = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno({ client_action_id: chave }));
      assert.equal(first.status, 201);
      const outroConteudo = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno({ client_action_id: chave, liters: 120, total_value: 660 }));
      assert.equal(outroConteudo.status, 409);
      assert.equal(outroConteudo.body.error?.reason, "client_action_conflict");
      assert.equal(outroConteudo.body.data, undefined);
      assert.doesNotMatch(JSON.stringify(outroConteudo.body), /liters|total_value/i, "o conflito não mostra dados do outro pedido");
      const outroAutor = await call(w.autorB, "POST", "/fuel-logs", w.bodyInterno({ client_action_id: chave }));
      assert.equal(outroAutor.status, 409);
      assert.equal(outroAutor.body.error?.reason, "client_action_conflict");
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 0, saldo: 900 }, "o conflito não mexe no estoque");
    }
    // (d) chave malformada → 400 invalid_uuid, nada gravado.
    {
      const w = await seedFrota();
      const reply = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno({ client_action_id: "123" }));
      assert.equal(reply.status, 400);
      assert.equal(reply.body.error?.reason, "invalid_uuid");
      assert.deepEqual(await estado(w), { abastecimentos: 0, movimentos: 0, estornos: 0, saldo: 1000 });
    }
    // (e) controle: sem chave, grava como hoje (um ato só, sem proteção de reenvio).
    {
      const w = await seedFrota();
      const first = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno());
      const second = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno());
      assert.deepEqual([first.status, second.status], [201, 201]);
      assert.notEqual(first.body.data?.id, second.body.data?.id);
      assert.deepEqual(await estado(w), { abastecimentos: 2, movimentos: 2, estornos: 0, saldo: 800 });
    }
  });

  test("[F0-15] falha depois da baixa desfaz abastecimento, movimento e saldo", async () => {
    // (A) criar: o banco recusa DEPOIS do abastecimento e da baixa → tudo desfeito.
    {
      const w = await seedFrota();
      const pedido = w.bodyInterno({ client_action_id: randomUUID() });
      const reply = await falhandoNoCommit(w, "fuel_logs", () => call(w.autorA, "POST", "/fuel-logs", pedido));
      assert.ok(reply.status >= 400, `a gravação falha (status ${reply.status})`);
      assert.deepEqual(await estado(w), { abastecimentos: 0, movimentos: 0, estornos: 0, saldo: 1000 }, "nenhum movimento sem abastecimento");
      // Sem a falha, o MESMO pedido grava: a recusa de antes veio só do banco, e a chave não ficou presa.
      assert.equal((await call(w.autorA, "POST", "/fuel-logs", pedido)).status, 201);
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 0, saldo: 900 });
    }
    // (B) saldo insuficiente → 409, e o abastecimento do mesmo ato também não fica.
    {
      const w = await seedFrota();
      const reply = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno({ liters: 1500, total_value: 8250 }));
      assert.equal(reply.status, 409);
      assert.equal(reply.body.error?.reason, "insufficient_balance");
      assert.deepEqual(await estado(w), { abastecimentos: 0, movimentos: 0, estornos: 0, saldo: 1000 });
    }
    // (C) desativar: o banco recusa a gravação do abastecimento DEPOIS da devolução → segue ativo e o saldo não muda.
    // (D) desativar: o banco recusa a devolução → segue ativo (nunca inativo com o combustível fora do tanque).
    for (const tabela of ["fuel_logs", "stock_movements"] as const) {
      const w = await seedFrota();
      const criado = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno());
      assert.equal(criado.status, 201, JSON.stringify(criado.body));
      const fuelLogId = criado.body.data.id as string;
      const reply = await falhandoNoCommit(w, tabela, () => call(w.autorA, "PATCH", `/fuel-logs/${fuelLogId}`, { is_active: false }));
      assert.ok(reply.status >= 400, `o desativar falha em ${tabela} (status ${reply.status})`);
      assert.equal(await ativo(w, fuelLogId), true, `o abastecimento segue ativo (falha em ${tabela})`);
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 0, saldo: 900 }, `o saldo não muda (falha em ${tabela})`);
      assert.equal((await call(w.autorA, "PATCH", `/fuel-logs/${fuelLogId}`, { is_active: false })).status, 200);
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 1, saldo: 1000 });
    }
  });

  test("[F0-16] reativar tanque próprio devolvido recusa e o saldo não muda", async () => {
    // tanque próprio: desativar devolve o combustível; reativar o que foi devolvido → 409 stock_baixa_reversed.
    {
      const w = await seedFrota();
      const criado = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno());
      assert.equal(criado.status, 201);
      const fuelLogId = criado.body.data.id as string;
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 0, saldo: 900 });

      const desativado = await call(w.autorA, "PATCH", `/fuel-logs/${fuelLogId}`, { is_active: false });
      assert.equal(desativado.status, 200);
      assert.equal(await ativo(w, fuelLogId), false);
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 1, saldo: 1000 }, "a devolução compensa o saldo");

      const reativado = await call(w.autorA, "PATCH", `/fuel-logs/${fuelLogId}`, { is_active: true });
      assert.equal(reativado.status, 409);
      assert.equal(reativado.body.error?.reason, "stock_baixa_reversed");
      assert.equal(await ativo(w, fuelLogId), false, "segue inativo");
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 1, saldo: 1000 }, "sem nova baixa, saldo igual");
    }
    // duas desativações juntas devolvem uma vez só; desativar e reativar juntos nunca deixam ativo com o tanque devolvido.
    // Cinco vezes cada par: a ordem de chegada varia.
    for (const outro of [false, true, false, true, false, true, false, true, false, true]) {
      const w = await seedFrota();
      const criado = await call(w.autorA, "POST", "/fuel-logs", w.bodyInterno());
      assert.equal(criado.status, 201);
      const fuelLogId = criado.body.data.id as string;
      const replies = await Promise.all([
        call(w.autorA, "PATCH", `/fuel-logs/${fuelLogId}`, { is_active: false }),
        call(w.autorA, "PATCH", `/fuel-logs/${fuelLogId}`, { is_active: outro }),
      ]);
      assert.equal(replies[0].status, 200);
      assert.ok([200, 409].includes(replies[1].status), `status ${replies[1].status}`);
      assert.equal(await ativo(w, fuelLogId), false);
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 1, estornos: 1, saldo: 1000 });
    }
    // controle: posto de fora (sem tanque próprio) desativa e reativa normalmente.
    {
      const w = await seedFrota();
      const criado = await call(w.autorA, "POST", "/fuel-logs", {
        vehicle_id: w.vehicleId,
        operator_id: w.autorA.userId,
        fueled_at: "2026-01-02T11:00:00.000Z",
        fuel_type: "diesel",
        liters: 25,
        total_value: 140,
        odometer: 50100,
        station: "Posto da rodovia",
      });
      assert.equal(criado.status, 201);
      const fuelLogId = criado.body.data.id as string;
      const desativado = await call(w.autorA, "PATCH", `/fuel-logs/${fuelLogId}`, { is_active: false });
      assert.equal(desativado.status, 200);
      const reativado = await call(w.autorA, "PATCH", `/fuel-logs/${fuelLogId}`, { is_active: true });
      assert.equal(reativado.status, 200);
      assert.equal(await ativo(w, fuelLogId), true);
      assert.deepEqual(await estado(w), { abastecimentos: 1, movimentos: 0, estornos: 0, saldo: 1000 }, "posto de fora não mexe no tanque");
    }
  });
}

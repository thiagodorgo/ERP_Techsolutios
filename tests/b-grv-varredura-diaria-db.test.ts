import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import type { ChargeRepository } from "../src/modules/charging/charge.repository.js";
import type { ChargeService, TenantAccrualSliceOptions } from "../src/modules/charging/charge.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-GRV-VARREDURA-DIARIA-500 (F1) — a volta de diárias no PostgreSQL migrado, SEM seed: o teste semeia o que usa. Roda sob
// o papel efêmero NOSUPERUSER NOBYPASSRLS (RLS FORCE de verdade); o caso de isolamento repete com o superusuário, que
// contorna a RLS e por isso prova o filtro explícito. Dados sintéticos; preço fictício.
//
// Tudo em `accrueTenantScan` ou `accrueTenantSlice` REAIS sobre o repositório Prisma. As pausas são por porta (promessa),
// nunca por relógio.

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const databaseUrl = process.env.DATABASE_URL?.trim();
const APPLICATION_NAME = buildApplicationName("grv-varredura");
const connectionString = databaseUrl ? withApplicationName(databaseUrl, APPLICATION_NAME) : undefined;
const CASE_TIMEOUT_MS = 600_000;
const DAY_MS = 86_400_000;
const SETUP_TIMEOUT_MS = 120_000;

if (!connectionString) {
  test("B-GRV-VARREDURA-DIARIA-500 F1 -db exige DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  type Org = { readonly tenantId: string; readonly profileId: string };
  type RunRow = {
    id: string;
    status: string;
    cursor_process_id: string | null;
    lease_token: string | null;
    processed_count: number;
    accrued_count: number;
    remaining_count: number | null;
    slice_count: number;
    finished_at: Date | null;
  };

  let admin: PrismaClient;
  let role: EphemeralRole;
  let makeRepository: (client: PrismaClient) => ChargeRepository;
  let makeTxRepository: (client: unknown) => ChargeRepository;
  let makeService: (repository: ChargeRepository) => ChargeService;
  const tenants: string[] = [];

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { PrismaChargeRepository, RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const { ChargeService: Service } = await import("../src/modules/charging/charge.service.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    makeRepository = (client) => new RlsPrismaChargeRepository(client);
    makeTxRepository = (client) => new PrismaChargeRepository(client as never);
    makeService = (repository) =>
      new Service(repository, async () => ({
        id: randomUUID(),
        tenantId: "sintetica",
        priceTableId: randomUUID(),
        name: "Diária",
        unitPrice: 10,
        currency: "BRL",
        origin: "test",
        status: "active",
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));
  });

  after(async () => {
    for (const tenantId of tenants) {
      await admin.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          // A trilha de custódia é append-only (gatilho): a limpeza do teste roda em modo réplica, só nesta tx.
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx as never, tenantId, []);
        },
        { timeout: SETUP_TIMEOUT_MS },
      );
    }
    await role?.drop();
    await admin?.$disconnect();
  });

  async function seedOrg(): Promise<Org> {
    const suffix = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({ data: { name: `Pátio Volta ${suffix}`, slug: `patio-volta-${suffix}` } });
    tenants.push(tenant.id);
    const daily = await admin.serviceCatalog.create({ data: { tenant_id: tenant.id, name: "Diária" } });
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: tenant.id, name: `Perfil ${suffix}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: daily.id },
    });
    return { tenantId: tenant.id, profileId: profile.id };
  }

  // `prefix` fixa os 4 primeiros dígitos do id (a ordem da volta); o resto vem da organização, para não repetir entre casos.
  async function seedProcesses(org: Org, count: number, enteredAt: Date, prefix?: string): Promise<void> {
    await admin.$executeRawUnsafe(
      `INSERT INTO impound_processes (id, tenant_id, profile_id, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, status, entered_at)
       SELECT CASE WHEN $5::text IS NULL THEN gen_random_uuid()
                   ELSE ($5::text || substr($1::text, 1, 4) || '-' || substr($1::text, 5, 4) || '-4000-8000-' || lpad(g::text, 12, '0'))::uuid END,
              $1::uuid, $2::uuid, 'TST' || LPAD(g::text, 5, '0'), 'Marca Sintética', 'Modelo Sintético', 'Cor Sintética', 'Autoridade Sintética', false, 'ACTIVE_CUSTODY', $3::timestamptz
       FROM generate_series(1, $4::int) AS g`,
      org.tenantId,
      org.profileId,
      enteredAt,
      count,
      prefix ?? null,
    );
  }

  async function processIds(org: Org): Promise<string[]> {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>("SELECT id::text AS id FROM impound_processes WHERE tenant_id = $1::uuid ORDER BY impound_processes.id", org.tenantId);
    return rows.map((row) => row.id);
  }

  // Quantas diárias, em quantos processos, e o maior número de linhas do MESMO dia no mesmo processo (tem de ser 1).
  async function dailies(org: Org): Promise<{ total: number; processes: number; worstRepeat: number }> {
    const [row] = await admin.$queryRawUnsafe<Array<{ total: number; processes: number; worstRepeat: number }>>(
      `SELECT COALESCE(sum(n), 0)::int AS total, count(DISTINCT process_id)::int AS processes, COALESCE(max(n), 0)::int AS "worstRepeat"
       FROM (SELECT process_id, ref_date, count(*) AS n FROM process_charges WHERE tenant_id = $1::uuid AND kind = 'DAILY' GROUP BY process_id, ref_date) AS by_day`,
      org.tenantId,
    );
    return row;
  }

  async function runs(org: Org): Promise<RunRow[]> {
    return admin.$queryRawUnsafe<RunRow[]>(
      `SELECT id::text AS id, status, cursor_process_id::text AS cursor_process_id, lease_token::text AS lease_token, processed_count, accrued_count, remaining_count, slice_count, finished_at
       FROM daily_accrual_runs WHERE tenant_id = $1::uuid ORDER BY started_at, id`,
      org.tenantId,
    );
  }

  async function expireLease(org: Org): Promise<void> {
    const changed = await admin.$executeRawUnsafe("UPDATE daily_accrual_runs SET lease_until = clock_timestamp() - interval '1 second' WHERE tenant_id = $1::uuid AND lease_token IS NOT NULL", org.tenantId);
    assert.equal(changed, 1, "havia uma reserva viva para vencer");
  }

  function slice(now: Date, overrides: Partial<TenantAccrualSliceOptions> = {}): TenantAccrualSliceOptions {
    return { clock: () => now.getTime(), maxProcesses: Number.POSITIVE_INFINITY, maxMs: Number.POSITIVE_INFINITY, minIntervalMs: 0, ...overrides };
  }

  // Repositório real com um observador antes de cada chamada: é por ele que o teste derruba o banco ou segura a passada.
  function observed(repository: ChargeRepository, around: (method: string, args: readonly unknown[], call: () => Promise<unknown>) => Promise<unknown>): ChargeRepository {
    return new Proxy(repository, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => around(String(property), args, () => (value as (...a: unknown[]) => Promise<unknown>).apply(target, args));
      },
    });
  }

  function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
    let open = (): void => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  }

  test("varredura: 1201 processos recebem a diaria numa volta", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    const now = new Date();
    await seedProcesses(org, 1201, new Date(now.getTime() - DAY_MS));
    const result = await makeService(makeRepository(role.client)).accrueTenantScan(org.tenantId, now);
    assert.deepEqual({ processed: result.processed, accrued: result.accrued, errors: result.errors }, { processed: 1201, accrued: 1201, errors: 0 });
    assert.deepEqual(await dailies(org), { total: 1201, processes: 1201, worstRepeat: 1 });
    const [run, ...others] = await runs(org);
    assert.equal(others.length, 0);
    assert.deepEqual(
      { status: run.status, processed: run.processed_count, accrued: run.accrued_count, remaining: run.remaining_count, lease: run.lease_token },
      { status: "completed", processed: 1201, accrued: 1201, remaining: 0, lease: null },
    );
  });

  test("varredura: 600 no teto nao tapam os demais", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    const now = new Date();
    const capped = new Date(now.getTime() - 200 * DAY_MS);
    const service = makeService(makeRepository(role.client));
    // Um processo real chega ao teto pelo motor; as diárias dele são copiadas para os outros 599 da mesma entrada.
    await seedProcesses(org, 600, capped, "0000");
    const [model] = await processIds(org);
    assert.equal((await service.accrueProcess(org.tenantId, model, now)).accrued, 180, "o teto de seis meses");
    await admin.$executeRawUnsafe(
      `INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount, currency, service_catalog_id)
       SELECT c.tenant_id, p.id, c.kind, c.period_seq, c.ref_date, c.quantity, c.unit_amount, c.total_amount, c.currency, c.service_catalog_id
       FROM process_charges c JOIN impound_processes p ON p.tenant_id = c.tenant_id AND p.id <> c.process_id
       WHERE c.tenant_id = $1::uuid AND c.process_id = $2::uuid`,
      org.tenantId,
      model,
    );
    await seedProcesses(org, 5, new Date(now.getTime() - DAY_MS), "ffff");
    const result = await service.accrueTenantScan(org.tenantId, now);
    assert.deepEqual({ processed: result.processed, accrued: result.accrued, errors: result.errors }, { processed: 605, accrued: 5, errors: 0 });
    const received = await admin.$queryRawUnsafe<Array<{ n: number }>>(
      "SELECT count(*)::int AS n FROM process_charges WHERE tenant_id = $1::uuid AND kind = 'DAILY' AND process_id::text LIKE 'ffff%'",
      org.tenantId,
    );
    assert.equal(received[0].n, 5, "os 5 abaixo do teto receberam");
    assert.equal((await dailies(org)).worstRepeat, 1);
  });

  test("varredura: queda no meio retoma do cursor sem repetir dia", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    const now = new Date();
    await seedProcesses(org, 300, new Date(now.getTime() - 2 * DAY_MS));
    const ids = await processIds(org);

    // O servidor cai logo DEPOIS de lançar a 1ª das 2 diárias do 130º processo: daí em diante nada mais responde.
    let dead = false;
    const falling = makeService(
      observed(makeRepository(role.client), async (method, args, call) => {
        if (dead) throw new Error("servidor caiu");
        const result = await call();
        if (method === "accrueDailyCharge" && (args[0] as { processId: string }).processId === ids[129]) dead = true;
        return result;
      }),
    );
    await assert.rejects(falling.accrueTenantSlice(org.tenantId, slice(now)), /servidor caiu/);
    const [crashed] = await runs(org);
    assert.equal(crashed.status, "running", "a volta não se declara completa");
    assert.equal(crashed.cursor_process_id, ids[124], "o ponto gravado é o do 125º");
    assert.equal((await dailies(org)).total, 129 * 2 + 1);

    await expireLease(org);
    const visited: string[] = [];
    const resumed = makeService(
      observed(makeRepository(role.client), (method, args, call) => {
        if (method === "loadAccrualContext") visited.push(args[1] as string);
        return call();
      }),
    );
    const result = await resumed.accrueTenantScan(org.tenantId, now);
    assert.equal(result.runId, crashed.id, "é a mesma volta");
    assert.deepEqual(visited, ids.slice(125), "começa do 126º e vai até o fim");
    assert.deepEqual(await dailies(org), { total: 600, processes: 300, worstRepeat: 1 });
    const [done, ...others] = await runs(org);
    assert.equal(others.length, 0);
    assert.deepEqual({ status: done.status, processed: done.processed_count, slices: done.slice_count }, { status: "completed", processed: 300, slices: 2 });
  });

  test("varredura: duas passadas ao mesmo tempo, uma ocupada", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    const now = new Date();
    await seedProcesses(org, 40, new Date(now.getTime() - DAY_MS));

    // Cinco tomadas de verdade ao mesmo tempo: a trava da organização deixa passar uma.
    const repository = makeRepository(role.client);
    const claims = await Promise.all(
      Array.from({ length: 5 }, () => repository.claimRun({ tenantId: org.tenantId, runDate: now.toISOString().slice(0, 10), token: randomUUID(), leaseMs: 600_000, minIntervalMs: 0 })),
    );
    assert.deepEqual(claims.map((claim) => claim.kind).sort(), ["busy", "busy", "busy", "busy", "claimed"]);
    assert.equal((await runs(org)).length, 1);
    await expireLease(org);

    // Duas passadas: a primeira fica parada no 10º processo enquanto a segunda tenta.
    const reached = gate();
    const release = gate();
    let visits = 0;
    const first = makeService(
      observed(makeRepository(role.client), async (method, _args, call) => {
        if (method === "loadAccrualContext" && (visits += 1) === 10) {
          reached.open();
          await release.opened;
        }
        return call();
      }),
    ).accrueTenantSlice(org.tenantId, slice(now));
    await reached.opened;
    const second = await makeService(makeRepository(role.client)).accrueTenantSlice(org.tenantId, slice(now));
    release.open();
    assert.equal(second.outcome, "busy");
    assert.equal(second.accrued, 0);
    assert.equal((await first).outcome, "completed");
    assert.deepEqual(await dailies(org), { total: 40, processes: 40, worstRepeat: 1 });
  });

  test("varredura: quem perdeu a reserva para de gravar", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    const now = new Date();
    await seedProcesses(org, 100, new Date(now.getTime() - DAY_MS));

    const reached = gate();
    const release = gate();
    let visits = 0;
    const slow = makeService(
      observed(makeRepository(role.client), async (method, _args, call) => {
        if (method === "loadAccrualContext" && (visits += 1) === 10) {
          reached.open();
          await release.opened;
        }
        return call();
      }),
    ).accrueTenantSlice(org.tenantId, slice(now));
    await reached.opened;
    await expireLease(org);
    const taker = await makeService(makeRepository(role.client)).accrueTenantSlice(org.tenantId, slice(now));
    assert.equal(taker.outcome, "completed", "a reserva vencida é retomada, e a volta termina");
    const before = await runs(org);
    release.open();
    const late = await slow;
    assert.equal(late.outcome, "lost");
    assert.equal(visits, 25, "parou no primeiro ponto depois de perder a reserva");
    assert.deepEqual(await runs(org), before, "a linha da volta não mudou mais");
    assert.deepEqual(await dailies(org), { total: 100, processes: 100, worstRepeat: 1 });
  });

  test("varredura: ponto atrasado e tomada ao mesmo tempo: a volta não recua", { timeout: CASE_TIMEOUT_MS }, async () => {
    for (const status of ["running", "completed"] as const) {
      const org = await seedOrg();
      await seedProcesses(org, 60, new Date());
      const ids = await processIds(org);
      const repository = makeRepository(role.client);
      const claimInput = () => ({ tenantId: org.tenantId, runDate: "2026-12-22", token: randomUUID(), leaseMs: 600_000, minIntervalMs: 0 });
      const owner = claimInput();
      const claimed = await repository.claimRun(owner);
      assert.ok(claimed.kind === "claimed");
      await expireLease(org);

      // O ponto atrasado do dono fica escrito e NÃO confirmado; a outra passada tenta tomar e espera por essa linha.
      const written = gate();
      const commit = gate();
      const late = admin.$transaction(
        async (tx) => {
          const kept = await makeTxRepository(tx).checkpointRun({
            tenantId: org.tenantId,
            runId: claimed.runId,
            token: owner.token,
            status,
            leaseMs: 600_000,
            cursorProcessId: ids[24],
            processedCount: 25,
            accruedCount: 25,
            errorCount: 0,
          });
          written.open();
          await commit.opened;
          return kept;
        },
        { timeout: SETUP_TIMEOUT_MS },
      );
      await written.opened;
      const taking = repository.claimRun(claimInput());
      try {
        await waitForOwnBlockedStatement(admin, { applicationName: APPLICATION_NAME, fragment: "UPDATE daily_accrual_runs", label: status });
      } finally {
        commit.open();
      }
      assert.equal(await late, true, status);
      const outcome = await taking;
      const row = (await runs(org)).find((run) => run.id === claimed.runId);
      assert.deepEqual(
        { status: row?.status, cursor: row?.cursor_process_id, processed: row?.processed_count, slices: row?.slice_count },
        { status, cursor: ids[24], processed: 25, slices: 1 },
        `${status}: o ponto gravado fica como estava`,
      );
      if (status === "running") {
        assert.equal(outcome.kind, "busy", "a reserva renovada vale");
        assert.equal(row?.lease_token, owner.token);
      } else {
        assert.ok(outcome.kind === "claimed" && outcome.runId !== claimed.runId, "volta terminada não reabre: começa outra");
      }
    }
  });

  test("varredura: organizacao vizinha intocada", { timeout: CASE_TIMEOUT_MS }, async () => {
    for (const [label, client] of [["papel sem bypass", role.client], ["superusuário", admin]] as const) {
      const org = await seedOrg();
      const neighbor = await seedOrg();
      const now = new Date();
      await seedProcesses(org, 3, new Date(now.getTime() - DAY_MS));
      await seedProcesses(neighbor, 4, new Date(now.getTime() - DAY_MS));
      const repository = makeRepository(client);
      const own = await processIds(org);
      assert.deepEqual(await repository.listAccrualCandidates(org.tenantId, 50), own, `${label}: a página só traz os da organização`);
      assert.equal(await repository.countAccrualCandidatesAfter(org.tenantId), 3, `${label}: a contagem é só da organização`);

      const claimed = await repository.claimRun({ tenantId: neighbor.tenantId, runDate: now.toISOString().slice(0, 10), token: randomUUID(), leaseMs: 600_000, minIntervalMs: 0 });
      assert.ok(claimed.kind === "claimed");
      const [neighborRun] = await runs(neighbor);
      const result = await makeService(repository).accrueTenantScan(org.tenantId, now);
      assert.deepEqual({ processed: result.processed, accrued: result.accrued }, { processed: 3, accrued: 3 }, label);
      assert.deepEqual(await dailies(neighbor), { total: 0, processes: 0, worstRepeat: 0 }, `${label}: nenhuma diária na vizinha`);

      // Nem com o id da volta e o token certos da vizinha uma organização mexe na volta dela.
      const crossed = await repository.checkpointRun({
        tenantId: org.tenantId,
        runId: neighborRun.id,
        token: neighborRun.lease_token as string,
        status: "completed",
        leaseMs: 1,
        processedCount: 9,
        accruedCount: 9,
        errorCount: 0,
      });
      assert.equal(crossed, false, label);
      assert.deepEqual(await runs(neighbor), [neighborRun], `${label}: a volta da vizinha não mudou`);
      assert.ok(await repository.lastAccrualProgressAt(org.tenantId), label);
    }
  });

  test("varredura: volta recente nao se repete e a forcada roda", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    const now = new Date();
    await seedProcesses(org, 5, new Date(now.getTime() - DAY_MS));
    // Resto da versão anterior: volta aberta sem reserva. A primeira tomada a fecha e começa outra.
    await admin.$executeRawUnsafe("INSERT INTO daily_accrual_runs (tenant_id, run_date, status) VALUES ($1::uuid, CURRENT_DATE, 'running')", org.tenantId);
    const service = makeService(makeRepository(role.client));
    const fiftyMinutes = { minIntervalMs: 50 * 60_000 };

    // Três fatias seguidas da MESMA organização: nenhuma encontra a própria reserva.
    const outcomes: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const result = await service.accrueTenantSlice(org.tenantId, slice(now, { ...fiftyMinutes, maxProcesses: 2 }));
      outcomes.push(`${result.outcome}:${result.remaining}`);
    }
    assert.deepEqual(outcomes, ["partial:3", "partial:1", "completed:0"]);
    const [legacy, lap, ...others] = await runs(org);
    assert.equal(others.length, 0);
    assert.equal(legacy.status, "failed", "o resto da versão anterior foi fechado");
    assert.ok(legacy.finished_at);
    assert.deepEqual({ status: lap.status, slices: lap.slice_count, processed: lap.processed_count, lease: lap.lease_token }, { status: "completed", slices: 3, processed: 5, lease: null });
    assert.deepEqual(await dailies(org), { total: 5, processes: 5, worstRepeat: 1 });

    assert.equal((await service.accrueTenantSlice(org.tenantId, slice(now, fiftyMinutes))).outcome, "not_due");
    assert.equal((await runs(org)).length, 2, "volta recente não abre outra");
    const forced = await service.accrueTenantScan(org.tenantId, now);
    assert.deepEqual({ processed: forced.processed, accrued: forced.accrued }, { processed: 5, accrued: 0 }, "a forçada roda e não repete dia");
    await admin.$executeRawUnsafe("UPDATE daily_accrual_runs SET finished_at = finished_at - interval '51 minutes' WHERE tenant_id = $1::uuid", org.tenantId);
    assert.equal((await service.accrueTenantSlice(org.tenantId, slice(now, fiftyMinutes))).outcome, "completed", "passados 50 minutos, roda de novo");
  });
}

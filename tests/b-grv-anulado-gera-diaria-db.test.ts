import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { captureSettled, expectAllFulfilled, waitForRoleSessionBlockedBy } from "./helpers/pg-barrier.js";

// B-GRV-ANULADO-GERA-DIARIA — depois de anulado, o processo não recebe diária por caminho nenhum: varredura, liberação,
// quitação, correção da data de entrada e lançamento direto, inclusive com a anulação correndo ao mesmo tempo.
// Três barreiras, cada uma olhada por um teste: anular congela (T-01), a varredura pula o anulado (T-02) e o lançamento
// recusa sob a trava (T-03). O código do produto roda SEMPRE no papel efêmero NOSUPERUSER NOBYPASSRLS; a conexão de
// administração só semeia e confere. O relógio é passado à varredura, nunca lido da máquina no meio do caso.

const connectionString = process.env.DATABASE_URL;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

if (!connectionString) {
  test("B-GRV-ANULADO-GERA-DIARIA exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole;
  let client: PrismaClient;
  let server: Server | undefined;
  let baseUrl = "";
  const tenants: string[] = [];

  type Store = InstanceType<typeof import("../src/modules/core-saas/store/core-saas.store.js").InMemoryCoreSaasStore>;
  type ChargeRepositoryPort = import("../src/modules/charging/charge.repository.js").ChargeRepository;
  type Tariff = import("../src/modules/tariffs/tariff.types.js").Tariff;
  let store: Store;

  type Org = { tenantId: string; userId: string; profileId: string; yardId: string; tariffId: string; serviceId: string };
  const PERMISSIONS = ["impound:read", "impound:create", "impound:update", "impound:void", "impound:correct_entry_date", "charging:read", "charging:create", "charging:settle"] as const;
  const actorOf = (org: Org) => ({ tenantId: org.tenantId, userId: org.userId, roles: ["legacy_unit_manager"] as const, permissions: PERMISSIONS });

  before(async () => {
    role = await createEphemeralRole(admin, connectionString);
    client = role.client;
    (globalThis as { prisma?: unknown }).prisma = client; // o produto inteiro usa o papel sem bypass
    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    store = new InMemoryCoreSaasStore();
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(store))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    for (const tenantId of tenants) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const table of [
          "process_charges", "daily_accrual_runs", "impound_void_actions", "impound_late_entry_grants", "custody_events",
          "impound_outbox_events", "process_notifications", "impound_processes", "audit_logs", "user_access_scopes",
          "jurisdiction_profiles", "tariffs", "price_tables", "service_catalog", "yards", "users",
        ]) {
          await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
        }
        await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
      });
    }
    await role?.drop();
    await admin.$disconnect();
  });

  async function seedOrg(label: string): Promise<Org> {
    const tenantId = randomUUID();
    const slug = `anulado-${label}-${tenantId.slice(0, 8)}`;
    tenants.push(tenantId);
    await admin.tenant.create({ data: { id: tenantId, name: slug, slug } });
    const user = await admin.user.create({ data: { tenant_id: tenantId, name: "Operação do pátio", email: `${tenantId}@example.invalid` } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const service = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const table = await admin.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    const tariff = await admin.tariff.create({ data: { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "50.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id } });
    const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio", address: "Rua Sintética, 1" } });
    store.saveTenant({ id: tenantId, name: slug, status: "active", modules: [], createdAt: new Date() });
    store.saveUser({ id: user.id, tenantId, name: "Operação do pátio", email: `${tenantId}@example.invalid`, roles: ["legacy_unit_manager"], branchIds: [], teams: [], status: "active", createdAt: new Date() });
    return { tenantId, userId: user.id, profileId: profile.id, yardId: yard.id, tariffId: tariff.id, serviceId: service.id };
  }

  async function seedProcess(org: Org, enteredAt: Date, over: { status?: string; frozenAt?: Date; voidedAt?: Date } = {}): Promise<string> {
    const row = await admin.impoundProcess.create({ data: {
      owner_name: "Pessoa proprietária",
      vehicle_plate: "ABC1D23",
      vehicle_model: "Modelo sintético",
      vehicle_color: "Prata",
      tenant_id: org.tenantId, yard_id: org.yardId, profile_id: org.profileId,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      status: over.status ?? "RECEPTION", entered_at: enteredAt, frozen_at: over.frozenAt ?? null, voided_at: over.voidedAt ?? null,
      origin_authority: "Autoridade de teste", vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria",
    } });
    return row.id;
  }

  async function voidByRoute(org: Org, processId: string): Promise<void> {
    const { resolvePermissionsForRoles } = await import("../src/modules/core-saas/permissions/catalog.js");
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/void`, {
      method: "POST",
      headers: {
        "content-type": "application/json", "x-tenant-id": org.tenantId, "x-user-id": org.userId, "x-role": "legacy_unit_manager",
        "x-permissions": resolvePermissionsForRoles(["legacy_unit_manager"]).join(","),
      },
      body: JSON.stringify({ reason: "Lançamento repetido", client_action_id: randomUUID() }),
    });
    assert.equal(response.status, 201, await response.text());
  }

  const readProcess = (id: string) =>
    admin.impoundProcess.findUniqueOrThrow({ where: { id }, select: { status: true, frozen_at: true, voided_at: true } });

  // O retrato do dinheiro: linhas de diária, soma líquida do livro e eventos de diária na cadeia.
  async function money(processId: string): Promise<{ dailies: number; total: string; events: number }> {
    const [row] = await admin.$queryRaw<Array<{ dailies: number; total: string; events: number }>>`
      SELECT (SELECT count(*)::int FROM process_charges WHERE process_id = ${processId}::uuid AND kind = 'DAILY') AS dailies,
             (SELECT COALESCE(sum(total_amount), 0)::numeric(12,2)::text FROM process_charges WHERE process_id = ${processId}::uuid) AS total,
             (SELECT count(*)::int FROM custody_events WHERE process_id = ${processId}::uuid AND type = 'CHARGE_ACCRUAL') AS events`;
    return row!;
  }
  const NOTHING = { dailies: 0, total: "0.00", events: 0 };

  const chargeService = async () => (await import("../src/modules/charging/charge.service.js")).createDefaultChargeService();
  const chargeRepository = async () => (await import("../src/modules/charging/charge-prisma.repository.js")).createPrismaChargeRepository();

  test("T-01 anulado em recepção não recebe diária na varredura do dia seguinte", async () => {
    const org = await seedOrg("t01");
    const base = new Date();
    const enteredAt = new Date(base.getTime() - HOUR);
    const voided = await seedProcess(org, enteredAt);
    const neighbor = await seedProcess(org, enteredAt);
    await voidByRoute(org, voided);

    const charges = await chargeService();
    const seen: unknown[] = [];
    for (const day of [1, 2]) {
      await charges.accrueTenantScan(org.tenantId, new Date(base.getTime() + day * DAY));
      seen.push({ day, voided: await money(voided), neighbor: await money(neighbor) });
    }
    assert.deepEqual(seen, [
      { day: 1, voided: NOTHING, neighbor: { dailies: 1, total: "50.00", events: 1 } },
      { day: 2, voided: NOTHING, neighbor: { dailies: 2, total: "100.00", events: 2 } },
    ]);
    const statement = await charges.getStatement(actorOf(org), voided, new Date(base.getTime() + 2 * DAY));
    assert.equal(statement.balance, "0.00");

    const row = await readProcess(voided);
    assert.equal(row.status, "CANCELLED");
    assert.ok(row.voided_at);
    assert.equal(row.frozen_at?.toISOString(), row.voided_at.toISOString(), "anular congela no instante da anulação");
  });

  test("T-02 anulado antigo sem congelamento também fica fora, em duas organizações", async () => {
    const [attributes] = await admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}`;
    assert.deepEqual(attributes, { rolsuper: false, rolbypassrls: false });

    const orgA = await seedOrg("t02a");
    const orgB = await seedOrg("t02b");
    const base = new Date();
    const enteredAt = new Date(base.getTime() - 5 * DAY - HOUR);
    // Anulado antes deste conserto: um dia e meio depois da chegada, sem `frozen_at`. Posto por SQL, porque a rota já congela.
    const legacy = { status: "CANCELLED", voidedAt: new Date(enteredAt.getTime() + 1.5 * DAY) };
    const voidedA = await seedProcess(orgA, enteredAt, legacy);
    const activeA = await seedProcess(orgA, enteredAt);
    const voidedB = await seedProcess(orgB, enteredAt, legacy);
    const activeB = await seedProcess(orgB, enteredAt);

    const repository = await chargeRepository();
    assert.deepEqual(await repository.listAccrualCandidates(orgA.tenantId, 500), [activeA], "a varredura só vê o ativo da própria organização");
    assert.deepEqual(await repository.listAccrualCandidates(orgB.tenantId, 500), [activeB]);
    assert.equal(await repository.loadAccrualContext(orgA.tenantId, activeB), undefined, "processo de outra organização é invisível");

    const charges = await chargeService();
    await charges.accrueTenantScan(orgA.tenantId, base);
    assert.deepEqual(await money(voidedA), NOTHING);
    assert.deepEqual(await money(activeA), { dailies: 5, total: "250.00", events: 5 });
    assert.deepEqual([await money(voidedB), await money(activeB)], [NOTHING, NOTHING], "a varredura de A não mexe em B");
    await charges.accrueTenantScan(orgB.tenantId, base);
    assert.deepEqual([await money(voidedB), await money(activeB)], [NOTHING, { dailies: 5, total: "250.00", events: 5 }]);

    // A guia conta o dia entre a chegada e a anulação, e nenhum depois: o número não cresce com o calendário.
    for (const later of [base, new Date(base.getTime() + 30 * DAY)]) {
      const statement = await charges.getStatement(actorOf(orgA), voidedA, later);
      assert.deepEqual(
        { nDue: statement.cap?.nDue, asOf: statement.asOf, balance: statement.balance },
        { nDue: 1, asOf: legacy.voidedAt.toISOString(), balance: "0.00" },
      );
    }
  });

  test("T-03 lançamento direto e corrida com a anulação não gravam", async () => {
    const org = await seedOrg("t03");
    const base = new Date();
    const enteredAt = new Date(base.getTime() - 2 * DAY - HOUR); // dois dias devidos ANTES da anulação e nunca lançados
    const { ChargeService } = await import("../src/modules/charging/charge.service.js");
    const { PrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { setTenantRlsContext } = await import("../src/database/rls.js");
    const repository = await chargeRepository();
    const tariff = async (): Promise<Tariff> => ({
      id: org.tariffId, tenantId: org.tenantId, priceTableId: randomUUID(), name: "Diária", unitPrice: 50, currency: "BRL",
      origin: "test", status: "active", isActive: true, createdAt: base, updatedAt: base,
    });

    // (a) A varredura já leu a lista; alguém anula; a varredura continua.
    const listed = await seedProcess(org, enteredAt);
    let candidates: readonly string[] = [];
    const paused = new Proxy(repository, {
      get(target, key) {
        if (key === "listAccrualCandidates") {
          return async (...args: Parameters<ChargeRepositoryPort["listAccrualCandidates"]>) => {
            const page = await target.listAccrualCandidates(...args);
            if (page.includes(listed)) {
              candidates = page;
              await voidByRoute(org, listed);
            }
            return page;
          };
        }
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await new ChargeService(paused, tariff).accrueTenantScan(org.tenantId, base);
    assert.ok(candidates.includes(listed), "a varredura precisa ter lido o processo ANTES da anulação");
    assert.equal((await readProcess(listed)).status, "CANCELLED");
    assert.deepEqual(await money(listed), NOTHING, "varredura parada entre a lista e o lançamento");

    // (b) O lançamento já passou pela leitura e espera a trava que a anulação segura.
    const raced = await seedProcess(org, enteredAt);
    const contender = await client.$transaction(
      async (tx) => {
        await setTenantRlsContext(tx, org.tenantId);
        const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        await new PrismaImpoundRepository(tx).voidProcessAtomic({
          tenantId: org.tenantId, processId: raced, yardId: org.yardId, actorId: org.userId,
          clientActionId: randomUUID(), requestHash: "a".repeat(64), reason: "Corrida", occurredAt: base,
        });
        const accrual = captureSettled(new ChargeService(repository, tariff).accrueProcess(org.tenantId, raced, base));
        await waitForRoleSessionBlockedBy(admin, {
          roleName: role.roleName, blockedByPid: backend!.pid, locktypes: ["transactionid", "tuple"], label: "lançamento atrás da anulação",
        });
        return { accrual };
      },
      { timeout: 60_000 },
    );
    expectAllFulfilled([await contender.accrual], "o lançamento que perdeu a corrida termina limpo");
    assert.deepEqual(await money(raced), NOTHING, "lançamento que esperava a trava da anulação");

    // (c) Chamada direta, nas duas formas, sobre um anulado antigo (sem congelamento) com dia devido antes da anulação.
    const legacy = await seedProcess(org, enteredAt, { status: "CANCELLED", voidedAt: base });
    const refDate = new Date(enteredAt.getTime() + DAY - 3 * HOUR).toISOString().slice(0, 10);
    const { computeDuePeriods } = await import("../src/modules/charging/charge.accrual.js");
    const first = computeDuePeriods({ t0: enteredAt, asOf: base, timezone: "America/Sao_Paulo", model: "ROLLING_24H", cap: "SIX_MONTHS", suspensions: [] })[0]!;
    const common = { tenantId: org.tenantId, processId: legacy, unitAmount: "50.00", tariffId: org.tariffId, currency: "BRL", occurredAt: base };
    assert.deepEqual(await repository.accrueDailyCharge({ ...common, duePeriodSeq: 1, refDate: first.refDate, refDateOccurrence: 1 }), { created: false });
    assert.deepEqual(await repository.accrueDailyCharge({ ...common, periodSeq: 1, refDate }), { created: false });
    assert.deepEqual(await money(legacy), NOTHING);
  });

  test("T-04 arrematado, liberado, ativo e já congelado seguem como hoje", async () => {
    const org = await seedOrg("t04");
    const base = new Date();
    const enteredAt = new Date(base.getTime() - 4 * DAY - HOUR);
    const frozenAt = new Date(base.getTime() - 2 * DAY);
    const auctioned = await seedProcess(org, enteredAt, { status: "AUCTIONED", frozenAt });
    const released = await seedProcess(org, enteredAt, { status: "RELEASED", frozenAt });
    const active = await seedProcess(org, enteredAt, { status: "ACTIVE_CUSTODY" });
    const frozen = await seedProcess(org, enteredAt, { frozenAt });

    const repository = await chargeRepository();
    assert.deepEqual([...(await repository.listAccrualCandidates(org.tenantId, 500))].sort(), [auctioned, active].sort());
    const charges = await chargeService();
    const seen: unknown[] = [];
    for (const day of [0, 1]) {
      await charges.accrueTenantScan(org.tenantId, new Date(base.getTime() + day * DAY));
      seen.push([(await money(auctioned)).total, (await money(released)).total, (await money(active)).total]);
    }
    assert.deepEqual(seen, [["100.00", "0.00", "200.00"], ["100.00", "0.00", "250.00"]]);

    await voidByRoute(org, frozen);
    const row = await readProcess(frozen);
    assert.equal(row.status, "CANCELLED");
    assert.equal(row.frozen_at?.toISOString(), frozenAt.toISOString(), "o congelamento anterior é preservado");
  });

  test("T-05 liberação, quitação e correção da data de entrada não lançam diária em anulado", async () => {
    const org = await seedOrg("t05");
    const actor = actorOf(org);
    const base = new Date();
    const enteredAt = new Date(base.getTime() - 3 * DAY - HOUR);
    const { closeDailiesInReleaseTransaction } = await import("../src/modules/charging/charge.accrual.service.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const charges = await chargeService();

    // Liberação: o fechamento das diárias que roda na transação da saída.
    const release = await seedProcess(org, enteredAt);
    await voidByRoute(org, release);
    await withTenantRls(client, org.tenantId, (tx) =>
      closeDailiesInReleaseTransaction({ tenantId: org.tenantId, processId: release, occurredAt: new Date(base.getTime() + DAY), actorId: org.userId }, tx));

    // Quitação: anulado antigo cujas diárias já foram zeradas por ajuste. O dia zerado volta a ser devido (A-01), então
    // nem o ato de quitação nem a varredura seguinte podem relançá-lo.
    const settled = await seedProcess(org, enteredAt, { status: "CANCELLED", voidedAt: base });
    for (const periodSeq of [1, 2, 3]) {
      const refDate = new Date(new Date(enteredAt.getTime() + periodSeq * DAY - 3 * HOUR).toISOString().slice(0, 10));
      const daily = await admin.processCharge.create({ data: { tenant_id: org.tenantId, process_id: settled, kind: "DAILY", period_seq: periodSeq, ref_date: refDate, quantity: "1.00", unit_amount: "50.00", total_amount: "50.00" } });
      await admin.processCharge.create({ data: { tenant_id: org.tenantId, process_id: settled, kind: "ADJUSTMENT", quantity: "1.00", unit_amount: "50.00", total_amount: "-50.00", adjustment_of_charge_id: daily.id } });
    }
    const settlement = await charges.settle(actor, settled, { client_action_id: randomUUID(), amount: "0.00", note: "Zerado por ajuste" });
    assert.equal(settlement.kind, "reconciliation");
    await charges.accrueProcess(org.tenantId, settled, new Date(base.getTime() + DAY));

    // Correção da data de entrada para três dias antes, pelo serviço, com a autorização diária.
    const corrected = await seedProcess(org, enteredAt);
    await voidByRoute(org, corrected);
    const { deriveBusinessDate } = await import("../src/config/business-time.js");
    const approver = await admin.user.create({ data: { tenant_id: org.tenantId, name: "Quem autoriza", email: `autoriza-${org.tenantId}@example.invalid` } });
    const grantDay = new Date(`${deriveBusinessDate(new Date())}T00:00:00.000Z`);
    for (const offset of [0, 1]) await admin.impoundLateEntryGrant.create({ data: { tenant_id: org.tenantId, requester_user_id: org.userId, approver_user_id: approver.id, scope: "impound_entry", reason: "Correção", valid_on: new Date(grantDay.getTime() + offset * DAY) } });
    const { createDefaultImpoundService } = await import("../src/modules/impound/impound.service.js");
    const earlier = new Date(enteredAt.getTime() - 3 * DAY);
    const updated = await (await createDefaultImpoundService()).update(actor as never, corrected, { entered_at: earlier.toISOString(), entry_date_reason: "Data digitada errada" });
    assert.equal(updated.enteredAt?.toISOString(), earlier.toISOString());

    assert.deepEqual(
      { release: await money(release), settled: await money(settled), corrected: await money(corrected) },
      { release: NOTHING, settled: { dailies: 3, total: "0.00", events: 0 }, corrected: NOTHING },
    );
  });
}

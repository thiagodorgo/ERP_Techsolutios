// B-LEG-M01-11 (fatia 11a) — analítico do painel de pátios: caminho de MEMÓRIA
// (CORE_SAAS_PERSISTENCE=memory). Cobre T-01..T-07 do plano. O contrato dos grupos 047 (por situação) e os
// quatro indicadores legados + 12 buckets são os mesmos nas duas fontes; a prova em Postgres fica em
// tests/patios-dashboard-analytics-db.test.ts (T-09..T-11).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp } from "../src/app.js";
import { ROLE_PERMISSIONS, type Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { LEGACY_ACCESS_ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
} from "../src/modules/impound/impound.service.js";
import { IMPOUND_STATUSES, type ImpoundActorContext, type ImpoundProcess, type ImpoundStatus } from "../src/modules/impound/impound.types.js";
import {
  createMemoryPatiosDashboardService,
  getMemoryPatiosDashboardRepositoryForTests,
} from "../src/modules/patios-dashboard/patios-dashboard.service.js";
import {
  allocateAnalyticsGroupBasisPoints,
  buildSituationGroups,
  buildTwelveMonthEntries,
  sumTwelveMonthEntries,
} from "../src/modules/patios-dashboard/patios-dashboard.analytics.js";
import type {
  PatiosDashboardActorContext,
  PatiosDashboardAnalyticsGroup,
  PatiosDashboardLegacyCards,
  PatiosDashboardPeriodInput,
  PatiosStatistics,
} from "../src/modules/patios-dashboard/patios-dashboard.types.js";

const USER_A = "33333333-3333-4333-8333-333333333333";
const ROUTE = "/api/v1/patios/dashboard/summary";
const NOV: PatiosDashboardPeriodInput = { startDate: "2026-11-01", endDate: "2026-11-30" };

function actor(tenantId: string): PatiosDashboardActorContext {
  return {
    tenantId,
    userId: USER_A,
    roles: ["manager"],
    permissions: ["impound:read"],
  };
}

function impoundActor(tenantId: string): ImpoundActorContext {
  return {
    tenantId,
    userId: USER_A,
    roles: ["manager"],
    permissions: ["impound:read"],
  };
}

function bareProcess(tenantId: string, overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade de teste",
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function seedProcess(process: ImpoundProcess): ImpoundProcess {
  getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  return process;
}

async function seedReleaseEvent(tenantId: string, processId: string, occurredAt: Date): Promise<void> {
  await getMemoryImpoundRepositoryForTests().appendEvent({
    tenantId,
    processId,
    event: { type: "RELEASE", payload: { kind: "STANDARD" }, occurredAt },
  });
}

async function analyticsFor(tenantId: string, period: PatiosDashboardPeriodInput, now: Date): Promise<PatiosStatistics> {
  const summary = await createMemoryPatiosDashboardService().getSummary(actor(tenantId), { period, type: "situation", now });
  assert.ok(summary.statistics, "statistics deve existir quando há período + type");
  return summary.statistics!;
}

function groupOf(statistics: PatiosStatistics, key: string): PatiosDashboardAnalyticsGroup {
  const group = statistics.groups?.find((candidate) => candidate.key === key);
  assert.ok(group, `grupo ${key} presente`);
  return group!;
}

async function withMemoryRoute(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server: Server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

function routeHeaders(tenantId: string, permissions: string): Record<string, string> {
  return { "x-tenant-id": tenantId, "x-user-id": USER_A, "x-role": "manager", "x-permissions": permissions };
}

// ── T-01 ───────────────────────────────────────────────────────────────────────────────────────────
test("T-01 · statistics_groups_match_legacy_fixture", async () => {
  const tenantId = randomUUID();
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05T10:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-10T10:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "RELEASED", enteredAt: new Date("2026-11-15T10:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "TRANSFERRED_OUT", enteredAt: new Date("2026-11-20T10:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-10-20T10:00:00.000Z") }));

  const statistics = await analyticsFor(tenantId, NOV, new Date("2026-12-15T12:00:00.000Z"));

  assert.equal(statistics.indicators.find((indicator) => indicator.key === "apprehended")?.count, 4);
  assert.equal(groupOf(statistics, "situation:active_custody").count, 2);
  assert.equal(groupOf(statistics, "situation:active_custody").percent, "50.00");
  assert.equal(groupOf(statistics, "situation:released").count, 1);
  assert.equal(groupOf(statistics, "situation:released").percent, "25.00");
  assert.equal(groupOf(statistics, "situation:transferred_out").count, 1);
  assert.equal(groupOf(statistics, "situation:transferred_out").percent, "25.00");
  assert.equal(groupOf(statistics, "situation:in_removal").count, 0, "situação sem item no período existe e vale zero");
  assert.equal(groupOf(statistics, "situation:in_removal").percent, "0.00");

  const total = groupOf(statistics, "situation:active_custody").total;
  assert.equal(statistics.groups!.reduce((sum, group) => sum + group.count, 0), total, "soma dos grupos == total");
  assert.equal(total, 4);
  const basisPointsSum = statistics.groups!.reduce((sum, group) => sum + Math.round(Number(group.percent) * 100), 0);
  assert.equal(basisPointsSum, 10_000, "percentuais somam 100% após arredondamento");
  assert.deepEqual(groupOf(statistics, "situation:active_custody").filter, {
    type: "situation",
    group: "situation:active_custody",
  });
});

// ── T-02 ───────────────────────────────────────────────────────────────────────────────────────────
test("T-02 · statistics_rejects_invalid_period_or_type", async () => {
  const tenantId = randomUUID();
  const validHeaders = routeHeaders(tenantId, "impound:read,impound:read_dashboard");
  await withMemoryRoute(async (base) => {
    const cases: Array<{ query: string; reason: string }> = [
      { query: "?startDate=2026-11-10&endDate=2026-11-01", reason: "invalid_period_range" },
      { query: "?startDate=2026-11-01", reason: "period_incomplete" },
      { query: "?startDate=x&endDate=2026-11-30", reason: "invalid_period_date" },
      { query: "?startDate=2099-01-01&endDate=2099-01-02", reason: "period_in_future" },
      { query: "?startDate=2026-11-01&endDate=2026-11-30&type=reason", reason: "invalid_report_type" },
      { query: "?type=situation", reason: "period_required" },
      { query: "?startDate=2025-01-01&endDate=2026-11-30&type=situation", reason: "period_window_exceeded" },
    ];
    for (const item of cases) {
      const response = await fetch(`${base}${ROUTE}${item.query}`, { headers: validHeaders });
      assert.equal(response.status, 400, `${item.query} deve devolver 400`);
      const body = (await response.json()) as { error: { code: string; reason: string } };
      assert.equal(body.error.code, "PATIOS_DASHBOARD_INVALID_PERIOD", item.query);
      assert.equal(body.error.reason, item.reason, item.query);
    }
  });
});

// ── T-03 ───────────────────────────────────────────────────────────────────────────────────────────
test("T-03 · dashboard_four_legacy_cards_and_12_months", async () => {
  const tenantId = randomUUID();
  const now = new Date("2026-12-15T12:00:00.000Z");
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2025-12-31T23:59:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-01-01T04:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "RELEASED", enteredAt: new Date("2026-06-15T12:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-12-10T12:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "AUCTION_ELIGIBLE", enteredAt: new Date("2026-12-11T12:00:00.000Z") }));
  const released = seedProcess(
    bareProcess(tenantId, { status: "RELEASED", enteredAt: new Date("2026-12-12T12:00:00.000Z") }),
  );
  await seedReleaseEvent(tenantId, released.id, new Date("2026-12-13T12:00:00.000Z"));

  const statistics = await analyticsFor(tenantId, NOV, now);
  const cards: PatiosDashboardLegacyCards = statistics.legacyCards!;
  assert.equal(cards.totalEntries12m, 5, "entradas da janela móvel de 12 meses (a anterior a 2026-01 não entra)");
  assert.equal(cards.currentMonthEntries, 3, "3 entradas em dezembro/2026");
  assert.equal(cards.inYard, 4, "3 ACTIVE_CUSTODY + 1 AUCTION_ELIGIBLE");
  assert.equal(cards.retired, 1, "1 processo com data de saída física");

  const entries = statistics.twelveMonthEntries!;
  assert.equal(entries.length, 12, "sempre 12 buckets consecutivos");
  assert.deepEqual(entries.map((entry) => entry.month), [
    "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
    "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
  ]);
  assert.equal(entries.find((entry) => entry.month === "2026-01")?.entries, 1);
  assert.equal(entries.find((entry) => entry.month === "2026-06")?.entries, 1);
  assert.equal(entries.find((entry) => entry.month === "2026-12")?.entries, 3);
  assert.equal(entries.filter((entry) => ["2026-02", "2026-03", "2026-04", "2026-05", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].includes(entry.month)).every((entry) => entry.entries === 0), true, "meses sem entrada valem zero real");
});

// ── T-04 ───────────────────────────────────────────────────────────────────────────────────────────
test("T-04 · dashboard_counts_new_exit_kinds_once", async () => {
  const tenantId = randomUUID();
  const transferredOnly = seedProcess(
    bareProcess(tenantId, { status: "TRANSFERRED_OUT", enteredAt: new Date("2026-11-05T10:00:00.000Z"), frozenAt: new Date("2026-11-20T10:00:00.000Z") }),
  );
  const transferredWithRelease = seedProcess(
    bareProcess(tenantId, { status: "TRANSFERRED_OUT", enteredAt: new Date("2026-11-06T10:00:00.000Z"), frozenAt: new Date("2026-11-21T10:00:00.000Z") }),
  );
  await seedReleaseEvent(tenantId, transferredWithRelease.id, new Date("2026-11-22T10:00:00.000Z"));
  const releasedOnly = seedProcess(
    bareProcess(tenantId, { status: "RELEASED", enteredAt: new Date("2026-11-07T10:00:00.000Z") }),
  );
  await seedReleaseEvent(tenantId, releasedOnly.id, new Date("2026-11-23T10:00:00.000Z"));

  const statistics = await analyticsFor(tenantId, NOV, new Date("2026-12-15T12:00:00.000Z"));
  assert.equal(statistics.indicators.find((indicator) => indicator.key === "released")?.count, 3, "cada saída física conta UMA vez por processo");
  assert.equal(
    statistics.analyticalList.filter((row) => row.processId === transferredOnly.id)[0]?.exitDate,
    "2026-11-20",
  );
  assert.equal(
    statistics.analyticalList.filter((row) => row.processId === transferredWithRelease.id)[0]?.exitDate,
    "2026-11-22",
    "max por processo entre release e exit_at",
  );
});

// ── T-05 ───────────────────────────────────────────────────────────────────────────────────────────
test("T-05 · statistics_group_deeplink_contract", async () => {
  const tenantId = randomUUID();
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05T10:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-06T10:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "RELEASED", enteredAt: new Date("2026-11-07T10:00:00.000Z") }));

  const statistics = await analyticsFor(tenantId, NOV, new Date("2026-12-15T12:00:00.000Z"));
  const group = groupOf(statistics, "situation:active_custody");
  assert.equal(group.count, 2);

  const list = await createMemoryImpoundService().list(impoundActor(tenantId), {
    group: group.filter.group,
    period_start: NOV.startDate,
    period_end: NOV.endDate,
    period_field: "entry",
  });
  assert.equal(list.total, group.count, "o deep link do grupo abre exatamente a população que gerou o número");
  assert.equal(list.total, 2);
  assert.ok(list.items.every((process) => process.status === "ACTIVE_CUSTODY"));
});

// ── T-06 ───────────────────────────────────────────────────────────────────────────────────────────
test("T-06 · dashboard_permission_matrix", async () => {
  const tenantId = randomUUID();
  const withRead = Object.keys(ROLE_PERMISSIONS)
    .filter((role) => (ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS] as readonly string[]).includes("impound:read"))
    .sort();
  const withDashboard = Object.keys(ROLE_PERMISSIONS)
    .filter((role) => (ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS] as readonly string[]).includes("impound:read_dashboard"))
    .sort();
  const financeReaders = ["finance", "legacy_finance"];
  assert.deepEqual(withDashboard, withRead.filter((role) => !financeReaders.includes(role)), "D-DONO-0101: Financeiro consulta a ficha sem ganhar o painel");
  const legacyReadRoles = Object.entries(LEGACY_ACCESS_ROLE_PERMISSIONS)
    .filter(([, permissions]) => permissions.includes("impound:read"))
    .map(([role]) => role);
  assert.ok(legacyReadRoles.length > 0, "o catálogo legado tem papéis leitores de pátio");
  assert.deepEqual(
    legacyReadRoles.filter((role) => !LEGACY_ACCESS_ROLE_PERMISSIONS[role as keyof typeof LEGACY_ACCESS_ROLE_PERMISSIONS].includes("impound:read_dashboard")),
    ["legacy_finance"],
    "só a consulta financeira nova fica fora dos leitores do painel",
  );
  for (const role of ["finance", "legacy_finance", "inventory", "support"]) {
    assert.equal(
      (ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS] as readonly string[]).includes("impound:read_dashboard"),
      false,
      `${role} não recebe a chave da tela`,
    );
  }

  await withMemoryRoute(async (base) => {
    const missingDashboard = await fetch(`${base}${ROUTE}`, {
      headers: routeHeaders(tenantId, "impound:read"),
    });
    assert.equal(missingDashboard.status, 403, "impound:read isolado não abre o painel");

    const missingRead = await fetch(`${base}${ROUTE}`, {
      headers: routeHeaders(tenantId, "impound:read_dashboard"),
    });
    assert.equal(missingRead.status, 403, "impound:read_dashboard isolado não abre o painel (A-06)");

    const allowed = await fetch(`${base}${ROUTE}`, {
      headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard"),
    });
    assert.equal(allowed.status, 200, "as duas chaves juntas abrem o painel");
  });
});

// ── T-07 ───────────────────────────────────────────────────────────────────────────────────────────
test("T-07 · dashboard_allowlist_and_empty_state", async () => {
  const tenantId = randomUUID();
  await withMemoryRoute(async (base) => {
    const response = await fetch(`${base}${ROUTE}?startDate=2026-11-01&endDate=2026-11-30&type=situation`, {
      headers: routeHeaders(tenantId, "impound:read,impound:read_dashboard"),
    });
    assert.equal(response.status, 200);
    const raw = await response.text();
    const payload = JSON.parse(raw) as { data: { statistics: PatiosStatistics } };
    const statistics = payload.data.statistics;
    assert.equal(statistics.groups!.length, IMPOUND_STATUSES.length, "todo estado FSM tem grupo, mesmo sem item");
    assert.ok(statistics.groups!.every((group) => group.count === 0 && group.total === 0 && group.percent === "0.00"));
    assert.deepEqual(statistics.legacyCards, {
      totalEntries12m: 0,
      currentMonthEntries: 0,
      inYard: 0,
      retired: 0,
    });
    assert.equal(statistics.twelveMonthEntries!.length, 12);
    assert.ok(statistics.twelveMonthEntries!.every((entry) => entry.entries === 0));

    assert.equal(/"tenantId"|"tenant_id"|"token"|"bucket"|"storageKey"|"base64"/.test(raw), false, "resumo sem campos proibidos (§2.8)");
  });
});

// ── T-V848 (conserto do #848) ───────────────────────────────────────────────────────────────────────────
test("T-V848-05 · volta848_business_day_window_is_consistent", async () => {
  const tenantId = randomUUID();
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-30T01:00:00.000Z") }));
  const p1 = seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-12-01T01:30:00.000Z") }));
  const p2 = seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2027-01-01T01:00:00.000Z") }));
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2027-01-01T03:00:00.000Z") }));

  const statistics = await analyticsFor(tenantId, { startDate: "2026-11-30", endDate: "2026-12-31" }, new Date("2027-01-15T12:00:00.000Z"));
  assert.equal(statistics.indicators.find((indicator) => indicator.key === "apprehended")?.count, 2);
  assert.equal(statistics.analyticalList.length, 2);
  assert.deepEqual(new Set(statistics.analyticalList.map((row) => row.processId)), new Set([p1.id, p2.id]));
  assert.deepEqual(new Set(statistics.analyticalList.map((row) => row.entryDate)), new Set(["2026-11-30", "2026-12-31"]));
  assert.equal(statistics.monthlySeries.find((point) => point.month === "2026-11")?.entries, 1);
  assert.equal(statistics.monthlySeries.find((point) => point.month === "2026-12")?.entries, 1);
  assert.equal(statistics.groups!.reduce((sum, group) => sum + group.count, 0), 2, "sum(groups)=apprehended=list.total");
  assert.equal(statistics.legacyCards?.totalEntries12m, 4, "a janela de 12 meses inclui 01/01 BRT");
  assert.equal(statistics.twelveMonthEntries!.find((point) => point.month === "2027-01")?.entries, 1);
});

test("T-V848-06 · volta848_group_percentages_close_exactly", () => {
  for (const size of [3, 6] as const) {
    const countsByStatus = new Map(IMPOUND_STATUSES.slice(0, size).map((status) => [status, 1] as const));
    const groups = buildSituationGroups(countsByStatus, size);
    const basisPoints = groups.reduce((sum, group) => sum + Math.round(Number(group.percent) * 100), 0);
    assert.equal(basisPoints, 10_000, `${size} grupos unitários somam exatamente 10.000 basis points`);
    assert.equal(groups.filter((group) => group.count > 0).length, size);
    assert.ok(groups.filter((group) => group.count === 0).every((group) => group.percent === "0.00"));
  }
  const emptyGroups = buildSituationGroups(new Map<ImpoundStatus, number>(), 0);
  assert.ok(emptyGroups.every((group) => group.count === 0 && group.percent === "0.00"));
  assert.deepEqual(allocateAnalyticsGroupBasisPoints([0, 0, 0], 0), [0, 0, 0]);
});

test("T-V848-07 · volta848_cohort_lower_bound_is_enforced", async () => {
  const tenantId = randomUUID();
  seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-09T12:00:00.000Z") }));
  const inside = seedProcess(bareProcess(tenantId, { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-12T12:00:00.000Z") }));

  const statistics = await analyticsFor(tenantId, { startDate: "2026-11-10", endDate: "2026-11-30" }, new Date("2026-12-15T12:00:00.000Z"));
  assert.equal(statistics.indicators.find((indicator) => indicator.key === "apprehended")?.count, 1);
  assert.equal(statistics.analyticalList.length, 1);
  assert.deepEqual(statistics.analyticalList.map((row) => row.processId), [inside.id]);
  assert.equal(groupOf(statistics, "situation:active_custody").count, 1);
  assert.equal(statistics.monthlySeries.find((point) => point.month === "2026-11")?.entries, 1);
});

test("T-V848-08 · volta848_missing_month_bucket_is_zero", () => {
  const now = new Date("2026-12-15T12:00:00.000Z");
  const countsByMonth = new Map<string, number>([["2026-11", 1]]);
  const entries = buildTwelveMonthEntries(countsByMonth, now);
  assert.equal(entries.find((point) => point.month === "2026-11")?.entries, 1);
  assert.equal(entries.filter((point) => point.month !== "2026-11").reduce((sum, point) => sum + point.entries, 0), 0);
  assert.equal(sumTwelveMonthEntries(countsByMonth, now), 1);
});

test("T-V848-09 · volta848_retired_requires_physical_exit_and_deduplicates", async () => {
  const tenantId = randomUUID();
  seedProcess(bareProcess(tenantId, { status: "CLOSED", enteredAt: new Date("2026-11-05T10:00:00.000Z") }));
  const dual = seedProcess(bareProcess(tenantId, { status: "TRANSFERRED_OUT", enteredAt: new Date("2026-11-06T10:00:00.000Z"), frozenAt: new Date("2026-11-22T10:00:00.000Z") }));
  await seedReleaseEvent(tenantId, dual.id, new Date("2026-11-23T10:00:00.000Z"));

  const statistics = await analyticsFor(tenantId, NOV, new Date("2026-12-15T12:00:00.000Z"));
  assert.equal(statistics.legacyCards?.retired, 1, "CLOSED sem saída não conta; saída dupla conta uma vez");
  assert.equal(statistics.indicators.find((indicator) => indicator.key === "released")?.count, 1);
});

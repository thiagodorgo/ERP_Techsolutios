import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { Prisma } from "@prisma/client";
import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import type { AccrualContext, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";
import {
  LegacyCatalogChargeAlreadyPostedError,
  LegacyDaysSettledError,
  RlsPrismaLegacyCheckRepository,
  registerLegacyCheckInTx,
  type LegacyCheckRepository,
  type RegisterLegacyCheckInput,
} from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { parseLegacyPaidOn, type LegacyCheckReviewSource } from "../src/modules/release/legacy-billed-period-check.dto.js";
import { resolveCheckedItem, CheckedItemPriceChangedError } from "../src/modules/release/legacy-billed-period-check-item.js";
import { LegacyBilledPeriodCheckService } from "../src/modules/release/legacy-billed-period-check.service.js";
import { assertLegacyThroughDay, legacyCheckDays, parseLegacyCheckBody } from "../src/modules/release/legacy-billed-period-check.validators.js";
import { createReleaseRouter } from "../src/modules/release/release.routes.js";

// B-LEG-M03-CONFERENCIA-PERIODO, fatia F2 — registrar, corrigir e revisar a conferência. O que depende do Postgres
// (corrida, isolamento, estorno e rito na transação) está em b-leg-m03-conferencia-registro-db.test.ts.

const TENANT = randomUUID();
const USER = randomUUID();
const PROCESS = randomUUID();
const YARD = randomUUID();
const CATALOG = randomUUID();
const ENTRY = new Date("2026-06-10T17:30:00.000Z"); // 14:30 no pátio
const NOW = new Date("2026-06-20T18:00:00.000Z"); // 15:00 no pátio

const reasonIs = (reason: string, status?: number) => (error: unknown) =>
  (error as { reason?: string }).reason === reason && (status === undefined || (error as { statusCode?: number }).statusCode === status);
const confirmed = (overrides: Record<string, unknown> = {}) => ({
  status: "confirmed", legacy_billed_through: "2026-06-14", other_charges: { answer: "none" }, expected_check_id: null, ...overrides,
});
const without = (body: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(body).filter(([name]) => name !== key));

function context(overrides: Partial<AccrualContext> = {}): AccrualContext {
  return {
    tenantId: TENANT, processId: PROCESS, enteredAt: ENTRY, timezone: "America/Sao_Paulo", scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: CATALOG, suspensions: [], legacyHold: true, legacyBilledThrough: null, ...overrides,
  } as AccrualContext;
}

function line(overrides: Partial<ProcessCharge>): ProcessCharge {
  return {
    id: randomUUID(), tenantId: TENANT, processId: PROCESS, kind: "DAILY", quantity: "1.00", unitAmount: "45.00", totalAmount: "45.00",
    currency: "BRL", createdAt: NOW, updatedAt: NOW, ...overrides,
  } as ProcessCharge;
}

// ── serviço e rota ──────────────────────────────────────────────────────────────────────────────────────────────
type Call = RegisterLegacyCheckInput;
function fakeService(options: { scope?: "ORGANIZATION" | "YARD"; review?: Partial<LegacyCheckReviewSource>; accrue?: () => Promise<{ examined: boolean; accrued: number; errors: number }>; refuse?: Error; checkItem?: (input: Call) => Promise<void> } = {}) {
  const calls: Call[] = [];
  const repository: LegacyCheckRepository = {
    register: async (input) => {
      calls.push(input);
      if (options.refuse) throw options.refuse;
      if (options.checkItem) await options.checkItem(input);
      return { id: randomUUID(), status: input.status, legacyBilledThrough: input.legacyBilledThrough, checkedAt: input.now, reversedDailies: 0 };
    },
    review: async () => ({ status: "pending", block: null, history: [], legacy: { paidOn: "2026-06-15" }, lines: [], context: context(), ...options.review }),
    queue: async () => ({ rows: [], total: 0, counts: { pending: 0, divergent: 0, confirmed: 0, promoted: 0 }, pendingByYard: [] }),
  };
  const service = new LegacyBilledPeriodCheckService({
    repository,
    getProcess: async (_actor, id) => {
      if (id !== PROCESS) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    },
    accessScopes: { listByUserForTenant: async () => [options.scope === "YARD" ? { scope_type: "YARD", yard_id: YARD } : { scope_type: "ORGANIZATION" }] },
    accrueProcess: options.accrue ?? (async () => ({ examined: true, accrued: 5, errors: 0 })),
    resolveTariff: async () => ({ id: randomUUID(), unitPrice: 45, currency: "BRL" }) as never,
    clock: () => NOW,
  });
  return { service, calls };
}

async function withApi(service: LegacyBilledPeriodCheckService, run: (call: (method: string, path: string, headers: Record<string, string>, body?: unknown) => Promise<{ status: number; body: Record<string, any> }>) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createReleaseRouter(undefined, async () => service));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    await run(async (method, path, headers, body) => {
      const response = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() as Record<string, any> };
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const headers = (role: string, permissions?: string) => ({
  "x-tenant-id": TENANT, "x-user-id": USER, "x-role": role, ...(permissions === undefined ? {} : { "x-permissions": permissions }),
});
const ALL = "charging:settle,release:process,charging:create";
const ROUTES = [
  ["POST", `/impound-processes/${PROCESS}/release/legacy-billed-period`, confirmed()],
  ["GET", `/impound-processes/${PROCESS}/release/legacy-billed-period/review`, undefined],
  ["GET", "/impound-processes/legacy-billed-periods/queue", undefined],
] as const;

test("conferencia aceita item de catalogo sem permitir valor digitado", async () => {
  const { service, calls } = fakeService({ scope: "YARD" });
  const body = confirmed({ other_charges: { answer: "posted", new_items: [
    { service_catalog_id: CATALOG, quantity: "2", seen_unit_price_cents: 4500 },
  ] } });
  await withApi(service, async (call) => {
    const response = await call("POST", `/impound-processes/${PROCESS}/release/legacy-billed-period`, headers("manager", "charging:settle,release:process"), body);
    assert.equal(response.status, 201, JSON.stringify(response.body));
  });
  assert.equal(calls.length, 1);
});

test("catalogo: valor digitado no novo formato e recusado", () => {
  assert.throws(() => parseLegacyCheckBody(confirmed({ other_charges: { answer: "posted", new_items: [
    { service_catalog_id: CATALOG, quantity: "2", seen_unit_price_cents: 4500, amount: "1.00" },
  ] } })), reasonIs("unexpected_field", 422));
});

test("catalogo: preco visto deve ser inteiro em centavos", () => {
  assert.throws(() => parseLegacyCheckBody(confirmed({ other_charges: { answer: "posted", new_items: [
    { service_catalog_id: CATALOG, quantity: "2", seen_unit_price_cents: 45.5 },
  ] } })), (error: unknown) => (error as { statusCode?: number }).statusCode === 422);
});

test("catalogo: resposta HTTP de preço alterado informa centavos atuais", async () => {
  const { service } = fakeService({ scope: "YARD", refuse: new CheckedItemPriceChangedError(4500) });
  await withApi(service, async (call) => {
    const body = confirmed({ other_charges: { answer: "posted", new_items: [{ service_catalog_id: CATALOG, quantity: "1", seen_unit_price_cents: 4000 }] } });
    const response = await call("POST", `/impound-processes/${PROCESS}/release/legacy-billed-period`, headers("manager", "charging:settle,release:process"), body);
    assert.deepEqual([response.status, response.body.error.reason, response.body.error.current_unit_price_cents], [409, "catalog_price_changed", 4500]);
  });
});

test("catalogo: quantidade e preço precisam ter formato válido", () => {
  const check = (quantity: unknown, price: unknown) => parseLegacyCheckBody(confirmed({ other_charges: { answer: "posted", new_items: [{ service_catalog_id: CATALOG, quantity, seen_unit_price_cents: price }] } }));
  for (const value of [undefined, "0", "-1", "1.234", "x"]) assert.throws(() => check(value, 4500), reasonIs("invalid_quantity", 422));
  for (const value of [undefined, -1, 45.5, "4500", Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => check("1", value), reasonIs("invalid_seen_price", 422));
});

test("registro: duas chaves e organizacao inteira", async () => {
  const whole = fakeService();
  await withApi(whole.service, async (call) => {
    for (const [method, path, body] of ROUTES) {
      const ok = await call(method, path, headers("manager", ALL), body);
      assert.equal(ok.status, method === "POST" ? 201 : 200, `${path}: ${JSON.stringify(ok.body)}`);
      for (const missing of ["release:process,charging:create", "charging:settle,charging:create"]) {
        assert.equal((await call(method, path, headers("manager", missing), body)).status, 403, `${path} sem uma das chaves`);
      }
      for (const role of ["platform_admin", "super_admin"]) {
        const refused = await call(method, path, headers(role), body);
        assert.deepEqual([refused.status, refused.body.error.reason], [403, "platform_identity_forbidden"], `${path} ${role}`);
      }
      // Pelos papéis, sem lista explícita: gestor e administrador têm as duas; financeiro lê e não quita; auditor só lê.
      for (const [role, status] of [["manager", ok.status], ["tenant_admin", ok.status], ["finance", 403], ["auditor", 403], ["operator", 403]] as const) {
        assert.equal((await call(method, path, headers(role), body)).status, status, `${path} ${role}`);
      }
    }
    const stranger = await call("POST", `/impound-processes/${randomUUID()}/release/legacy-billed-period`, headers("manager", ALL), confirmed());
    assert.deepEqual([stranger.status, stranger.body.error.reason], [404, "process_not_found"]);
  });
  const yardOnly = fakeService({ scope: "YARD" });
  await withApi(yardOnly.service, async (call) => {
    for (const [method, path, body] of ROUTES) {
      const ok = await call(method, path, headers("manager", ALL), body);
      assert.equal(ok.status, method === "POST" ? 201 : 200, `${path}: ${JSON.stringify(ok.body)}`);
    }
    // Quem é de um pátio confere no pátio dele; o valor digitado continua fechado.
    const typed = confirmed({ other_charges: { answer: "posted", new_items: [{ kind: "REMOVAL", description: "Reboque", amount: "150" }] } });
    const refused = await call("POST", ROUTES[0][1], headers("manager", ALL), typed);
    assert.deepEqual([refused.status, refused.body.error.reason], [403, "charge_permission_required"]);
  });
  assert.equal(yardOnly.calls.length, 1, "só a conferência chega ao repositório; o valor digitado não");
});

test("registro: resposta sobre as outras cobrancas e obrigatoria", async () => {
  assert.throws(() => parseLegacyCheckBody(without(confirmed(), "other_charges")), reasonIs("other_charges_required", 422));
  for (const [reason, body] of [
    ["other_charges_required", confirmed({ other_charges: {} })],
    ["other_charges_empty", confirmed({ other_charges: { answer: "posted" } })],
    ["other_charges_conflict", confirmed({ other_charges: { answer: "none", new_items: [{ kind: "ADDITIONAL", description: "Taxa", amount: "10" }] } })],
    ["removal_repeated", confirmed({ other_charges: { answer: "posted", new_items: [{ kind: "REMOVAL", description: "A", amount: "1" }, { kind: "REMOVAL", description: "B", amount: "1" }] } })],
    ["other_charges_repeated", confirmed({ other_charges: { answer: "posted", new_items: [{ kind: "ADDITIONAL", description: "Taxa de chave", amount: "1" }, { kind: "ADDITIONAL", description: " taxa  de CHAVE ", amount: "2" }] } })],
    ["invalid_amount", confirmed({ other_charges: { answer: "posted", new_items: [{ kind: "ADDITIONAL", description: "Taxa", amount: "0.00" }] } })],
    ["invalid_amount", confirmed({ other_charges: { answer: "posted", new_items: [{ kind: "ADDITIONAL", description: "Taxa", amount: "-5" }] } })],
    ["billed_through_or_nothing", confirmed({ legacy_billed_through: null })],
    ["billed_through_or_nothing", confirmed({ nothing_billed: true })],
    ["expected_check_required", without(confirmed(), "expected_check_id")],
    ["invalid_date", confirmed({ legacy_billed_through: "2026-02-30" })],
    ["note_required", { status: "divergent", expected_check_id: null, note: "  " }],
    ["divergent_only_note", { status: "divergent", expected_check_id: null, note: "não bate", other_charges: { answer: "none" } }],
    ["unexpected_field", confirmed({ tenant_id: randomUUID() })],
    ["note_too_long", confirmed({ note: "x".repeat(501) })],
  ] as const) {
    assert.throws(() => parseLegacyCheckBody(body), reasonIs(reason, 422), reason);
  }
  assert.deepEqual(parseLegacyCheckBody(confirmed({ legacy_billed_through: null, nothing_billed: true })).legacyBilledThrough, null);
  const masked = parseLegacyCheckBody(confirmed({ note: "cartão 4111 1111 1111 1111" }));
  assert.equal(masked.note?.includes("4111 1111 1111"), false, "número de cartão não fica no motivo");

  // Lançar cobrança nova pede também a permissão própria; apontar uma já lançada, não.
  const { service, calls } = fakeService();
  const posted = { answer: "posted", new_items: [{ kind: "REMOVAL", description: "Reboque", amount: "150" }] };
  await withApi(service, async (call) => {
    const path = ROUTES[0][1];
    const refused = await call("POST", path, headers("manager", "charging:settle,release:process"), confirmed({ other_charges: posted }));
    assert.deepEqual([refused.status, refused.body.error.reason], [403, "charge_permission_required"]);
    assert.equal(calls.length, 0);
    assert.equal((await call("POST", path, headers("manager", ALL), confirmed({ other_charges: posted }))).status, 201);
    assert.deepEqual(calls[0]?.otherCharges?.newItems, [{ kind: "REMOVAL", description: "Reboque", amount: "150.00" }]);
    const existing = { answer: "posted", existing_charge_ids: [randomUUID()] };
    assert.equal((await call("POST", path, headers("manager", "charging:settle,release:process"), confirmed({ other_charges: existing }))).status, 201);
  });
});

test("registro: pagamento adiantado pede a opcao e o motivo", () => {
  const days = legacyCheckDays({ ...context(), enteredAt: ENTRY }, NOW);
  assert.deepEqual(days, { entryDay: "2026-06-10", today: "2026-06-20", lastCapDay: "2026-12-06" });
  assertLegacyThroughDay({ prepaid: true }, "2026-06-25", "pagou adiantado", days);
  assertLegacyThroughDay({ prepaid: false }, "2026-06-20", null, days);
  assertLegacyThroughDay({ prepaid: false }, "2026-06-10", null, days);
  assert.throws(() => assertLegacyThroughDay({ prepaid: false }, "2026-06-21", "motivo", days), reasonIs("billed_through_in_future", 422));
  assert.throws(() => assertLegacyThroughDay({ prepaid: true }, "2026-06-21", null, days), reasonIs("billed_through_in_future", 422));
  assert.throws(() => assertLegacyThroughDay({ prepaid: true }, "2026-12-07", "motivo", days), reasonIs("billed_through_after_cap", 422));
  assert.throws(() => assertLegacyThroughDay({}, "2026-06-09", null, days), reasonIs("billed_through_before_entry", 422));
});

test("registro: falha ao lancar diaria depois de gravar nao desfaz nem esconde", async () => {
  const actor = { tenantId: TENANT, userId: USER, roles: ["manager"], permissions: ALL.split(",") } as never;
  const ok = await fakeService().service.register(actor, PROCESS, confirmed());
  assert.deepEqual(ok.effect, { reversedDailies: 0, postedDailies: 5, postingBlocked: false });
  for (const accrue of [async () => ({ examined: true, accrued: 0, errors: 1 }), async () => { throw new Error("banco fora"); }]) {
    assert.deepEqual((await fakeService({ accrue }).service.register(actor, PROCESS, confirmed())).effect, { reversedDailies: 0, postedDailies: 0, postingBlocked: true });
  }
  let accrued = 0;
  const divergent = fakeService({ accrue: async () => { accrued += 1; return { examined: true, accrued: 0, errors: 1 }; } });
  assert.deepEqual((await divergent.service.register(actor, PROCESS, { status: "divergent", note: "não bate", expected_check_id: null })).effect, { reversedDailies: 0, postedDailies: 0, postingBlocked: false });
  assert.equal(accrued, 0, "divergente não chama o motor");
});

test("registro: dia pago duas vezes diz os dias e o que fazer", async () => {
  const { service } = fakeService({ refuse: new LegacyDaysSettledError(["2026-06-15", "2026-06-16"]) });
  await withApi(service, async (call) => {
    const refused = await call("POST", ROUTES[0][1], headers("manager", ALL), confirmed());
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.body.error, {
      code: "RELEASE_LEGACY_CHECK_CONFLICT",
      reason: "legacy_billed_period_days_settled",
      message: "Estes dias já foram pagos no ERP: 15/06/2026, 16/06/2026. Faça a devolução pelo financeiro e registre. A conferência atual continua valendo.",
      days: ["2026-06-15", "2026-06-16"],
      next_step: "manual_refund",
    });
  });
});

// ── revisão ─────────────────────────────────────────────────────────────────────────────────────────────────────
test("revisao nunca mostra o valor do leilao", async () => {
  const removal = line({ kind: "REMOVAL", description: "Reboque", totalAmount: "150.00", unitAmount: "150.00" });
  const paid = line({ refDate: "2026-06-12", settledAt: NOW });
  const open = line({ refDate: "2026-06-13" });
  const legacy = { paidOn: "2026-06-15", auctionAmount: "9999.99" };
  const { service } = fakeService({ review: { lines: [removal, paid, open], legacy } });
  await withApi(service, async (call) => {
    const { status, body } = await call("GET", `${ROUTES[1][1]}?through=2026-06-14`, headers("manager", ALL));
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(Object.keys(body.data).sort(), ["blockedReason", "canPostNewItems", "current", "currentPaidStop", "effect", "entryDay", "evidence", "history", "lastCapDay", "legacy", "otherCharges", "status", "suggestion", "today"]);
    assert.deepEqual(body.data.legacy, { paidOn: "2026-06-15", paidOnIssue: null, items: null });
    const assertNoAuctionAmount = (value: unknown): void => {
      if (typeof value === "string") {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
          assert.equal(value.includes("9999"), false);
        }
      } else if (typeof value === "number") {
        assert.equal(String(value).includes("9999"), false);
      } else if (value && typeof value === "object") {
        for (const child of Object.values(value)) assertNoAuctionAmount(child);
      }
    };
    assertNoAuctionAmount(body);
    assert.deepEqual(body.data.otherCharges, [{ id: removal.id, kind: "REMOVAL", kindLabel: "Reboque", description: "Reboque", amount: "150.00", settled: false }]);
    // O efeito é o do motor: 5 diárias de 15 a 19/06, R$ 225,00, e o que resta do teto de 180.
    assert.deepEqual(body.data.effect, {
      legacyBilledThrough: "2026-06-14", requiresPrepaid: false, firstErpDay: "2026-06-15", dailyCount: 5, unitAmount: "45.00", total: "225.00",
      remainingCapDays: 170, reversedDailies: 1, settledDays: ["2026-06-12"], blocked: null,
      paidStopDay: null, paidStopBlockedBy: null, openAmount: "150.00",
    });
    const nothing = (await call("GET", ROUTES[1][1], headers("manager", ALL))).body.data.effect;
    assert.deepEqual([nothing.firstErpDay, nothing.dailyCount, nothing.total, nothing.settledDays], ["2026-06-10", 10, "450.00", []]);
    const prepaid = (await call("GET", `${ROUTES[1][1]}?through=2026-06-25`, headers("manager", ALL))).body.data.effect;
    assert.deepEqual([prepaid.requiresPrepaid, prepaid.firstErpDay, prepaid.dailyCount, prepaid.total], [true, "2026-06-26", 0, "0.00"]);
    assert.equal((await call("GET", `${ROUTES[1][1]}?through=2026-06-01`, headers("manager", ALL))).status, 422);
    assert.equal((await call("GET", `${ROUTES[1][1]}?through=ontem`, headers("manager", ALL))).status, 422);
    const unknown = await call("GET", `${ROUTES[1][1]}?other_charges=talvez`, headers("manager", ALL));
    assert.deepEqual([unknown.status, unknown.body.error.reason], [400, "invalid_other_charges"]);
  });
  assert.deepEqual(["2026-06-15", "2026-06-15 00:00:00", "0000-00-00", "", null, 15].map(parseLegacyPaidOn), ["2026-06-15", "2026-06-15", null, null, null, null]);

  // Promovido do arquivo: aparece na revisão, sem efeito e com o motivo.
  const promoted = fakeService({ review: { block: "legacy_billed_period_promoted_undecided" } });
  await withApi(promoted.service, async (call) => {
    const { body } = await call("GET", ROUTES[1][1], headers("manager", ALL));
    assert.deepEqual([body.data.blockedReason, body.data.effect], ["legacy_billed_period_promoted_undecided", null]);
  });
});

// ── a transação, com um banco de mentira que só responde ao que este caminho lê ──────────────────────────────────
type FakeCheck = { id: string; status: string; legacy_billed_through: Date | null; other_charges: string | null; other_charge_ids: string[]; checked_at: Date };
function fakeTx(options: { mapped?: boolean; promoted?: boolean; enteredAt?: Date | null; status?: string; releases?: number } = {}) {
  const checks: FakeCheck[] = [];
  const audits: Array<Record<string, any>> = [];
  const charges: unknown[] = [];
  const enteredAt = options.enteredAt === undefined ? ENTRY : options.enteredAt;
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("FROM yards")) return [{ id: YARD, financial_account_id: null }];
      if (sql.includes("FROM users")) return [{ id: USER }];
      if (sql.includes("impound_daily_suspensions")) return [];
      if (sql.includes("regime_daily_model")) {
        return [{
          entered_at: enteredAt, frozen_at: null, timezone: "America/Sao_Paulo", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS",
          daily_service_catalog_id: CATALOG, branch_id: null, vehicle_category: null, regime_daily_date_midnight_rule: false,
          regime_daily_date_overnight_rule: false, regime_daily_free_allowance: null, regime_daily_quantity_cap: null,
        }];
      }
      if (sql.includes("FROM impound_processes")) return [{ status: options.status ?? "ACTIVE_CUSTODY", entered_at: enteredAt, yard_id: YARD, profile_id: randomUUID() }];
      throw new Error(`consulta não prevista: ${sql}`);
    },
    $executeRaw: async (strings: TemplateStringsArray, tenantId: string, ids: string[]) => {
      assert.match(strings.join("?"), /SELECT id FROM service_catalog[\s\S]+ORDER BY id FOR SHARE/);
      assert.equal(tenantId, TENANT);
      assert.deepEqual(ids, [CATALOG]);
      return 0;
    },
    userAccessScope: { findMany: async () => [{ scope_type: "ORGANIZATION" }] },
    legacyRecordMap: { count: async () => (options.mapped === false ? 0 : 1) },
    historicalLink: { count: async () => (options.promoted ? 1 : 0) },
    impoundRelease: { count: async () => options.releases ?? 0 },
    processCharge: { findMany: async () => charges },
    serviceCatalog: { findMany: async () => [{ id: CATALOG, name: "Distância especial" }] },
    legacyBilledPeriodCheck: {
      findFirst: async () => checks.at(-1) ?? null,
      findMany: async () => checks,
      create: async ({ data }: { data: FakeCheck }) => { checks.push(data); return data; },
    },
    auditLog: { create: async ({ data }: { data: Record<string, any> }) => { audits.push(data); return data; } },
  };
  const register = (body: Record<string, unknown>) => registerLegacyCheckInTx(tx as unknown as Prisma.TransactionClient, {
    ...parseLegacyCheckBody(body), tenantId: TENANT, processId: PROCESS, now: NOW,
    actor: { tenantId: TENANT, userId: USER, roles: ["manager"], permissions: [] } as never,
  });
  return { checks, audits, charges, register };
}

test("registro: segunda pessoa recebe 409", async () => {
  const db = fakeTx();
  const first = await db.register(confirmed());
  await assert.rejects(db.register(confirmed({ legacy_billed_through: "2026-06-12" })), reasonIs("legacy_billed_period_changed", 409));
  await assert.rejects(db.register(confirmed({ expected_check_id: randomUUID(), note: "motivo" })), reasonIs("legacy_billed_period_changed", 409));
  assert.deepEqual([db.checks.length, db.audits.length], [1, 1], "a segunda não grava");
  // Com o registro lido, corrigir exige o motivo.
  await assert.rejects(db.register(confirmed({ expected_check_id: first.id })), reasonIs("note_required", 422));
  await db.register(confirmed({ expected_check_id: first.id, legacy_billed_through: "2026-06-12", note: "recibo conferido de novo" }));
  assert.equal(db.checks.length, 2);
  assert.deepEqual(db.audits[1]?.metadata, {
    processId: PROCESS, status: "confirmed", previousStatus: "confirmed", legacyBilledThrough: "2026-06-12", previousLegacyBilledThrough: "2026-06-14",
    prepaid: false, otherCharges: "none", otherChargeIds: [], reversedDailies: 0,
  });
  assert.equal(JSON.stringify(db.audits).includes("recibo conferido"), false, "o motivo não vai para a auditoria");
});

test("registro: promovido pode ser conferido e comum e recusado", async () => {
  const promoted = fakeTx({ mapped: false, promoted: true });
  assert.equal((await promoted.register(confirmed())).status, "confirmed");
  const common = fakeTx({ mapped: false });
  await assert.rejects(common.register(confirmed()), reasonIs("legacy_billed_period_not_applicable", 409));
  assert.deepEqual([promoted.checks.length, promoted.audits.length], [1, 1]);
  assert.deepEqual([common.checks.length, common.audits.length], [0, 0]);
});

test("registro: sem data de entrada recusa", async () => {
  const db = fakeTx({ enteredAt: null });
  for (const body of [confirmed(), { status: "divergent", note: "não bate", expected_check_id: null }]) {
    await assert.rejects(db.register(body), reasonIs("legacy_billed_period_entry_missing", 409));
  }
  assert.deepEqual([db.checks.length, db.audits.length], [0, 0]);
});

test("registro: liberacao aberta ou processo encerrado recusa", async () => {
  await assert.rejects(fakeTx({ releases: 1 }).register(confirmed()), reasonIs("legacy_billed_period_release_active", 409));
  for (const status of ["RELEASED", "AUCTION_CLOSED", "DIRECT_RECYCLING", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"]) {
    await assert.rejects(fakeTx({ status }).register(confirmed()), reasonIs("legacy_billed_period_release_active", 409), status);
  }
  // Fora para reparo, a custódia não acabou: a conferência continua possível.
  assert.equal((await fakeTx({ status: "RELEASED_FOR_REPAIR" }).register(confirmed())).status, "confirmed");
});


test("catálogo: reenviar serviço em pé recusa e identifica cobrança existente", async () => {
  const db = fakeTx();
  const chargeId = randomUUID();
  db.charges.push({ id: chargeId, tenant_id: TENANT, process_id: PROCESS, kind: "ADDITIONAL",
    description: "Distância", quantity: "2.00", unit_amount: "45.00", total_amount: new Prisma.Decimal("90.00"), currency: "BRL",
    service_catalog_id: CATALOG, informed_quantity: "2.00", franchise_applied: null, cap_applied: null, cap_base_quantity: null,
    created_at: NOW, updated_at: NOW });
  const body = confirmed({ other_charges: { answer: "posted", new_items: [{ service_catalog_id: CATALOG, quantity: "3", seen_unit_price_cents: 4500 }] } });
  await assert.rejects(db.register(body), (error: unknown) => {
    const e = error as { statusCode?: number; reason?: string; existingChargeId?: string };
    return e.statusCode === 409 && e.reason === "legacy_catalog_charge_already_posted" && e.existingChargeId === chargeId;
  });
  assert.equal(db.charges.length, 1);
  assert.equal(db.checks.length, 0);
});

test("catálogo: limite de quantidade da coluna é aplicado na rota", async () => {
  const { service, calls } = fakeService({ scope: "YARD" });
  await withApi(service, async (call) => {
    const body = confirmed({ other_charges: { answer: "posted", new_items: [{ service_catalog_id: CATALOG, quantity: "10000000000.00", seen_unit_price_cents: 4500 }] } });
    const response = await call("POST", ROUTES[0][1], headers("manager", "charging:settle,release:process"), body);
    assert.equal(response.status, 422);
    assert.match(response.body.error.message, /9999999999\.99/);
  });
  assert.equal(calls.length, 0);
});

test("catálogo: o mesmo serviço não é aceito duas vezes no envio", () => {
  const item = { service_catalog_id: CATALOG, quantity: "2", seen_unit_price_cents: 4500 };
  assert.throws(() => parseLegacyCheckBody(confirmed({ other_charges: { answer: "posted", new_items: [item, { ...item, quantity: "3" }] } })), reasonIs("legacy_catalog_charge_repeated", 409));
});

test("catálogo: item lançado a zero pela franquia também não é reenviado", async () => {
  const db = fakeTx();
  const id = randomUUID();
  db.charges.push({ id, tenant_id: TENANT, process_id: PROCESS, kind: "ADDITIONAL", description: "Franquia", quantity: "0.00", unit_amount: "45.00", total_amount: new Prisma.Decimal("0.00"), currency: "BRL", service_catalog_id: CATALOG, informed_quantity: "1.00", franchise_applied: "1.00", cap_applied: "0.00", cap_base_quantity: "0.00", created_at: NOW, updated_at: NOW });
  const body = confirmed({ other_charges: { answer: "posted", new_items: [{ service_catalog_id: CATALOG, quantity: "2", seen_unit_price_cents: 4500 }] } });
  await assert.rejects(db.register(body), (error: unknown) => (error as { reason?: string; existingChargeId?: string }).reason === "legacy_catalog_charge_already_posted" && (error as { existingChargeId?: string }).existingChargeId === id);
  assert.equal(db.charges.length, 1);
});


test("catálogo: conflito HTTP devolve item já lançado para correção", async () => {
  const existing = line({ kind: "ADDITIONAL", serviceCatalogId: CATALOG, informedQuantity: "2.00", totalAmount: "90.00" });
  const { service } = fakeService({ scope: "YARD", refuse: new LegacyCatalogChargeAlreadyPostedError(existing) });
  await withApi(service, async (call) => {
    const body = confirmed({ other_charges: { answer: "posted", new_items: [{ service_catalog_id: CATALOG, quantity: "3", seen_unit_price_cents: 4500 }] } });
    const response = await call("POST", ROUTES[0][1], headers("manager", "charging:settle,release:process"), body);
    assert.equal(response.status, 409);
    assert.deepEqual(response.body.error.existing_charge, { id: existing.id, service_catalog_id: CATALOG, quantity: "2.00", total_amount: "90.00" });
  });
});


test("catálogo: total que não cabe no banco responde 422 pela rota", async () => {
  const { service } = fakeService({ scope: "YARD", checkItem: async (input) => {
    const item = input.otherCharges!.newItems[0]!;
    assert.ok("serviceCatalogId" in item);
    await resolveCheckedItem(item, { tenantId: TENANT, processId: PROCESS, profileId: randomUUID(), context: context(), enteredAt: ENTRY, actorId: USER, now: NOW }, {
      findService: async () => ({ id: CATALOG, tenantId: TENANT, name: "Distância", isActive: true, status: "active" }) as never,
      resolveTariff: async () => ({ id: randomUUID(), tenantId: TENANT, priceTableId: randomUUID(), serviceCatalogId: CATALOG, unitPrice: 45, currency: "BRL", billingMode: "DISTANCE" }) as never,
    });
  } });
  await withApi(service, async (call) => {
    const body = confirmed({ other_charges: { answer: "posted", new_items: [{ service_catalog_id: CATALOG, quantity: "9999999999.99", seen_unit_price_cents: 4500 }] } });
    const response = await call("POST", ROUTES[0][1], headers("manager", "charging:settle,release:process"), body);
    assert.deepEqual([response.status, response.body.error.reason], [422, "item_total_out_of_range"]);
    assert.match(response.body.error.message, /9999999999\.99/);
  });
});


test("duplicidade: manual e catálogo no mesmo pedido usa nome do banco", async () => {
  const db = fakeTx();
  const manual = { kind: "ADDITIONAL", description: "  DISTANCIA   especial ", amount: "90.00" };
  const catalog = { service_catalog_id: CATALOG, quantity: "2", seen_unit_price_cents: 4500 };
  for (const items of [[manual, catalog], [catalog, manual]]) {
    await assert.rejects(db.register(confirmed({ other_charges: { answer: "posted", new_items: items } })), (error: any) => error.statusCode === 422 && /quantidade/i.test(error.message));
    assert.deepEqual([db.charges.length, db.checks.length, db.audits.length], [0, 0, 0]);
  }
});

test("duplicidade: manuais normalizados no mesmo pedido são recusados", () => {
  const items = [{ kind: "ADDITIONAL", description: "Taxa Especial", amount: "90.00" }, { kind: "ADDITIONAL", description: " taxa   especiál ", amount: "90.00" }];
  assert.throws(() => parseLegacyCheckBody(confirmed({ other_charges: { answer: "posted", new_items: items } })), reasonIs("other_charges_repeated", 422));
});

test("duplicidade: catálogo não relança manual anterior com nome equivalente", async () => {
  const db = fakeTx();
  db.charges.push({ id: randomUUID(), tenant_id: TENANT, process_id: PROCESS, kind: "ADDITIONAL", description: " DISTANCIA  especial ", quantity: "1.00", unit_amount: "90.00", total_amount: new Prisma.Decimal("90.00"), currency: "BRL", created_at: NOW, updated_at: NOW });
  const item = { service_catalog_id: CATALOG, quantity: "2", seen_unit_price_cents: 4500 };
  await assert.rejects(db.register(confirmed({ other_charges: { answer: "posted", new_items: [item] } })), (error: any) => error.statusCode === 422 && /quantidade/i.test(error.message));
  assert.deepEqual([db.charges.length, db.checks.length, db.audits.length], [1, 0, 0]);
});

test("duplicidade: manual não relança catálogo anterior com nome equivalente", async () => {
  const db = fakeTx();
  db.charges.push({ id: randomUUID(), tenant_id: TENANT, process_id: PROCESS, kind: "ADDITIONAL", description: "outra descrição gravada", service_catalog_id: CATALOG, quantity: "2.00", unit_amount: "45.00", total_amount: new Prisma.Decimal("90.00"), currency: "BRL", created_at: NOW, updated_at: NOW });
  const item = { kind: "ADDITIONAL", description: "distancia especial", amount: "90.00" };
  await assert.rejects(db.register(confirmed({ other_charges: { answer: "posted", new_items: [item] } })), (error: any) => error.statusCode === 422 && /quantidade/i.test(error.message));
  assert.deepEqual([db.charges.length, db.checks.length, db.audits.length], [1, 0, 0]);
});

test("fila rápida consulta cartões, total e página em um só retrato", async () => {
  const queries: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
    userAccessScope: { findMany: async () => [{ scope_type: "ORGANIZATION" }] },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      queries.push(sql);
      return sql.includes("queue_rows AS MATERIALIZED")
        ? [{ id: null, total: 1, summary: [{ conference: "pending", yard_id: YARD, yard_name: "Pátio A", n: 2 }] }]
        : [];
    },
  };
  const client = { $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx) };
  const repo = new RlsPrismaLegacyCheckRepository(client as never);
  const result = await repo.queue(
    { tenantId: TENANT, userId: USER, roles: ["manager"], permissions: [] } as never,
    { status: "pending", limit: 50, offset: 50 },
    NOW,
  );

  assert.equal(queries.length, 1, "a mesma instrução deve produzir a página e seus contadores");
  assert.match(queries[0]!, /FROM queue_rows[\s\S]+FROM matching[\s\S]+FROM queue_rows/);
  assert.deepEqual(result, {
    rows: [], total: 1, counts: { pending: 2, divergent: 0, confirmed: 0, promoted: 0 },
    pendingByYard: [{ yardId: YARD, yardName: "Pátio A", count: 2 }],
  });
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { Prisma } from "@prisma/client";
import express from "express";

import { installFinalErrorHandler } from "../src/infra/http/final-error-handler.js";
import { assertLegacyRemovalAllowedTx, PrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { InMemoryRemovalUnitRunner } from "../src/modules/charging/charge.repository.js";
import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import type { AccrualContext } from "../src/modules/charging/charge.types.js";
import { legacyRemovalState, type LegacyBilledPeriodResult } from "../src/modules/release/release-legacy-billed-period.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";

const tenantId = randomUUID();
const userId = randomUUID();
const processId = randomUUID();
const serviceCatalogId = randomUUID();
const enteredAt = new Date("2026-06-01T12:00:00Z");
const through = new Date("2026-06-05T00:00:00Z");
const tariff: Tariff = {
  id: randomUUID(), tenantId, serviceCatalogId, unitPrice: 40, currency: "BRL", billingMode: "UNIT",
  priceTableId: randomUUID(), origin: "test", isActive: true, status: "active", createdAt: enteredAt, updatedAt: enteredAt,
};

type Check = {
  status: "confirmed" | "divergent";
  legacy_billed_through: Date | null;
  other_charges: "none" | "posted" | null;
};
const confirmed: Check = { status: "confirmed", legacy_billed_through: through, other_charges: "none" };

const refusals = [
  { name: "recebida no antigo", check: confirmed, reason: "legacy_removal_settled_in_legacy" },
  {
    name: "somente taxa em aberto",
    check: { ...confirmed, other_charges: "posted" } as const,
    postedKind: "ADDITIONAL" as const,
    reason: "legacy_removal_settled_in_legacy",
  },
  { name: "sem conferência", check: null, reason: "legacy_billed_period_unconfirmed" },
  {
    name: "conferência sem resposta sobre outras cobranças",
    check: { ...confirmed, other_charges: null },
    reason: "legacy_billed_period_unconfirmed",
  },
  { name: "conferência divergente", check: { ...confirmed, status: "divergent" } as const, reason: "legacy_billed_period_unconfirmed" },
  {
    name: "conferência contraditória",
    check: { ...confirmed, legacy_billed_through: null },
    reason: "legacy_removal_needs_check_correction",
  },
  { name: "só promovido", check: null, promoted: true, reason: "legacy_billed_period_unconfirmed" },
  {
    name: "remoção já lançada pela conferência",
    check: { ...confirmed, legacy_billed_through: null, other_charges: "posted" } as const,
    postedKind: "REMOVAL" as const,
    reason: "removal_already_charged",
  },
];

for (const door of ["direta", "item"] as const) {
  for (const fixture of refusals) {
    test(`T-P13 ${door}: ${fixture.name} devolve 409 e mantém o livro`, async () => {
      await withCharges(fixture, async ({ post, ledger }) => {
        const before = await ledger();
        const response = await post(door);
        assert.deepEqual([response.status, response.body.error?.reason], [409, fixture.reason]);
        assert.deepEqual(await ledger(), before);
      });
    });
  }

  test(`T-P13 ${door}: considera a conferência que confirmou até a tomada da trava de escrita`, async () => {
    await withCharges({ checkOnWriteLock: confirmed }, async ({ post, ledger }) => {
      const response = await post(door);
      assert.deepEqual([response.status, response.body.error?.reason], [409, "legacy_removal_settled_in_legacy"]);
      assert.deepEqual(await ledger(), []);
    });
  });

  test(`T-P13 ${door}: veículo comum lança e reentrega a mesma cobrança`, async () => {
    await withCharges({ common: true }, async ({ post, ledger, check }) => {
      const action = randomUUID();
      const first = await post(door, action);
      assert.equal(first.status, 201, JSON.stringify(first.body));
      check(confirmed);
      const replay = await post(door, action);
      assert.equal(replay.status, door === "item" ? 200 : 201, JSON.stringify(replay.body));
      assert.equal(replay.body.data?.id, first.body.data?.id);
      assert.equal((await ledger()).length, 1);
    });
  });
}

test("T-P13: confirmação pendente não impede item adicional", async () => {
  await withCharges({}, async ({ post, ledger }) => {
    const response = await post("item", undefined, "ADDITIONAL");
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.deepEqual((await ledger()).map((line) => line.kind), ["ADDITIONAL"]);
  });
});

test("P5: o resultado da conferência classifica o reboque", () => {
  const result: LegacyBilledPeriodResult = {
    applies: true, status: "confirmed", checkedAt: enteredAt, legacyBilledThrough: through, otherCharges: "none",
  };
  assert.equal(legacyRemovalState({ ...result, applies: false, status: "not_applicable" }), "not_applicable");
  assert.equal(legacyRemovalState({ ...result, status: "pending" }), "unconfirmed");
  assert.equal(legacyRemovalState({ ...result, status: "divergent" }), "unconfirmed");
  assert.equal(legacyRemovalState({ ...result, legacyBilledThrough: null }), "needs_correction");
  assert.equal(legacyRemovalState(result), "settled_in_legacy");
});

async function withCharges(
  fixture: {
    check?: Check | null;
    checkOnWriteLock?: Check;
    postedKind?: "REMOVAL" | "ADDITIONAL";
    promoted?: boolean;
    common?: boolean;
  },
  run: (api: {
    post(door: "direta" | "item", action?: string, kind?: "REMOVAL" | "ADDITIONAL"): Promise<{
      status: number;
      body: { error?: { reason: string }; data?: { id: string } };
    }>;
    ledger(): ReturnType<PrismaChargeRepository["listCharges"]>;
    check(value: Check): void;
  }) => Promise<void>,
) {
  let latest = fixture.check;
  let mapped = !fixture.common && !fixture.promoted;
  const head = { status: "ACTIVE_CUSTODY", custody_seq_head: 0, custody_hash_head: null, yard_id: null, profile_id: randomUUID() };
  type ChargeRow = Prisma.ProcessChargeUncheckedCreateInput;
  const rows: ChargeRow[] = [];
  const create = async ({ data }: { data: ChargeRow }) => {
    const row = {
      id: randomUUID(), informed_quantity: null, franchise_applied: null, cap_applied: null, cap_base_quantity: null,
      created_at: enteredAt, updated_at: enteredAt, ...data,
      total_amount: new Prisma.Decimal(data.total_amount.toString()),
    };
    rows.push(row);
    return row;
  };
  const tx = {
    $queryRaw: async (query: TemplateStringsArray) => {
      const sql = query.join("?");
      if (sql.includes("SELECT id FROM users")) return [{ id: userId }];
      if (fixture.checkOnWriteLock && sql.includes("FOR UPDATE")) latest = fixture.checkOnWriteLock;
      return [head];
    },
    userAccessScope: { findMany: async () => [{ scope_type: "ORGANIZATION", tenant_id: tenantId, user_id: userId }] },
    legacyRecordMap: { count: async () => Number(mapped) },
    historicalLink: { count: async () => Number(fixture.promoted ?? false) },
    legacyBilledPeriodCheck: {
      findFirst: async () => latest ? { ...latest, checked_at: enteredAt, created_at: enteredAt } : null,
    },
    chargeEntryReceipt: { findUnique: async () => null }, // sem composição registrada: nada de isenção
    processCharge: {
      create,
      findMany: async () => rows.slice(),
      findFirst: async ({ where }: { where: Partial<ChargeRow> }) => rows.find((row) =>
        Object.entries(where).every(([key, value]) => row[key as keyof ChargeRow] === value)),
      count: async () => rows.filter((row) => row.kind === "REMOVAL").length,
    },
    custodyEvent: { create: async () => ({ id: randomUUID() }) },
    impoundProcess: { update: async ({ data }: { data: Partial<typeof head> }) => Object.assign(head, data) },
    auditLog: { create: async () => ({}) },
  } as unknown as Prisma.TransactionClient;
  if (fixture.postedKind) {
    await create({ data: {
      tenant_id: tenantId, process_id: processId, kind: fixture.postedKind, quantity: "1.00",
      unit_amount: "40.00", total_amount: "40.00", currency: "BRL",
    } });
  }

  const charges = new PrismaChargeRepository(tx);
  charges.loadAccrualContext = async () => ({ enteredAt } as AccrualContext);
  const unit = new InMemoryRemovalUnitRunner({
    charges,
    lockProcessAndAssertScope: (actor, id) => charges.lockProcessAndAssertScope(actor, id),
    assertLegacyRemovalAllowed: (org, id) => assertLegacyRemovalAllowedTx(tx, org, id),
    resolveCatalog: async () => serviceCatalogId,
    tariffRepo: { findApplicable: async () => tariff, list: async () => ({ items: [], total: 0, limit: 10_000, offset: 0 }) },
    scopedResolver: async () => new Set([tariff.priceTableId]),
    recordTieBreak: () => undefined,
  });
  const service = new ChargeService(
    charges, async () => tariff, async () => ({ freeAllowance: null, quantityCap: null }),
    undefined, undefined, undefined, async () => unit, async () => undefined,
  );
  const app = express();
  app.use(express.json(), createChargeRouter(async () => service));
  installFinalErrorHandler(app, { error: () => undefined });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/impound-processes/${processId}/charges`;
    await run({
      post: async (door, action = randomUUID(), kind = "REMOVAL") => {
        const response = await fetch(door === "direta" ? `${base}/removal` : base, {
          method: "POST",
          headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager" },
          body: JSON.stringify(door === "direta" ? { client_action_id: action } : { kind, serviceCatalogId, client_action_id: action }),
        });
        return { status: response.status, body: await response.json() };
      },
      ledger: () => charges.listCharges({ tenantId, processId }),
      check: (value) => { mapped = true; latest = value; },
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma } from "@prisma/client";

import { PrismaFinancialSummaryRepository } from "../src/modules/financial-summary/financial-summary-prisma.repository.js";
import { toFinancialSummaryDto } from "../src/modules/financial-summary/financial-summary.dto.js";
import { InMemoryFinancialSummaryRepository } from "../src/modules/financial-summary/financial-summary.repository.js";
import { getMemoryFinancialTitleRepositoryForTests } from "../src/modules/financial-titles/financial-title.service.js";
import type { CreateFinancialTitleInput } from "../src/modules/financial-titles/financial-title.types.js";

// Ainda é dezembro no fuso financeiro. Todos os vencimentos são posteriores.
const NOW = new Date("2026-01-01T01:30:00Z");
const DUE_DATE = new Date("2026-02-15T12:00:00Z");
const FLEET_DETAILS = "Placa RST0A12, 32 litros, 180 km, motorista de teste";

test("Frota: agrega todos os títulos do recorte por competência e saldo, sem trazer detalhes", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const titles = getMemoryFinancialTitleRepositoryForTests();
  const create = (overrides: Partial<CreateFinancialTitleInput> = {}) => titles.create({
    tenantId,
    yardId,
    direction: "payable",
    partyType: "supplier",
    partyName: "Fornecedor",
    description: FLEET_DETAILS,
    amount: 0.29,
    currency: "BRL",
    issueDate: new Date("2025-12-30T12:00:00Z"),
    dueDate: DUE_DATE,
    competencia: "2025-12",
    status: "open",
    sourceType: "fuel_log",
    sourceId: randomUUID(),
    ...overrides,
  });

  await Promise.all(Array.from({ length: 120 }, () => create()));
  await create({ amount: 91.23, status: "cancelled" });
  await create({ amount: 12.34, competencia: "2025-11", issueDate: new Date("2025-11-30T12:00:00Z") });
  const partial = await create({ amount: 123.45, sourceType: "maintenance_order" });
  assert.equal((await titles.applyPaymentGuarded({ tenantId, financialTitleId: partial.id, amount: 23.46 }))?.status, "partially_paid");
  const paid = await create({ amount: 5.67, sourceType: "fine" });
  assert.equal((await titles.applyPaymentGuarded({ tenantId, financialTitleId: paid.id, amount: 5.67 }))?.status, "paid");
  await create({ amount: 1.15, sourceType: "insurance_policy" });
  await create({ amount: 10, sourceType: "purchase_order_receipt" });
  await create({ amount: 20.02, sourceType: undefined, sourceId: undefined });
  await create({ amount: 30.03, sourceType: "other_source" });
  await create({ amount: 200, yardId: randomUUID() });

  const summary = await new InMemoryFinancialSummaryRepository().getSummary({ tenantId, yardIds: [yardId], now: NOW });
  const dto = toFinancialSummaryDto(summary);
  assert.deepEqual(dto.fleet, {
    competencia: "2025-12",
    monthAmount: 175.07,
    openAmount: 158.28,
    bySource: [
      { sourceType: "fuel_log", monthAmount: 34.8, openAmount: 47.14 },
      { sourceType: "maintenance_order", monthAmount: 123.45, openAmount: 99.99 },
      { sourceType: "fine", monthAmount: 5.67, openAmount: 0 },
      { sourceType: "insurance_policy", monthAmount: 1.15, openAmount: 1.15 },
      { sourceType: "purchase_order_receipt", monthAmount: 10, openAmount: 10 },
    ],
  });
  assert.equal(dto.payable.openAmount, 208.33);
  assert.equal(dto.payable.openCount, 126);
  assert.deepEqual(dto.settledThisMonth, { competencia: "2025-12", inflow: 0, outflow: 0 });
  assert.equal(dto.recentTitles.length, 6);
  assert.doesNotMatch(JSON.stringify(dto), /RST0A12|32 litros|180 km|motorista de teste/);
});

test("Frota: projeção Prisma usa a origem e a competência do título do resumo", async () => {
  const client = {
    financialTitle: {
      findMany: async ({ select }: Prisma.FinancialTitleFindManyArgs) => {
        assert.equal(select?.source_type, true);
        assert.equal(select?.competencia, true);
        assert.equal(select?.abatement_amount, true);
        return [{
          id: randomUUID(),
          direction: "payable",
          status: "open",
          amount: "12.34",
          paid_amount: "0.00",
          abatement_amount: "1.23",
          due_date: DUE_DATE,
          party_name: "Fornecedor",
          created_at: DUE_DATE,
          source_type: "fuel_log",
          competencia: "2025-12",
        }];
      },
    },
    financialEntry: { findMany: async () => [], groupBy: async () => [] },
    financialAccount: { findMany: async () => [] },
    cheque: { findMany: async () => [] },
  } as unknown as Prisma.TransactionClient;

  const summary = await new PrismaFinancialSummaryRepository(client).getSummary({ tenantId: randomUUID(), now: NOW });
  assert.equal(summary.fleet.monthAmount, 12.34);
  assert.equal(summary.fleet.openAmount, 11.11);
  assert.deepEqual(summary.fleet.bySource[1], { sourceType: "maintenance_order", monthAmount: 0, openAmount: 0 });
});

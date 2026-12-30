import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { PrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { chargeUnpaidCents } from "../src/modules/charging/charge.repository.js";

test("gfimleilb: leitor do ledger Prisma preserva o crédito e os termos monetários", async () => {
  const row = { id: "charge", tenant_id: "org", process_id: "process", kind: "REMOVAL", quantity: new Prisma.Decimal(1), unit_amount: new Prisma.Decimal(100), total_amount: new Prisma.Decimal(100), paid_amount: new Prisma.Decimal("33.33"), informed_quantity: null, franchise_applied: null, cap_applied: null, cap_base_quantity: null, ref_date: null };
  const repo = new PrismaChargeRepository({ processCharge: { findMany: async () => [row] } } as any);
  const book = await repo.listCharges({ tenantId: "org", processId: "process" });
  assert.equal(book[0]?.quantity, "1.00");
  assert.equal(book[0]?.unitAmount, "100.00");
  assert.equal(book[0]?.paidAmount, "33.33");
  assert.equal(chargeUnpaidCents(book[0]!, book), 6667);
});

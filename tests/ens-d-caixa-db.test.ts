import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { deriveBusinessDate } from "../src/config/business-time.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { CashOutPaymentService } from "../src/modules/financial-cash-sessions/cash-out-payment.service.js";
import { CashOutReviewService } from "../src/modules/financial-cash-sessions/cash-out-review.service.js";
import { PrismaCashOutPaymentUow, PrismaFinancialCashSessionUow } from "../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js";
import type { FinancialCashSessionActor } from "../src/modules/financial-cash-sessions/financial-cash-session.types.js";
import { YardCashSessionService } from "../src/modules/financial-cash-sessions/yard-cash-session.service.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// Ensaio geral de 02/01 no PostgreSQL, sob papel sem bypass: o estorno de saída identificado não muda linha nem soma
// (D16) e os pedidos próprios respeitam pessoa, pátio e organização (D17).
const url = process.env.DATABASE_URL?.trim();
assert.ok(url, "DATABASE_URL é obrigatória para o teste de banco");
const admin = createPrismaClient(url);
let role: EphemeralRole | undefined;
const tenants: string[] = [];

after(async () => {
  try {
    for (const tenant of tenants) {
      await admin.financialEntry.updateMany({ where: { tenant_id: tenant, cash_out_request_id: { not: null } }, data: { cash_out_request_id: null } });
      await admin.cashOutRequest.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialEntry.updateMany({ where: { tenant_id: tenant }, data: { reversal_of: null } });
      await admin.financialEntry.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialCashSession.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialAccountYard.deleteMany({ where: { tenant_id: tenant } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenant } });
      await admin.yard.deleteMany({ where: { tenant_id: tenant } });
      await admin.branch.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialAccount.deleteMany({ where: { tenant_id: tenant } });
    }
    await cleanupIdentityFixture(admin, tenants);
  } finally {
    await role?.drop();
    await admin.$disconnect();
  }
}, { timeout: 120_000 });

test("o dia do caixa identifica o estorno da saída e os pedidos de quem lê, com linhas e totais iguais ao lançado", { timeout: 120_000 }, async () => {
  role = await createEphemeralRole(admin, url);
  const slug = `ens-d-${randomUUID()}`;
  const org = await createOrgWithUser(admin, { name: "Operador", slug, email: `${slug}@example.test`, password: "SenhaForte#123", roleKey: "legacy_release_operator" });
  tenants.push(org.tenantId);
  const tenant_id = org.tenantId;
  const branch_id = await insertFilialSql(admin, tenant_id);
  const [yard, far] = [await admin.yard.create({ data: { tenant_id, branch_id, name: "Patio", address: "Endereco" } }), await admin.yard.create({ data: { tenant_id, branch_id, name: "Longe", address: "Endereco" } })];
  const account = await admin.financialAccount.create({ data: { tenant_id, name: "Caixa" } });
  await admin.financialAccountYard.createMany({ data: [yard, far].map((item) => ({ tenant_id, yard_id: item.id, account_id: account.id })) });
  const open = (yardId: string) => admin.financialCashSession.create({ data: { tenant_id, yard_id: yardId, account_id: account.id, opening_amount: 500, opened_by: org.userId } });
  const [session, farSession] = [await open(yard.id), await open(far.id)];
  const manager = await admin.user.create({ data: { tenant_id, name: "Gestor", email: `manager-${slug}@example.test`, status: "active" } });
  await admin.userAccessScope.createMany({ data: [org.userId, manager.id].map((user_id) => ({ tenant_id, user_id, scope_type: "YARD" as const, yard_id: yard.id, created_by: org.userId, updated_by: org.userId })) });

  const actor: FinancialCashSessionActor = { tenantId: tenant_id, userId: org.userId, roles: [], permissions: ["charging:cash_out"] };
  const payment = new CashOutPaymentService(new PrismaCashOutPaymentUow(role.client));
  const withdrawal = (amount: string, destination: string) => ({ kind: "withdrawal", amount, destination, responsible_name: "Responsavel", client_action_id: randomUUID() });
  const undone = await payment.register(actor, session.id, withdrawal("10.00", "Estornada"));
  await payment.reverse(actor, undone.id, { reason: "Lançada errada" });
  const kept = await payment.register(actor, session.id, withdrawal("45.00", "Mantida"));
  const refused = await payment.register(actor, session.id, withdrawal("30.00", "Recusada"));
  assert.deepEqual([kept.status, refused.status], ["paid", "pending"]);
  assert.deepEqual(refused.limit, { limitCents: 5000, usedCents: 4500n });
  await new CashOutReviewService(new PrismaCashOutPaymentUow(role.client)).reject({ ...actor, userId: manager.id }, refused.id, { reason: "Sem nota" });
  const waiting = await payment.register(actor, session.id, withdrawal("31.00", "Esperando"));
  // De outra pessoa no mesmo pátio, e da própria pessoa num pátio que ela não alcança: nenhum dos dois aparece.
  const foreign = { tenant_id, kind: "withdrawal", amount: 7, status: "pending", responsible_name: "Responsavel" };
  await admin.cashOutRequest.create({ data: { ...foreign, yard_id: yard.id, cash_session_id: session.id, destination: "Alheia", requested_by: manager.id, client_action_id: randomUUID() } });
  await admin.cashOutRequest.create({ data: { ...foreign, yard_id: far.id, cash_session_id: farSession.id, destination: "Longe", requested_by: org.userId, client_action_id: randomUUID() } });

  const service = new YardCashSessionService(new PrismaFinancialCashSessionUow(role.client), {} as never);
  const day = await service.movements(actor, { day: deriveBusinessDate(new Date()) });
  const entries = await admin.financialEntry.findMany({ where: { tenant_id } });
  assert.equal(day.total, entries.length);
  assert.deepEqual(day.items.map((item) => item.id).sort(), entries.map((entry) => entry.id).sort(), "uma linha por lançamento");
  assert.equal(day.totals.received, "0.00", "saída e estorno de saída não são recebimento");
  const reversal = day.items.find((item) => item.kind === "other_in");
  assert.deepEqual([reversal?.amount, reversal?.cashOutReversalOf], ["10.00", { kind: "withdrawal", destination: "Estornada", description: null }]);
  assert.deepEqual(day.items.filter((item) => item.cashOutRequestId).map((item) => [item.destination, item.cashOutReversed]).sort(), [["Estornada", true], ["Mantida", false]]);
  assert.deepEqual(day.myCashOuts?.map((item) => [item.id, item.status, item.amount, item.rejectReason]).sort(), [
    [refused.id, "rejected", "30.00", "Sem nota"], [waiting.id, "pending", "31.00", null],
  ].sort());

  const detail = await service.detail(actor, session.id, {});
  assert.equal(detail.receipts.length, entries.length);
  assert.equal(detail.expected, "455.00");
  assert.deepEqual(detail.receipts.find((item) => item.amount === "10.00")?.cashOutReversalOf, { kind: "withdrawal", destination: "Estornada", description: null });
});

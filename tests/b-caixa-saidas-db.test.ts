import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaCashOutPaymentUow } from "../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js";
import { CashOutPaymentService } from "../src/modules/financial-cash-sessions/cash-out-payment.service.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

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
      await admin.financialEntry.deleteMany({ where: { tenant_id: tenant } });
      await admin.attachment.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialCashSession.deleteMany({ where: { tenant_id: tenant } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenant } });
      await admin.yard.updateMany({ where: { tenant_id: tenant }, data: { financial_account_id: null } });
      await admin.yard.deleteMany({ where: { tenant_id: tenant } });
      await admin.financialAccount.deleteMany({ where: { tenant_id: tenant } });
    }
    await cleanupIdentityFixture(admin, tenants);
  } finally {
    await role?.drop();
    await admin.$disconnect();
  }
}, { timeout: 120_000 });

test("pagamento atômico, concorrência por gaveta e destino, reenvio e posse do comprovante", { timeout: 120_000 }, async () => {
  role = await createEphemeralRole(admin, url);
  const slug = `cashout-${randomUUID()}`;
  const org = await createOrgWithUser(admin, { name: "Operador", slug, email: `${slug}@example.test`, password: "SenhaForte#123", roleKey: "legacy_release_operator" });
  tenants.push(org.tenantId);
  const yard = await admin.yard.create({ data: { tenant_id: org.tenantId, name: "Patio", address: "Endereco" } });
  await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId } });
  const account = await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Caixa" } });
  const otherAccount = await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Caixa 2" } });
  const session = await admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: account.id, opening_amount: 50, opened_by: org.userId } });
  const session2 = await admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: otherAccount.id, opening_amount: 100, opened_by: org.userId } });
  const actor = { tenantId: org.tenantId, userId: org.userId, roles: [], permissions: [] } as const;
  const service = new CashOutPaymentService(new PrismaCashOutPaymentUow(role.client));
  const withdrawal = (amount: string, destination: string, action = randomUUID()) => ({ kind: "withdrawal", amount, destination, responsible_name: "Responsavel", client_action_id: action });

  const one = withdrawal("40.00", "Banco");
  const two = withdrawal("40.00", "Banco");
  const race = await Promise.allSettled([service.register(actor, session.id, one), service.register(actor, session.id, two)]);
  assert.equal(race.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(race.filter((x) => x.status === "rejected" && x.reason.reason === "cash_out_insufficient_drawer").length, 1);
  assert.equal(await admin.cashOutRequest.count({ where: { tenant_id: org.tenantId } }), 1);
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId, cash_session_id: session.id } }), 1);
  const winning = race[0]?.status === "fulfilled" ? one : two;
  const replay = await service.register(actor, session.id, winning);
  assert.equal(replay.status, "paid");
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: org.tenantId, cash_session_id: session.id } }), 1);

  // Duas contas do mesmo pátio: a soma diária deve serializar além da trava da sessão.
  const session3Account = await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Caixa 3" } });
  const session3 = await admin.financialCashSession.create({ data: { tenant_id: org.tenantId, yard_id: yard.id, account_id: session3Account.id, opening_amount: 100, opened_by: org.userId } });
  const split = await Promise.all([
    service.register(actor, session2.id, withdrawal("30.00", "Mercado   Central")),
    service.register(actor, session3.id, withdrawal("30.00", "mercado central")),
  ]);
  assert.deepEqual(split.map((x) => x.status).sort(), ["paid", "pending"]);

  const receipt = await admin.attachment.create({ data: { tenant_id: org.tenantId, entity_type: "financial_cash_session", entity_id: session2.id, file_url: "fixture", metadata: {}, uploaded_by: org.userId } });
  const expense = (action: string) => ({ kind: "expense", amount: "1.00", destination: "Diversos", description: "Material", client_action_id: action, receipt: receipt.id });
  const receiptRace = await Promise.allSettled([service.register(actor, session2.id, expense(randomUUID())), service.register(actor, session2.id, expense(randomUUID()))]);
  assert.equal(receiptRace.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(receiptRace.filter((x) => x.status === "rejected" && x.reason.reason === "cash_out_receipt_not_found").length, 1);
  assert.equal(await admin.cashOutRequest.count({ where: { tenant_id: org.tenantId, receipt_id: receipt.id } }), 1);
});

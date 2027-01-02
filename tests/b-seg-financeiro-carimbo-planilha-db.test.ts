import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import express, { type Router } from "express";

import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import type { FinancialYardStampService } from "../src/modules/financial-yard-stamps/financial-yard-stamp.service.js";
import type { StampBatchDetail, StoredStampItem } from "../src/modules/financial-yard-stamps/financial-yard-stamp.types.js";
import { closeServer, createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const connectionString = process.env.DATABASE_URL?.trim();
process.env.CORE_SAAS_PERSISTENCE = connectionString ? "prisma" : "memory";
process.env.JWT_SECRET ||= "dev-only-change-me";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const HEADER = [
  "ID do item", "ID da família", "ID do registro", "Tipo", "Status", "Origem", "ID do pátio proposto",
  "ID do processo", "ID do lançamento do recebimento", "ID do lançamento do estorno",
  "ID do lançamento original", "ID do cheque", "ID do lançamento de compensação", "ID do lançamento de devolução",
  "Vínculos do registro",
];

async function serve(t: TestContext, router: Router) {
  const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), router);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => closeServer(server));
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/financial-yard-stamps/batches/`;
}

async function assertWorkbook(url: string, token: string, batchId: string, items: readonly StoredStampItem[]) {
  const headers = { authorization: `Bearer ${token}` };
  const json = await fetch(url, { headers });
  assert.equal(json.status, 200);
  assert.match(json.headers.get("content-type") ?? "", /^application\/json\b/);
  const { data } = await json.json();
  assert.equal(data.id, batchId);
  assert.deepEqual(data.items, items);

  const xlsx = await fetch(`${url}?format=xlsx`, { headers });
  assert.equal(xlsx.status, 200);
  assert.equal(xlsx.headers.get("content-type"), XLSX);
  assert.equal(xlsx.headers.get("content-disposition"), `attachment; filename="carimbo-patio-${batchId}.xlsx"`);
  const rows = readXlsx(Buffer.from(await xlsx.arrayBuffer())).rows.map((row) => row.cells.map((cell) => cell.text));
  assert.deepEqual(rows, [
    HEADER,
    ...items.map((item) => [
      item.id, item.familyId, item.recordId, item.type, item.status, item.origin, item.proposedYardId ?? "",
      item.proof.processId ?? "", item.proof.settlementEntryId ?? "", item.proof.reversalEntryId ?? "",
      item.proof.originalEntryId ?? "", item.proof.chequeId ?? "", item.proof.clearedEntryId ?? "",
      item.proof.bounceEntryId ?? "", item.proof.recordLinks ?? "",
    ]),
  ]);
}

function batchItems(batchId: string, yardId: string, titleId: string, entryId: string, chequeId: string): StoredStampItem[] {
  const processId = randomUUID();
  return [
    { id: randomUUID(), batchId, familyId: titleId, type: "title", recordId: titleId, proposedYardId: yardId,
      origin: "manual_settlement", status: "proposed",
      proof: { processId, settlementEntryId: entryId, recordLinks: `${chequeId}:${titleId}:` } },
    { id: randomUUID(), batchId, familyId: titleId, type: "entry", recordId: entryId, proposedYardId: yardId,
      origin: "reversal", status: "excluded", proof: { reversalEntryId: entryId, originalEntryId: randomUUID() } },
    { id: randomUUID(), batchId, familyId: titleId, type: "cheque", recordId: chequeId, proposedYardId: null,
      origin: "cheque_settlement", status: "kept",
      proof: { chequeId, clearedEntryId: randomUUID(), bounceEntryId: randomUUID() } },
  ];
}

if (!connectionString) {
  test("T-CB-02 a resposta XLSX conserva a ordem e a prova de cada linha do JSON", async (t) => {
    const [{ createFinancialYardStampRouter }, { signAccessToken }] = await Promise.all([
      import("../src/modules/financial-yard-stamps/index.js"),
      import("../src/modules/auth/services/jwt.service.js"),
    ]);
    const id = randomUUID();
    const items = batchItems(id, randomUUID(), randomUUID(), randomUUID(), randomUUID())
      .map((item) => ({ ...item, amountCents: 10000 }));
    const service = {
      getBatch: async (): Promise<StampBatchDetail> => ({
        id, status: "draft", mode: "certain", createdAt: new Date(), appliedAt: null, manualReason: null, items,
        amountsByType: {
          title: { amountCents: 10000, unavailableCount: 0 },
          entry: { amountCents: 10000, unavailableCount: 0 },
          cheque: { amountCents: 10000, unavailableCount: 0 },
        },
      }),
    } satisfies Pick<FinancialYardStampService, "getBatch">;
    const base = await serve(t, createFinancialYardStampRouter(async () => service as FinancialYardStampService));
    const token = await signAccessToken({
      user_id: randomUUID(), tenant_id: randomUUID(), email: "conferencia@example.invalid", roles: ["tenant_admin"],
    });
    await assertWorkbook(base + id, token, id, items);
  });
} else {
  test("T-CB-02/08 a planilha do lote conserva a prova, o financeiro e os erros do JSON", async (t) => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const db = createPrismaClient(connectionString);
    const tenantId = randomUUID();
    t.after(async () => {
      try {
        await db.$transaction([
    db.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL),
          db.financialYardStampItem.deleteMany({ where: { tenant_id: tenantId } }),
          db.financialYardStampBatch.deleteMany({ where: { tenant_id: tenantId } }),
          db.cheque.deleteMany({ where: { tenant_id: tenantId } }),
          db.financialEntry.deleteMany({ where: { tenant_id: tenantId } }),
          db.financialTitle.deleteMany({ where: { tenant_id: tenantId } }),
          db.financialAccount.deleteMany({ where: { tenant_id: tenantId } }),
          db.userAccessScope.deleteMany({ where: { tenant_id: tenantId } }),
          db.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } }),
          db.role.deleteMany({ where: { tenant_id: tenantId } }),
          db.user.deleteMany({ where: { tenant_id: tenantId } }),
          db.yard.deleteMany({ where: { tenant_id: tenantId } }),
          db.branch.deleteMany({ where: { tenant_id: tenantId } }),
          db.tenant.deleteMany({ where: { id: tenantId } }),
        ]);
      } finally {
        await db.$disconnect();
      }
    });
    const appRole = await createEphemeralRole(db, connectionString, createPrismaClient);
    (globalThis as { prisma?: typeof db }).prisma = appRole.client;
    const [{ createFinancialYardStampRouter }, { signAccessToken }] = await Promise.all([
      import("../src/modules/financial-yard-stamps/index.js"),
      import("../src/modules/auth/services/jwt.service.js"),
    ]);
    const base = await serve(t, createFinancialYardStampRouter());
    t.after(() => appRole.drop());

    const tenant = { tenant_id: tenantId };
    await db.tenant.create({ data: { id: tenantId, name: "Conferência", slug: tenantId, modules: ["finance"] } });
    const branch = await db.branch.create({ data: { ...tenant, name: "Filial", code: "01" } });
    const yard = await db.yard.create({ data: { ...tenant, branch_id: branch.id, name: "Pátio", address: "Teste" } });
    const role = await db.role.create({ data: { tenant_id: tenantId, key: "auditor", name: "Conferente", scope: "tenant" } });
    for (const key of ["financial_titles:update", "financial_entries:update"]) {
      const permission = await ensurePermission(db, key);
      await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }

    async function tokenFor(scope: "ORGANIZATION" | "YARD") {
      const user = await db.user.create({ data: { ...tenant, name: "Conferente", email: `${randomUUID()}@example.invalid` } });
      await db.userRoleAssignment.create({ data: { ...tenant, user_id: user.id, role_id: role.id } });
      await db.userAccessScope.create({
        data: { ...tenant, user_id: user.id, scope_type: scope, yard_id: scope === "YARD" ? yard.id : null,
          created_by: user.id, updated_by: user.id },
      });
      return signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: ["auditor"] });
    }
    const organizationToken = await tokenFor("ORGANIZATION");
    const yardToken = await tokenFor("YARD");

    const account = await db.financialAccount.create({
      data: { ...tenant, name: "Conta", kind: "cash", currency: "BRL", opening_balance: 0, is_active: true },
    });
    const month = new Date().toISOString().slice(0, 7);
    const title = await db.financialTitle.create({
      data: { ...tenant, direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 100,
        currency: "BRL", issue_date: new Date(), due_date: new Date(), paid_amount: 0, status: "open", competencia: month },
    });
    const entry = await db.financialEntry.create({
      data: { ...tenant, account_id: account.id, direction: "in", amount: 100, payment_method: "cash", competencia: month },
    });
    const cheque = await db.cheque.create({
      data: { ...tenant, account_id: account.id, title_id: title.id, direction: "received", cheque_number: "1", bank: "001",
        amount: 100, currency: "BRL", status: "registered" },
    });
    const batch = await db.financialYardStampBatch.create({ data: { ...tenant, mode: "certain" } });
    const items = batchItems(batch.id, yard.id, title.id, entry.id, cheque.id);
    await db.financialYardStampItem.createMany({
      data: items.map((item) => ({
        ...tenant, id: item.id, batch_id: item.batchId, family_id: item.familyId, record_id: item.recordId,
        type: item.type, status: item.status, origin: item.origin, proposed_yard_id: item.proposedYardId, proof: item.proof,
      })),
    });
    const snapshot = () => db.$transaction([
      db.financialTitle.findMany({ where: tenant }),
      db.financialEntry.findMany({ where: tenant }),
      db.cheque.findMany({ where: tenant }),
      db.financialYardStampBatch.findMany({ where: tenant }),
      db.financialYardStampItem.findMany({ where: tenant, orderBy: { id: "asc" } }),
    ]);
    const before = await snapshot();

    const [titleItem, entryItem, chequeItem] = items;
    await assertWorkbook(base + batch.id, organizationToken, batch.id,
      [chequeItem!, entryItem!, titleItem!].map((item) => ({ ...item, amountCents: 10000 })));
    for (const { id, token, status, reason } of [
      { id: batch.id, token: yardToken, status: 403, reason: "organization_scope_required" },
      { id: randomUUID(), token: organizationToken, status: 404, reason: "batch_not_found" },
    ]) {
      const headers = { authorization: `Bearer ${token}` };
      const json = await fetch(base + id, { headers });
      const xlsx = await fetch(`${base}${id}?format=xlsx`, { headers });
      assert.equal(json.status, status);
      assert.equal(xlsx.status, status);
      assert.equal(xlsx.headers.get("content-disposition"), null);
      assert.match(xlsx.headers.get("content-type") ?? "", /^application\/json\b/);
      const body = await json.json();
      assert.equal(body.error.reason, reason);
      assert.equal(body.data, undefined);
      assert.deepEqual(await xlsx.json(), body);
    }
    assert.deepEqual(await snapshot(), before, "Conferir o lote não altera título, cheque, lançamento, lote ou item");
  });
}

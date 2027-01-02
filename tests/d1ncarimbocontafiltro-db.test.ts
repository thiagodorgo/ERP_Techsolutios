import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const databaseUrl = process.env.DATABASE_URL?.trim();

test("F2 · pendências do carimbo financeiro por conta", { skip: !databaseUrl && "Requer Postgres migrado" }, async (t) => {
  assert.ok(databaseUrl);
  process.env.CORE_SAAS_PERSISTENCE ??= "prisma";
  process.env.LOG_LEVEL = "silent";

  const db = createPrismaClient(databaseUrl);
  let tenantId: string | undefined;
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let server: Server | undefined;
  try {
    role = await createEphemeralRole(db, databaseUrl);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ default: express }, { createFinancialYardStampRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/financial-yard-stamps/index.js"),
    ]);

    const slug = `carimbo-conta-${randomUUID()}`;
    const tenant = await db.tenant.create({ data: { name: slug, slug, modules: ["finance"] } });
    tenantId = tenant.id;
    const tenantData = { tenant_id: tenant.id };
    const user = await db.user.create({
      data: { ...tenantData, name: "Financeiro", email: `${randomUUID()}@example.invalid` },
    });
    const admin = await db.role.create({
      data: { tenant_id: tenant.id, key: "tenant_admin", name: "Administração", scope: "tenant" },
    });
    await db.userRoleAssignment.create({ data: { ...tenantData, user_id: user.id, role_id: admin.id } });
    for (const key of ["financial_titles:update", "financial_entries:update"] as const) {
      const permission = await ensurePermission(db, key);
      await db.userPermissionGrant.create({
        data: {
          ...tenantData, user_id: user.id, permission_id: permission.id, effect: "allow",
          reason: "Teste do carimbo", expires_at: new Date(Date.now() + 86_400_000),
          created_by: user.id, updated_by: user.id,
        },
      });
    }
    await db.userAccessScope.create({
      data: { ...tenantData, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    const actor = jwtFixtureActor(tenant.id, user.id);

    const accountData = { ...tenantData, kind: "cash", currency: "BRL", opening_balance: 0, is_active: true } as const;
    const [accountA, accountB] = await Promise.all([
      db.financialAccount.create({ data: { ...accountData, name: "Caixa A" } }),
      db.financialAccount.create({ data: { ...accountData, name: "Caixa B" } }),
    ]);

    const branch = await db.branch.create({ data: { ...tenantData, name: "Filial", code: "F2" } });
    const yard = await db.yard.create({
      data: { ...tenantData, branch_id: branch.id, name: "Pátio", address: "Endereço de teste" },
    });
    const date = new Date("2026-12-01T12:00:00Z");
    const otherDate = new Date("2026-12-02T12:00:00Z");
    const partyA = randomUUID();
    const partyB = randomUUID();
    const money = { ...tenantData, currency: "BRL" };
    const titleDefaults = {
      ...money, direction: "receivable", party_type: "customer", party_name: "Cliente",
      issue_date: date, due_date: date, paid_amount: 0, status: "open", competencia: "2026-12",
    };
    const entryDefaults = {
      ...money, direction: "in", payment_method: "cash", occurred_at: date, competencia: "2026-12",
    };
    const chequeDefaults = { ...money, direction: "received", bank: "001", status: "registered", created_at: date };

    const titleA1 = { id: randomUUID(), account_id: accountA.id, party_id: partyA, amount: "10.01" };
    const titleA2 = { id: randomUUID(), account_id: accountA.id, party_id: partyA, amount: "20.02" };
    const titleB = { id: randomUUID(), account_id: accountB.id, party_id: partyA, amount: "31.03" };
    const titleWithoutAccount = { id: randomUUID(), account_id: null, party_id: partyA, amount: "40.04" };
    await db.financialTitle.createMany({
      data: [
        titleA1, titleA2, titleB, titleWithoutAccount,
        { account_id: accountA.id, amount: "100.00", yard_id: yard.id },
        { account_id: accountA.id, amount: "200.00", deleted_at: date },
      ].map((row) => ({ ...titleDefaults, ...row })),
    });

    const entryA = { id: randomUUID(), account_id: accountA.id, title_id: titleA1.id, amount: "4.04" };
    const entryB1 = { id: randomUUID(), account_id: accountB.id, title_id: titleB.id, amount: "5.05" };
    const entryB2 = { id: randomUUID(), account_id: accountB.id, title_id: titleB.id, amount: "6.06" };
    await db.financialEntry.createMany({
      data: [entryA, entryB1, entryB2].map((row) => ({ ...entryDefaults, ...row })),
    });

    const chequeA = { id: randomUUID(), account_id: accountA.id, title_id: titleA1.id, cheque_number: "1", amount: "7.07" };
    const chequeB = { id: randomUUID(), account_id: accountB.id, title_id: titleB.id, cheque_number: "2", amount: "8.08" };
    await db.cheque.createMany({
      data: [chequeA, chequeB].map((row) => ({ ...chequeDefaults, ...row })),
    });

    const origins = ["title", "entry", "cheque"] as const;
    type Origin = (typeof origins)[number];
    const record = (type: Origin, row: { id: string }, amountCents: number) => ({ type, recordId: row.id, amountCents });
    const rowsA = [
      record("title", titleA1, 1001), record("title", titleA2, 2002),
      record("entry", entryA, 404), record("cheque", chequeA, 707),
    ];
    const rowsB = [
      record("title", titleB, 3103), record("entry", entryB1, 505),
      record("entry", entryB2, 606), record("cheque", chequeB, 808),
    ];
    const withoutAccount = record("title", titleWithoutAccount, 4004);

    const app = express();
    app.use((request, _response, next) => {
      request.actor = actor;
      next();
    });
    app.use("/api/v1", createFinancialYardStampRouter());
    server = app.listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);

    async function getPending(query = "") {
      const response = await fetch(`${baseUrl}/api/v1/financial-yard-stamps/pending${query}`);
      return { status: response.status, body: await response.json() };
    }

    async function assertViews(query: string, rows: readonly ReturnType<typeof record>[], types: readonly Origin[] = origins) {
      assert.deepEqual(await getPending(query), {
        status: 200,
        body: { data: types.map((origin) => {
          const group = rows.filter(({ type }) => type === origin);
          return { origin, count: group.length, amountCents: group.reduce((sum, row) => sum + row.amountCents, 0) };
        }) },
      });

      const expected = rows.map(({ type, recordId }) => ({ type, recordId }))
        .sort((a, b) => a.type.localeCompare(b.type) || a.recordId.localeCompare(b.recordId));
      const recordsQuery = query ? `${query}&view=records` : "?view=records";
      // Cada recorte não vazio ocupa duas páginas. A consulta deve contar apenas seus membros para nextOffset.
      const limit = Math.max(1, Math.ceil(expected.length / 2));
      const hasNext = expected.length > limit;
      assert.deepEqual(await getPending(`${recordsQuery}&limit=${limit}`), {
        status: 200,
        body: { data: { records: expected.slice(0, limit), nextOffset: hasNext ? limit : null } },
      });
      if (hasNext) {
        assert.deepEqual(await getPending(`${recordsQuery}&limit=${limit}&offset=${limit}`), {
          status: 200,
          body: { data: { records: expected.slice(limit), nextOffset: null } },
        });
      }
    }

    await t.test("T-F2-conta-origens distingue as duas contas nas três origens", async () => {
      const forA = `?account_id=${accountA.id}`;
      const allForA = await getPending(`${forA}&view=records&limit=100`);
      assert.equal(allForA.status, 200, JSON.stringify(allForA.body));
      const { records, nextOffset } = allForA.body.data;
      assert.deepEqual(
        records.map(({ recordId }: { recordId: string }) => recordId).sort(),
        rowsA.map(({ recordId }) => recordId).sort(),
        "A leitura da conta A deve excluir todos os IDs da conta B e do título sem conta",
      );
      assert.equal(nextOffset, null);
      await assertViews(forA, rowsA);
      await assertViews(`?account_id=${accountB.id}`, rowsB);
    });
    await t.test("T-F2-conta-ausente mantém o título sem conta", async () => {
      await assertViews("", [...rowsA, ...rowsB, withoutAccount]);
    });
    await t.test("T-F2-conta-tipo combina conta e tipo e preserva o agregado vazio", async () => {
      await assertViews(`?type=title&account_id=${accountA.id}`, rowsA.filter(({ type }) => type === "title"), ["title"]);
      await assertViews(`?type=entry&account_id=${accountB.id}`, rowsB.filter(({ type }) => type === "entry"), ["entry"]);
      await assertViews(`?type=title&account_id=${randomUUID()}`, [], ["title"]);
    });
    await t.test("T-F2-conta-invalida recusa UUID malformado, vazio ou repetido", async () => {
      for (const account of [
        "account_id=invalid",
        "account_id=",
        `account_id=${accountA.id}&account_id=${accountB.id}`,
        `account_id=${accountA.id}&account_id=${accountA.id}`,
      ]) {
        for (const view of ["", "&view=records", "&view=records&category=to_decide", "&view=categories"]) {
          const { status, body } = await getPending(`?${account}${view}`);
          assert.equal(status, 400, JSON.stringify(body));
          assert.equal(body.error.reason, "invalid_pending_account_id");
        }
      }
    });
    await t.test("T-F2-conta-intersecao cruza conta, período e pessoa nas três origens", async () => {
      // A mesma conta tem registros para outra pessoa no dia e para a pessoa certa no dia seguinte.
      const otherParty = await db.financialTitle.create({
        data: { ...titleDefaults, account_id: accountA.id, party_id: partyB, amount: "51.01" },
      });
      await db.financialTitle.create({
        data: { ...titleDefaults, account_id: accountA.id, party_id: partyA, issue_date: otherDate, due_date: otherDate, amount: "52.02" },
      });
      await db.financialEntry.createMany({
        data: [
          { ...entryDefaults, account_id: accountA.id, title_id: otherParty.id, amount: "53.03" },
          { ...entryDefaults, account_id: accountA.id, title_id: titleA1.id, occurred_at: otherDate, amount: "54.04" },
        ],
      });
      await db.cheque.createMany({
        data: [
          { ...chequeDefaults, account_id: accountA.id, title_id: otherParty.id, cheque_number: "3", amount: "55.05" },
          { ...chequeDefaults, account_id: accountA.id, title_id: titleA1.id, cheque_number: "4", created_at: otherDate, amount: "56.06" },
        ],
      });

      const query = `?account_id=${accountA.id}&from=2026-12-01&to=2026-12-01&party_id=${partyA}`;
      await assertViews(query, rowsA);

      const category = "to_decide";
      const categorized = rowsA.map((row) => ({ ...row, category, unlinkedAccountId: null }))
        .sort((a, b) => a.type.localeCompare(b.type) || a.recordId.localeCompare(b.recordId));
      assert.deepEqual(await getPending(`${query}&view=categories&category=${category}`), {
        status: 200,
        body: { data: { categories: [{ category, count: 4, amountCents: 4114 }] } },
      });
      const categorizedQuery = `${query}&view=records&category=${category}&limit=2`;
      assert.deepEqual(await getPending(categorizedQuery), {
        status: 200,
        body: { data: { records: categorized.slice(0, 2), nextOffset: 2 } },
      });
      assert.deepEqual(await getPending(`${categorizedQuery}&offset=2`), {
        status: 200,
        body: { data: { records: categorized.slice(2), nextOffset: null } },
      });
    });
  } finally {
    try {
      if (server) await closeServer(server);
      await role?.drop();
      if (tenantId) {
        const where = { tenant_id: tenantId };
        await db.$transaction([
    db.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL),
          db.cheque.deleteMany({ where }),
          db.financialEntry.deleteMany({ where }),
          db.financialTitle.deleteMany({ where }),
          db.financialAccount.deleteMany({ where }),
          db.userAccessScope.deleteMany({ where }),
          db.userPermissionGrant.deleteMany({ where }),
          db.userRoleAssignment.deleteMany({ where }),
          db.role.deleteMany({ where: { tenant_id: tenantId } }),
          db.user.deleteMany({ where }),
          db.yard.deleteMany({ where }),
          db.branch.deleteMany({ where }),
          db.tenant.delete({ where: { id: tenantId } }),
        ]);
      }
    } finally {
      await db.$disconnect();
    }
  }
});

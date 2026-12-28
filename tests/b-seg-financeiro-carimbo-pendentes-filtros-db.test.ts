import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const databaseUrl = process.env.DATABASE_URL?.trim();
const permissions = ["financial_titles:update", "financial_entries:update"] as const;

test("F2 · pendências do carimbo financeiro por período e pessoa", { skip: !databaseUrl && "Requer Postgres migrado" }, async (t) => {
  assert.ok(databaseUrl);
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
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

    const slug = `carimbo-filtros-${randomUUID()}`;
    const tenant = await db.tenant.create({ data: { name: slug, slug, modules: ["finance"] } });
    tenantId = tenant.id;
    const tenantData = { tenant_id: tenant.id };
    const branch = await db.branch.create({ data: { ...tenantData, name: "Filial", code: "F2" } });
    const yard = await db.yard.create({
      data: { ...tenantData, branch_id: branch.id, name: "Pátio", address: "Endereço de teste" },
    });
    const auditor = await ensureSharedGlobalRole(db, { key: "auditor", name: "Auditoria", scope: "tenant" });

    async function createActor(grants: readonly (typeof permissions)[number][], organizationWide = true) {
      const user = await db.user.create({
        data: { ...tenantData, name: "Auditoria", email: `${randomUUID()}@example.invalid` },
      });
      const actorData = { ...tenantData, user_id: user.id };
      await db.userRoleAssignment.create({ data: { ...actorData, role_id: auditor.id } });
      for (const key of grants) {
        const permission = await ensurePermission(db, key);
        await db.userPermissionGrant.create({
          data: {
            ...actorData, permission_id: permission.id, effect: "allow", reason: "Teste do carimbo",
            expires_at: new Date(Date.now() + 86_400_000), created_by: user.id, updated_by: user.id,
          },
        });
      }
      await db.userAccessScope.create({
        data: {
          ...actorData, created_by: user.id, updated_by: user.id,
          ...(organizationWide ? { scope_type: "ORGANIZATION" } : { scope_type: "YARD", yard_id: yard.id }),
        },
      });
      return jwtFixtureActor(tenant.id, user.id, []);
    }

    const actors = {
      full: await createActor(permissions),
      yardOnly: await createActor(permissions, false),
    };
    const app = express();
    app.use((request, _response, next) => {
      const identity = request.header("x-test-identity") as keyof typeof actors;
      request.actor = actors[identity];
      next();
    });
    app.use("/api/v1", createFinancialYardStampRouter());
    server = app.listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);

    const money = { ...tenantData, currency: "BRL" };
    const account = await db.financialAccount.create({
      data: { ...money, name: "Caixa", kind: "cash", opening_balance: 0, is_active: true },
    });
    const accountMoney = { ...money, account_id: account.id };
    const partyA = randomUUID();
    const partyB = randomUUID();
    const previous = new Date("2026-12-01T02:59:59.999Z");
    const first = new Date("2026-12-01T03:00:00.000Z");
    const last = new Date("2026-12-02T02:59:59.999Z");
    const next = new Date("2026-12-02T03:00:00.000Z");
    const dueDate = new Date("2027-02-01T12:00:00.000Z");

    const title = (issue_date: Date, party_id: string | null, amount: string) => db.financialTitle.create({
      data: {
        ...money, direction: "receivable", party_type: "other", party_id, party_name: "Mesmo nome",
        issue_date, due_date: dueDate, amount, competencia: "2026-12",
      },
    });
    const entry = (occurred_at: Date, title_id: string | null, amount: string) => db.financialEntry.create({
      data: { ...accountMoney, direction: "in", payment_method: "cash", occurred_at, title_id, amount, competencia: "2026-12" },
    });
    const cheque = (created_at: Date, title_id: string | null, amount: string) => db.cheque.create({
      data: {
        ...accountMoney, direction: "received", cheque_number: randomUUID(), bank: "001",
        created_at, title_id, amount, due_date: dueDate,
      },
    });

    const left = await title(first, partyA, "1.01");
    const right = await title(last, partyA, "2.02");
    const other = await title(first, partyB, "3.03");
    const anonymous = await title(last, null, "4.04");
    const old = await title(previous, partyA, "5.05");
    const future = await title(next, partyA, "6.06");
    const decided = await title(first, partyA, "90.00");
    const batch = await db.financialYardStampBatch.create({ data: { ...tenantData, mode: "manual", status: "applied" } });
    await db.financialYardStampItem.create({
      data: {
        ...tenantData, batch_id: batch.id, family_id: decided.id, record_id: decided.id,
        type: "title", origin: "manual", status: "applied", proposed_yard_id: null,
      },
    });

    // O período do registro vinculado usa a data do próprio registro, inclusive se o título estiver fora.
    const entryLeft = await entry(first, future.id, "10.10");
    const entryRight = await entry(last, left.id, "11.11");
    const entryOther = await entry(first, other.id, "12.12");
    const entryAnonymous = await entry(first, anonymous.id, "13.13");
    const entryOrphan = await entry(last, null, "14.14");
    await entry(previous, left.id, "15.15");
    await entry(next, left.id, "16.16");

    const chequeLeft = await cheque(first, old.id, "21.21");
    const chequeRight = await cheque(last, left.id, "22.22");
    const chequeOther = await cheque(last, other.id, "23.23");
    const chequeAnonymous = await cheque(first, anonymous.id, "24.24");
    const chequeOrphan = await cheque(first, null, "25.25");
    await cheque(previous, left.id, "26.26");
    await cheque(next, left.id, "27.27");

    const types = ["title", "entry", "cheque"] as const;
    type Kind = (typeof types)[number];
    const record = (type: Kind, row: { id: string }, amountCents: number) => ({ type, recordId: row.id, amountCents });
    const rowsA = [
      record("title", left, 101), record("title", right, 202),
      record("entry", entryLeft, 1010), record("entry", entryRight, 1111),
      record("cheque", chequeLeft, 2121), record("cheque", chequeRight, 2222),
    ];
    const rowsB = [record("title", other, 303), record("entry", entryOther, 1212), record("cheque", chequeOther, 2323)];
    const rowsWithoutParty = [
      record("title", anonymous, 404), record("entry", entryAnonymous, 1313), record("entry", entryOrphan, 1414),
      record("cheque", chequeAnonymous, 2424), record("cheque", chequeOrphan, 2525),
    ];
    const day = "from=2026-12-01&to=2026-12-01";
    const forA = `${day}&party_id=${partyA}`;

    async function getPending(query: string, actor: keyof typeof actors = "full") {
      const response = await fetch(`${baseUrl}/api/v1/financial-yard-stamps/pending?${query}`, {
        headers: { "x-test-identity": actor },
      });
      return { status: response.status, body: await response.json() };
    }

    function sortedRecords(rows: readonly ReturnType<typeof record>[]) {
      return rows.map(({ type, recordId }) => ({ type, recordId }))
        .sort((left, right) => left.type.localeCompare(right.type) || left.recordId.localeCompare(right.recordId));
    }

    async function assertViews(query: string, expected: readonly ReturnType<typeof record>[], origins: readonly Kind[] = types) {
      const totals = origins.map((origin) => {
        const group = expected.filter(({ type }) => type === origin);
        return { origin, count: group.length, amountCents: group.reduce((sum, row) => sum + row.amountCents, 0) };
      });
      assert.deepEqual(await getPending(query), { status: 200, body: { data: totals } });
      assert.deepEqual(await getPending(`view=records&${query}`), {
        status: 200, body: { data: { records: sortedRecords(expected), nextOffset: null } },
      });
    }

    await t.test("T-F2-periodo-pessoa · aplica ambos os filtros às três origens e preserva Geral da empresa", async () => {
      await assertViews(forA, rowsA);
      await assertViews(`${day}&party_id=${partyB}`, rowsB);
    });

    await t.test("T-F2-periodo-sem-pessoa · inclui linhas sem título ou sem pessoa", async () => {
      await assertViews(day, [...rowsA, ...rowsB, ...rowsWithoutParty]);
    });

    await t.test("T-F2-limites · período unilateral e vencimento fora do recorte", async () => {
      const titleA = `type=title&party_id=${partyA}`;
      const titlesInDay = rowsA.filter(({ type }) => type === "title");
      await assertViews(`${titleA}&from=2026-12-01`, [...titlesInDay, record("title", future, 606)], ["title"]);
      await assertViews(`${titleA}&to=2026-12-01`, [...titlesInDay, record("title", old, 505)], ["title"]);
      await assertViews(`type=title&party_id=${partyB}`, [record("title", other, 303)], ["title"]);
      for (const type of ["title", "cheque"] as const) {
        await assertViews(`type=${type}&from=2027-02-01&to=2027-02-01`, [], [type]);
      }
    });

    await t.test("T-F2-tipo-pagina · combina o tipo e filtra antes de paginar", async () => {
      for (const type of types) {
        const query = `${forA}&type=${type}`;
        const matches = rowsA.filter((row) => row.type === type);
        await assertViews(query, matches, [type]);
        const records = sortedRecords(matches);
        assert.deepEqual(await getPending(`view=records&${query}&limit=1`), {
          status: 200, body: { data: { records: records.slice(0, 1), nextOffset: 1 } },
        });
        assert.deepEqual(await getPending(`view=records&${query}&limit=1&offset=1`), {
          status: 200, body: { data: { records: records.slice(1), nextOffset: null } },
        });
      }
    });

    await t.test("T-F2-validacao · erros nominais e precedência do alcance", async () => {
      const invalid = [
        ["from=2026-02-29", "invalid_pending_from"],
        ["from=2026-12-01T03%3A00%3A00Z", "invalid_pending_from"],
        ["from=2026-12-01&from=2026-12-01", "invalid_pending_from"],
        ["to=2026-13-01", "invalid_pending_to"],
        ["to=2026-12-01&to=2026-12-02", "invalid_pending_to"],
        ["to=", "invalid_pending_to"],
        ["from=2026-12-02&to=2026-12-01", "invalid_pending_period"],
        ["party_id=", "invalid_pending_party_id"],
        ["party_id=abc", "invalid_pending_party_id"],
        [`party_id=${partyA}&party_id=${partyA}`, "invalid_pending_party_id"],
        ["type=title&type=title", "invalid_pending_type"],
      ] as const;
      for (const view of ["", "view=records&"]) {
        for (const [query, reason] of invalid) {
          const response = await getPending(view + query);
          assert.equal(response.status, 400, view + query);
          assert.equal(response.body.error.reason, reason, view + query);
        }
        const restricted = await getPending(view + "from=invalido", "yardOnly");
        assert.equal(restricted.status, 403);
        assert.equal(restricted.body.error.reason, "organization_scope_required");
      }
      const page = await getPending("view=records&limit=0");
      assert.equal(page.status, 400);
      assert.equal(page.body.error.reason, "invalid_pending_page");
    });
  } finally {
    try {
      if (server) await closeServer(server);
      await role?.drop();
      if (tenantId) {
        const where = { tenant_id: tenantId };
        await db.$transaction([
          db.financialYardStampItem.deleteMany({ where }),
          db.financialYardStampBatch.deleteMany({ where }),
          db.cheque.deleteMany({ where }),
          db.financialEntry.deleteMany({ where }),
          db.financialTitle.deleteMany({ where }),
          db.financialAccount.deleteMany({ where }),
          db.userAccessScope.deleteMany({ where }),
          db.userPermissionGrant.deleteMany({ where }),
          db.userRoleAssignment.deleteMany({ where }),
          db.auditLog.deleteMany({ where }),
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

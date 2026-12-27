import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { createPgAdapter } from "../src/database/pg-connection.js";
import { PrismaFinancialCashSessionUow } from "../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js";
import { FinancialCashSessionService } from "../src/modules/financial-cash-sessions/financial-cash-session.service.js";
import { YardCashSessionService } from "../src/modules/financial-cash-sessions/yard-cash-session.service.js";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";

const url = process.env.DATABASE_URL;
if (!url) {
  test("corrida caixa e conta exige banco", { skip: "DATABASE_URL ausente" });
} else {
  for (const mode of ["counter", "generic", "generic-additional"] as const) for (const first of ["open", "remove"] as const) test(`F16 ${mode} serializa ${first} antes da operação concorrente`, { timeout: 30000 }, async () => {
    const db = new PrismaClient({ adapter: createPgAdapter(url) });
    const gate = new pg.Client({ connectionString: url });
    const key = Math.floor(Math.random() * 1_000_000_000);
    await gate.connect();
    await gate.query("SELECT pg_advisory_lock($1)", [key]);
    let held!: () => void, reached!: () => void;
    const heldPromise = new Promise<void>((resolve) => { held = resolve; });
    const reachedPromise = new Promise<void>((resolve) => { reached = resolve; });
    const wrap = (leader: boolean): PrismaClient => new Proxy(db, {
      get(target, prop) {
        if (prop !== "$transaction") {
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (work: any) => target.$transaction((tx: any) => work(new Proxy(tx, {
          get(inner, field) {
            if (field !== "$queryRaw") {
              const value = Reflect.get(inner, field, inner);
              return typeof value === "function" ? value.bind(inner) : value;
            }
            return async (parts: TemplateStringsArray, ...values: unknown[]) => {
              const sql = Array.isArray(parts) ? parts.join("?") : String((parts as any).sql ?? "");
              if (!leader && (sql.includes("cash-yard yard-lock") || sql.includes("patio-conta yard-lock"))) reached();
              const result = await inner.$queryRaw(parts, ...values);
              if (leader && (sql.includes("cash-yard account-lock") || sql.includes("patio-conta account-lock"))) {
                held();
                await inner.$queryRawUnsafe("SELECT pg_advisory_xact_lock($1)::text", key);
              }
              return result;
            };
          },
        })), { timeout: 20000 });
      },
    }) as PrismaClient;
    try {
      const slug = `f16-${randomUUID()}`;
      const tenant = await db.tenant.create({ data: { name: slug, slug } });
      const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: slug, code: slug } });
      const user = await db.user.create({ data: { tenant_id: tenant.id, name: slug, email: `${slug}@example.invalid` } });
      await db.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
      const account = await db.financialAccount.create({ data: { tenant_id: tenant.id, name: slug } });
      const yard = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: slug, address: "Rua", financial_account_id: account.id } });
      if (mode === "generic-additional") await db.financialAccountYard.create({ data: { tenant_id: tenant.id, account_id: account.id, yard_id: yard.id } });
      const actor = { tenantId: tenant.id, userId: user.id } as never;
      const open = (client: PrismaClient) => {
        const uow = new PrismaFinancialCashSessionUow(client);
        const cash = new FinancialCashSessionService(uow);
        return mode === "counter"
          ? new YardCashSessionService(uow, cash).open(actor, { yard_id: yard.id, opening_amount: 0 })
          : cash.open(actor, { yard_id: yard.id, account_id: account.id, opening_amount: 0 });
      };
      const remove = (client: PrismaClient) => new RlsPrismaYardRepository(client).updateYard({ tenantId: tenant.id, yardId: yard.id, active: false, financialAccountId: null, accountLink: { actorUserId: user.id, confirmShared: false } });
      const leader = first === "open" ? open(wrap(true)) : remove(wrap(true));
      await heldPromise;
      const follower = first === "open" ? remove(wrap(false)) : open(wrap(false));
      const outcome = Promise.allSettled([leader, follower]);
      await reachedPromise;
      await gate.query("SELECT pg_advisory_unlock($1)", [key]);
      const [won, lost] = await outcome;
      assert.equal(won.status, "fulfilled");
      const bothSucceed = first === "remove" && mode === "generic-additional";
      assert.equal(lost.status, bothSucceed ? "fulfilled" : "rejected");
      if (lost.status === "rejected") assert.equal(lost.reason.statusCode, first === "remove" && mode === "generic" ? 422 : 409);
      const saved = await db.yard.findFirstOrThrow({ where: { tenant_id: tenant.id, id: yard.id } });
      const count = await db.financialCashSession.count({ where: { tenant_id: tenant.id, yard_id: yard.id, status: "open" } });
      assert.equal(saved.financial_account_id, first === "open" ? account.id : null);
      assert.equal(count, first === "open" || bothSucceed ? 1 : 0);
    } finally {
      await gate.end();
      await db.$disconnect();
    }
  });
}

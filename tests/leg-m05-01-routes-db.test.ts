import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, novaPessoa } from "./helpers/work-order-yard.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

test("T-12/T-19P: sessão real, pátio persistido e rollback de auditoria pela rota", { timeout: 120_000 }, async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório para T-19P");
  let failure: "none" | "before" | "after" = "none";
  const wrap = (client: PrismaClient): PrismaClient => new Proxy(client, {
    get(target, property) {
      if (property === "$transaction") return async (work: (tx: unknown) => Promise<unknown>, ...options: unknown[]) => {
        return (target.$transaction as (...args: unknown[]) => Promise<unknown>).call(target, async (tx: Record<string, unknown>) => {
          let wrotePayoutAudit = false;
          const wrapped = new Proxy(tx, { get(inner, key) {
            if (key === "auditLog") {
              const model = Reflect.get(inner, key, inner) as { create: (args: unknown) => Promise<unknown> };
              return new Proxy(model, { get(audit, operation) {
                if (operation === "create") return async (args: { data?: { action?: string } }) => {
                  if (args.data?.action !== "payout_recipient.create") return audit.create(args);
                  if (failure === "before") throw new Error("falha sintética antes da auditoria");
                  const result = await audit.create(args);
                  wrotePayoutAudit = true;
                  return result;
                };
                const value = Reflect.get(audit, operation, audit);
                return typeof value === "function" ? value.bind(audit) : value;
              } });
            }
            const value = Reflect.get(inner, key, inner);
            return typeof value === "function" ? value.bind(inner) : value;
          } });
          const result = await work(wrapped);
          if (failure === "after" && wrotePayoutAudit) throw new Error("falha sintética depois da auditoria");
          return result;
        }, ...options);
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as PrismaClient;
  const h = await montarSessaoReal(connectionString, { embrulharCliente: wrap });
  try {
    const tenantId = (await novaOrganizacao(h, "repasse-patio-a")).tenantId;
    const otherTenant = (await novaOrganizacao(h, "repasse-patio-b")).tenantId;
    await h.admin.$executeRawUnsafe("UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])", [...TODOS_OS_MODULOS], [tenantId, otherTenant]);
    const first = (await garantirPatioDaOs(h.admin, tenantId)).yardId;
    const second = (await garantirPatioDaOs(h.admin, tenantId)).yardId;
    const foreign = (await garantirPatioDaOs(h.admin, otherTenant)).yardId;
    const finance = await novaPessoa(h, tenantId, "finance", { patios: [first] });
    const manager = await novaPessoa(h, tenantId, "manager", { patios: [first] });
    const operator = await novaPessoa(h, tenantId, "operator", { patios: [first] });
    const orgFinance = await novaPessoa(h, tenantId, "finance", "empresa");
    const call = (who: typeof finance, method: string, yardId: string, suffix: string, body?: Record<string, unknown>) =>
      requestJson(h.baseUrl, `/api/v1/payouts/yards/${yardId}${suffix}`, { method, headers: who.headers, ...(body ? { body } : {}) });
    const snapshot = async (organization = tenantId) => ({
      recipients: await h.admin.payoutRecipient.findMany({ where: { tenant_id: organization }, orderBy: { id: "asc" } }),
      audits: await h.admin.auditLog.findMany({ where: { tenant_id: organization, action: { startsWith: "payout_" } }, orderBy: { id: "asc" } }),
    });
    const initial = await snapshot();
    const foreignInitial = await snapshot(otherTenant);
    const missing = await call(finance, "POST", first, "/recipients", {
      displayName: "Sem conta",
      effectiveFrom: "2026-01-01",
    });
    assert.equal(missing.status, 422);
    assert.equal(missing.body.error?.reason, "payment_account_required");
    assert.ok(missing.body.error && "fields" in missing.body.error);
    assert.deepEqual(missing.body.error.fields, ["paymentAccountRef"]);
    assert.equal((await call(manager, "GET", first, "/recipients")).status, 200);
    assert.equal((await call(operator, "GET", first, "/recipients")).status, 403);
    for (const yardId of [second, foreign]) {
      const denied = await call(finance, "POST", yardId, "/recipients", {
        displayName: "Não gravar",
        effectiveFrom: "2026-01-01",
        paymentAccountRef: "conta-sintetica",
      });
      assert.equal(denied.status, 404);
      assert.equal(denied.body.error?.reason, "not_found");
    }
    assert.deepEqual(await snapshot(), initial);
    assert.deepEqual(await snapshot(otherTenant), foreignInitial);
    assert.equal((await call(orgFinance, "GET", second, "/recipients")).status, 200);
    for (const mode of ["before", "after"] as const) {
      failure = mode;
      const before = await snapshot();
      const rejected = await call(finance, "POST", first, "/recipients", { displayName: "Falha sintética", paymentAccountRef: "conta-sintetica", effectiveFrom: "2026-01-01T00:00:00.000Z" });
      assert.ok(rejected.status >= 400, mode);
      assert.deepEqual(await snapshot(), before, mode);
    }
    failure = "none";
    const success = await call(finance, "POST", first, "/recipients", { displayName: "Recebedor", paymentAccountRef: "conta-sintetica", effectiveFrom: "2026-01-01T00:00:00.000Z" });
    assert.equal(success.status, 201);
    assert.equal(JSON.stringify(success.body).includes("conta-sintetica"), false);
    const after = await snapshot();
    assert.equal(after.recipients.length, initial.recipients.length + 1);
    assert.equal(after.audits.filter((a) => a.action === "payout_recipient.create").length, 1);
    assert.equal(JSON.stringify(after.audits).includes("conta-sintetica"), false);

    await t.test("T-REP-VIG-01: vigência impossível não grava recebedor, rascunho ou auditoria", async () => {
      const recipient = { displayName: "Recebedor de controle", paymentAccountRef: "conta-sintetica" };
      const created = await call(finance, "POST", first, "/recipients", { ...recipient, effectiveFrom: "2024-02-29" });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.effectiveFrom, "2024-02-29T00:00:00.000Z");
      const recipientId = created.body.id;
      assert.ok(typeof recipientId === "string");
      const rule = { scope: "YARD", recipientId, percentage: "10", reason: "Vigência de controle" };
      const draft = await call(finance, "POST", first, "/rules", { ...rule, effectiveFrom: "2024-02-29T23:30:00-03:00" });
      assert.equal(draft.status, 201, JSON.stringify(draft.body));
      assert.equal(draft.body.effectiveFrom, "2024-03-01T02:30:00.000Z");

      const vigencySnapshot = async () => ({
        ...await snapshot(),
        rules: await h.admin.payoutRule.count({ where: { tenant_id: tenantId } }),
      });
      const before = await vigencySnapshot();
      for (const effectiveFrom of ["2026-02-30", "2026-02-30T00:00:00Z"]) {
        const rejectedRecipient = await call(finance, "POST", first, "/recipients", { ...recipient, displayName: `Recebedor recusado ${effectiveFrom}`, effectiveFrom });
        const rejectedRule = await call(finance, "POST", first, "/rules", { ...rule, effectiveFrom });
        assert.deepEqual(
          [rejectedRecipient.status, rejectedRecipient.body.error?.reason, rejectedRule.status, rejectedRule.body.error?.reason, await vigencySnapshot()],
          [422, "payout_recipient_vigency_required", 422, "payout_rule_vigency_required", before],
          effectiveFrom,
        );
      }
    });
  } finally {
    failure = "none";
    await desmontarSessaoReal(h);
  }
});

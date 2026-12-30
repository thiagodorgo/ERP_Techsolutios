// B-LEG-M04-04 F3 — Paridade e hardening de conciliação/fechamento/caixa-não-turno (memória).
// CAs: T16 (ator+referência server-side), T17 (CAS stale), T18 (unreconcile: direito+delegação),
// T19 (reconcile atravessa período fechado — isenção D-Ω4-5-RECONCILE-META) + T19b (chokepoint do
// reverse no período corrente, R5), T20 (conciliado não estorna),
// T21 (snapshot material congela metadado — R13/EM-A3), T22 (SoD de reabertura), T26 (caixa-por-turno ausente — R14),
// T27 (totais do período batem: statement/aggregate/balance × linhas materiais).
// Mutações cobertas: M10 (gate de período no reconcile ↔ T19), M11 (metadado no snapshot ↔ T21),
// M12 (reverse sem assertMutable ↔ T20), M13 (CAS removido ↔ T17), M14 (reopen para finance ↔ T22),
// M15 (turno no caminho de extrato ↔ T26).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";

import { resetChequeRuntimeForTests } from "../src/modules/cheques/index.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import {
  createMemoryFinancialAccountService,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  buildReconcileAudit,
  createMemoryFinancialEntryService,
  FinancialEntryError,
  resetFinancialEntryRuntimeForTests,
  UNRECONCILE_DELEGATION_SETTING_KEY,
  type FinancialEntryActorContext,
} from "../src/modules/financial-entries/index.js";
import {
  createMemoryFinancialPeriodCloseService,
  resetFinancialPeriodCloseRuntimeForTests,
} from "../src/modules/financial-period-closes/index.js";
import { deriveCompetencia, resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/index.js";
import { roundMoney } from "../src/modules/tariffs/financial-item.shape.js";
import { resetTenantSettingRuntimeForTests } from "../src/modules/tenant-settings/tenant-setting.service.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

function resetAll(): void {
  resetChequeRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialPeriodCloseRuntimeForTests();
  resetTenantSettingRuntimeForTests();
}

type Api = { readonly baseUrl: string; readonly tenantA: { readonly id: string }; readonly tenantB: { readonly id: string } };

async function withApi(work: (api: Api) => Promise<void>): Promise<void> {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetAll();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "F3 PARIDADE A", modules: ["dashboard", "finance"] });
  const tenantB = core.createTenant({ name: "F3 PARIDADE B", modules: ["dashboard", "finance"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  try {
    await work({ baseUrl, tenantA, tenantB });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    resetAll();
  }
}

async function call(
  api: Api,
  tenant: { readonly id: string },
  role: string,
  method: string,
  path: string,
  payload?: unknown,
  userId?: string,
) {
  const actorId = userId ?? randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId: tenant.id, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  const response = await fetch(`${api.baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": tenant.id,
      "x-user-id": actorId,
      "x-role": role,
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as Record<string, any>) : null };
}

async function newEntry(api: Api, tenant = api.tenantA, amount = 50) {
  const account = (await call(api, tenant, "finance", "POST", "/financial-accounts", { name: `Conta ${randomUUID()}` })).body.data;
  const entry = (await call(api, tenant, "finance", "POST", "/financial-entries", {
    account_id: account.id,
    direction: "in",
    amount,
    payment_method: "pix",
  })).body.data;
  return { account, entry };
}

async function setDelegation(api: Api, value: string, tenant = api.tenantA) {
  return call(api, tenant, "tenant_admin", "PUT", `/tenant-settings/${UNRECONCILE_DELEGATION_SETTING_KEY}`, { value });
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function svcActor(tenantId: string, overrides?: { readonly roles?: readonly string[]; readonly permissions?: readonly string[] }): FinancialEntryActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: [...(overrides?.roles ?? ["finance"])],
    permissions: [
      ...(overrides?.permissions ?? [
        "financial_entries:read",
        "financial_entries:create",
        "financial_entries:update",
        "financial_entries:reverse",
        "financial_entries:unreconcile",
        "financial_period:read",
        "financial_period:close",
        "financial_period:reopen",
      ]),
    ],
  };
}

function setupServices() {
  resetAll();
  return {
    accounts: createMemoryFinancialAccountService(),
    entries: createMemoryFinancialEntryService(),
    periods: createMemoryFinancialPeriodCloseService(),
  };
}

function isPeriodClosed(error: unknown): boolean {
  return error instanceof FinancialEntryError && error.statusCode === 422 && error.reason === "period_closed";
}

// ---------------------------------------------------------------------------
// T16 — conciliação carimba ator e referência no servidor (referência opaca preservada).
// ---------------------------------------------------------------------------
test("T16 — reconcile grava reconciledAt/reconciledBy server-side e preserva referência opaca", async () => {
  await withApi(async (api) => {
    const userId = randomUUID();
    const { entry } = await newEntry(api);
    const patched = await call(
      api,
      api.tenantA,
      "finance",
      "PATCH",
      `/financial-entries/${entry.id}/reconcile`,
      {
        reconciled: true,
        expected_reconciled: false,
        expected_reconciled_at: null,
        divergence_type: "value",
        reconciliation_ref: "REF-OPAQUE-XYZ-77",
        // injeção de cliente: o servidor deve ignorar e carimbar ele mesmo
        reconciled_at: "2001-01-01T00:00:00.000Z",
        reconciled_by: "hacker",
      },
      userId,
    );
    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.reconciled, true);
    assert.equal(patched.body.data.reconciledBy, userId, "reconciledBy vem do ator autenticado, nunca do payload");
    assert.notEqual(patched.body.data.reconciledAt, "2001-01-01T00:00:00.000Z", "reconciledAt é carimbo do servidor");
    assert.ok(!Number.isNaN(Date.parse(String(patched.body.data.reconciledAt))), "reconciledAt é ISO válido");
    assert.equal(patched.body.data.reconciliationRef, "REF-OPAQUE-XYZ-77", "referência opaca preservada byte a byte");
    assert.equal(patched.body.data.divergenceType, "value");

    const fetched = await call(api, api.tenantA, "finance", "GET", `/financial-entries/${entry.id}`);
    assert.equal(fetched.body.data.reconciledBy, userId);
    assert.equal(fetched.body.data.reconciliationRef, "REF-OPAQUE-XYZ-77");
    assert.equal(fetched.body.data.divergenceType, "value");

    // divergence_type aceita value|date
    const second = await newEntry(api);
    const byDate = await call(api, api.tenantA, "finance", "PATCH", `/financial-entries/${second.entry.id}/reconcile`, {
      reconciled: true,
      expected_reconciled: false,
      expected_reconciled_at: null,
      divergence_type: "date",
    });
    assert.equal(byDate.status, 200);
    assert.equal(byDate.body.data.divergenceType, "date");

    // divergence fora do allowlist → 400 e nada é gravado
    const third = await newEntry(api);
    const invalid = await call(api, api.tenantA, "finance", "PATCH", `/financial-entries/${third.entry.id}/reconcile`, {
      reconciled: true,
      expected_reconciled: false,
      expected_reconciled_at: null,
      divergence_type: "amount",
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_divergence_type");
    const thirdAfter = await call(api, api.tenantA, "finance", "GET", `/financial-entries/${third.entry.id}`);
    assert.equal(thirdAfter.body.data.reconciled, false, "400 não conciliou");

    // referência acima do teto (200) → 400 e nada é gravado
    const oversized = await call(api, api.tenantA, "finance", "PATCH", `/financial-entries/${third.entry.id}/reconcile`, {
      reconciled: true,
      expected_reconciled: false,
      expected_reconciled_at: null,
      reconciliation_ref: "R".repeat(201),
    });
    assert.equal(oversized.status, 400);
    const thirdAfterOversized = await call(api, api.tenantA, "finance", "GET", `/financial-entries/${third.entry.id}`);
    assert.equal(thirdAfterOversized.body.data.reconciled, false, "400 não conciliou");
  });
});

// T16b — auditoria de reconcile: allowlist (§2.8) — a referência opaca NUNCA vaza para o metadado de auditoria.
test("T16b — buildReconcileAudit não expõe reconciliation_ref", async () => {
  await withApi(async (api) => {
    const { entry } = await newEntry(api);
    const svc = createMemoryFinancialEntryService();
    const ctx = svcActor(api.tenantA.id);
    const outcome = await svc.reconcileWithOutcome(ctx, entry.id, {
      reconciled: true,
      expected_reconciled: false,
      expected_reconciled_at: null,
      divergence_type: "value",
      reconciliation_ref: "REF-SECRETA-9",
    });
    assert.equal(outcome.delegated, false);
    assert.equal(outcome.entry.reconciliationRef, "REF-SECRETA-9");
    const audit = buildReconcileAudit(outcome.entry, outcome.delegated) as unknown as {
      action: string;
      metadata: Record<string, unknown>;
    };
    assert.equal(audit.action, "financial_entry.reconciled");
    assert.equal(audit.metadata.reconciled, true);
    assert.equal(audit.metadata.divergence_type, "value");
    assert.equal("reconciliation_ref" in audit.metadata, false, "referência opaca fora da auditoria (§2.8)");
    assert.equal(JSON.stringify(audit).includes("REF-SECRETA-9"), false, "referência não vaza em campo nenhum da auditoria");
  });
});

// ---------------------------------------------------------------------------
// T17 — CAS: expected desatualizado → 409 reconciliation_stale; sumiu → 404; round-trip exato → 200.
// ---------------------------------------------------------------------------
test("T17 — reconcile com expected obsoleto falha 409 sem efeito; 404 para id inexistente", async () => {
  await withApi(async (api) => {
    const { entry } = await newEntry(api);
    const path = `/financial-entries/${entry.id}/reconcile`;

    const withoutExpected = await call(api, api.tenantA, "finance", "PATCH", path, { reconciled: true });
    assert.equal(withoutExpected.status, 400);
    assert.equal(withoutExpected.body.error.reason, "expected_state_required");

    const first = await call(api, api.tenantA, "finance", "PATCH", path, {
      reconciled: true,
      expected_reconciled: false,
      expected_reconciled_at: null,
    });
    assert.equal(first.status, 200);
    const at: string = first.body.data.reconciledAt;

    // expected_reconciled obsoleto (diz false, banco tem true) → 409.
    // tenant_admin: tem unreconcile, logo o 403 de política NÃO mascara o CAS.
    const staleFlag = await call(api, api.tenantA, "tenant_admin", "PATCH", path, {
      reconciled: false,
      expected_reconciled: false,
      expected_reconciled_at: null,
    });
    assert.equal(staleFlag.status, 409);
    assert.equal(staleFlag.body.error.reason, "reconciliation_stale");

    // expected_reconciled_at deslocado +1ms → 409
    const staleAt = await call(api, api.tenantA, "tenant_admin", "PATCH", path, {
      reconciled: false,
      expected_reconciled: true,
      expected_reconciled_at: new Date(Date.parse(at) + 1).toISOString(),
    });
    assert.equal(staleAt.status, 409);
    assert.equal(staleAt.body.error.reason, "reconciliation_stale");

    // os 409 não mudaram nada
    const intact = await call(api, api.tenantA, "finance", "GET", `/financial-entries/${entry.id}`);
    assert.equal(intact.body.data.reconciled, true);
    assert.equal(intact.body.data.reconciledAt, at);

    // id inexistente → 404
    const missing = await call(api, api.tenantA, "tenant_admin", "PATCH", `/financial-entries/${randomUUID()}/reconcile`, {
      reconciled: false,
      expected_reconciled: true,
      expected_reconciled_at: at,
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.reason, "entry_not_found");

    // round-trip exato do carimbo → 200
    const exact = await call(api, api.tenantA, "tenant_admin", "PATCH", path, {
      reconciled: false,
      expected_reconciled: true,
      expected_reconciled_at: at,
    });
    assert.equal(exact.status, 200);
    assert.equal(exact.body.data.reconciled, false);
  });
});

// ---------------------------------------------------------------------------
// T18 — desconciliar exige financial_entries:unreconcile ou delegação ao finance (por organização).
// ---------------------------------------------------------------------------
test("T18 — unreconcile: 403 sem direito, 200 com delegação, política isolada por organização", async () => {
  await withApi(async (api) => {
    const { entry } = await newEntry(api);
    const path = `/financial-entries/${entry.id}/reconcile`;
    const reconciled = await call(api, api.tenantA, "tenant_admin", "PATCH", path, {
      reconciled: true,
      expected_reconciled: false,
      expected_reconciled_at: null,
    });
    assert.equal(reconciled.status, 200);
    const at: string = reconciled.body.data.reconciledAt;
    const undoBody = { reconciled: false, expected_reconciled: true, expected_reconciled_at: at };

    const denied = await call(api, api.tenantA, "finance", "PATCH", path, undoBody);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.reason, "unreconcile_forbidden");
    const stillReconciled = await call(api, api.tenantA, "finance", "GET", `/financial-entries/${entry.id}`);
    assert.equal(stillReconciled.body.data.reconciled, true, "o 403 não desconciliou");
    assert.equal(stillReconciled.body.data.reconciledAt, at);

    const delegation = await setDelegation(api, "true");
    assert.equal(delegation.status, 200);
    const delegated = await call(api, api.tenantA, "finance", "PATCH", path, undoBody);
    assert.equal(delegated.status, 200);
    assert.equal(delegated.body.data.reconciled, false);

    // organização B: a delegação da organização A não vaza
    const bEntry = await newEntry(api, api.tenantB);
    const bPath = `/financial-entries/${bEntry.entry.id}/reconcile`;
    const bReconciled = await call(api, api.tenantB, "tenant_admin", "PATCH", bPath, {
      reconciled: true,
      expected_reconciled: false,
      expected_reconciled_at: null,
    });
    assert.equal(bReconciled.status, 200);
    const bDenied = await call(api, api.tenantB, "finance", "PATCH", bPath, {
      reconciled: false,
      expected_reconciled: true,
      expected_reconciled_at: bReconciled.body.data.reconciledAt,
    });
    assert.equal(bDenied.status, 403);
    assert.equal(bDenied.body.error.reason, "unreconcile_forbidden");
  });
});

// T18b — desconciliação delegada marca delegated:true na auditoria.
test("T18b — unreconcile por delegação: outcome.delegated e auditoria com delegated:true", async () => {
  await withApi(async (api) => {
    const delegation = await setDelegation(api, "true");
    assert.equal(delegation.status, 200);
    const { entry } = await newEntry(api);
    const svc = createMemoryFinancialEntryService();
    const ctx = svcActor(api.tenantA.id, { roles: ["finance"], permissions: ["financial_entries:update"] });
    const first = await svc.reconcile(ctx, entry.id, { reconciled: true, expected_reconciled: false, expected_reconciled_at: null });
    const undone = await svc.reconcileWithOutcome(ctx, entry.id, {
      reconciled: false,
      expected_reconciled: true,
      expected_reconciled_at: toIso(first.reconciledAt),
    });
    assert.equal(undone.entry.reconciled, false);
    assert.equal(undone.delegated, true, "finance sem unreconcile só desfaz via delegação");
    const audit = buildReconcileAudit(undone.entry, undone.delegated) as unknown as {
      action: string;
      metadata: Record<string, unknown>;
    };
    assert.equal(audit.action, "financial_entry.unreconciled");
    assert.equal(audit.metadata.delegated, true);
  });
});

// ---------------------------------------------------------------------------
// T19 — reconcile atravessa período fechado (isenção D-Ω4-5-RECONCILE-META); escritas materiais não.
// create/update/delete checam a competência DO LANÇAMENTO → 422. reverse checa a competência
// CORRENTE — a que o contra-lançamento ESCREVE (service :537-539; EM-A1A2 ancora "competencia
// corrente"): julho fechado nunca é escrito, o estorno cai no período corrente aberto (T19b prova
// o chokepoint com o período corrente fechado). Divergência T19×reverse registrada no diário (A2).
// Vermelho-controle de M10 (gate de período no reconcile).
// ---------------------------------------------------------------------------
test("T19 — período fechado: reconcile passa (metadado), create/update/delete falham 422, reverse cai no período corrente", async () => {
  const { accounts, entries, periods } = setupServices();
  const ctx = svcActor(randomUUID());
  const account = await accounts.create(ctx, { name: `Conta ${randomUUID()}` });
  const e1 = await entries.create(ctx, {
    account_id: account.id,
    direction: "in",
    amount: 200,
    payment_method: "pix",
    occurred_at: "2026-07-05T12:00:00-03:00",
  });
  const e2 = await entries.create(ctx, {
    account_id: account.id,
    direction: "out",
    amount: 40,
    payment_method: "cash",
    occurred_at: "2026-07-06T12:00:00-03:00",
  });

  const closed = await periods.close(ctx, "2026-07", {});
  assert.equal(closed.record.status, "closed");

  // ISENÇÃO: conciliar/desconciliar em competência fechada é metadado, não escrita material
  const rec = await entries.reconcile(ctx, e1.id, { reconciled: true, expected_reconciled: false, expected_reconciled_at: null });
  assert.equal(rec.reconciled, true);
  const undone = await entries.reconcile(ctx, e1.id, {
    reconciled: false,
    expected_reconciled: true,
    expected_reconciled_at: toIso(rec.reconciledAt),
  });
  assert.equal(undone.reconciled, false);
  const rec2 = await entries.reconcile(ctx, e1.id, { reconciled: true, expected_reconciled: false, expected_reconciled_at: null });
  assert.equal(rec2.reconciled, true);

  // escritas materiais na competência fechada → 422 period_closed
  await assert.rejects(
    () =>
      entries.create(ctx, {
        account_id: account.id,
        direction: "in",
        amount: 10,
        payment_method: "pix",
        occurred_at: "2026-07-10T12:00:00-03:00",
      }),
    isPeriodClosed,
    "create em período fechado",
  );
  await assert.rejects(() => entries.update(ctx, e2.id, { amount: 55 }), isPeriodClosed, "update em período fechado");
  await assert.rejects(() => entries.delete(ctx, e2.id), isPeriodClosed, "delete em período fechado");

  // reverse: o chokepoint (R5) checa a competência CORRENTE — a que o contra-lançamento escreve
  // (service :537-539 "competencia = corrente (server now)"). Julho fechado nunca é escrito:
  // o estorno de e2 resolve e o contra-lançamento cai no período corrente, julho segue fechado.
  const contra = await entries.reverse(ctx, e2.id);
  assert.equal(contra.direction, "in", "direção invertida (e2 era out)");
  assert.equal(contra.reversalOf, e2.id, "vínculo ao original");
  assert.equal(contra.competencia, deriveCompetencia(new Date()), "contra-lançamento na competência corrente");
  assert.notEqual(contra.competencia, "2026-07", "julho fechado não recebe escrita");
  const julyAfter = await periods.get(ctx, "2026-07");
  assert.equal(julyAfter.record?.status, "closed", "julho permanece fechado após o estorno");

  // competência seguinte segue livre (escopo do fechamento é por período)
  const e3 = await entries.create(ctx, {
    account_id: account.id,
    direction: "in",
    amount: 15,
    payment_method: "pix",
    occurred_at: "2026-08-03T12:00:00-03:00",
  });
  assert.equal(typeof e3.id, "string");
});

// ---------------------------------------------------------------------------
// T19b — chokepoint do reverse (R5): reverse atravessa assertPeriodOpen sobre a
// competência CORRENTE — a que o contra-lançamento ESCREVE (service :537-539).
// Com o período corrente fechado, reverse → 422 period_closed. Complementa o T19:
// lá julho fechado não bloqueia o estorno porque a escrita cai no período corrente.
// ---------------------------------------------------------------------------
test("T19b — período corrente fechado: reverse falha 422 period_closed (chokepoint R5)", async () => {
  const { accounts, entries, periods } = setupServices();
  const ctx = svcActor(randomUUID());
  const account = await accounts.create(ctx, { name: `Conta ${randomUUID()}` });
  const entry = await entries.create(ctx, {
    account_id: account.id,
    direction: "in",
    amount: 70,
    payment_method: "pix",
    occurred_at: new Date().toISOString(),
  });

  const current = deriveCompetencia(new Date());
  const closed = await periods.close(ctx, current, {});
  assert.equal(closed.record.status, "closed");

  await assert.rejects(() => entries.reverse(ctx, entry.id), isPeriodClosed, "reverse com período corrente fechado");
});

// ---------------------------------------------------------------------------
// T20 — lançamento conciliado não estorna (R7: conservative reversal).
// Vermelho-controle de M12 (reverse sem assertMutable).
// ---------------------------------------------------------------------------
test("T20 — reverse de conciliado → 422 entry_reconciled; desconciliado estorna por contrapartida", async () => {
  const { accounts, entries } = setupServices();
  const ctx = svcActor(randomUUID());
  const account = await accounts.create(ctx, { name: `Conta ${randomUUID()}` });
  const entry = await entries.create(ctx, {
    account_id: account.id,
    direction: "out",
    amount: 90,
    payment_method: "cash",
    occurred_at: "2026-09-08T12:00:00-03:00",
  });
  const rec = await entries.reconcile(ctx, entry.id, {
    reconciled: true,
    expected_reconciled: false,
    expected_reconciled_at: null,
    divergence_type: "value",
  });
  assert.equal(rec.reconciled, true);

  await assert.rejects(
    () => entries.reverse(ctx, entry.id),
    (error: unknown) => error instanceof FinancialEntryError && error.statusCode === 422 && error.reason === "entry_reconciled",
    "conciliado não estorna",
  );

  await entries.reconcile(ctx, entry.id, {
    reconciled: false,
    expected_reconciled: true,
    expected_reconciled_at: toIso(rec.reconciledAt),
  });
  const contra = await entries.reverse(ctx, entry.id);
  assert.equal(contra.direction, "in", "contrapartida inverte o sentido");
  assert.equal(contra.reversalOf, entry.id);
});

// ---------------------------------------------------------------------------
// T21 — snapshot do fechamento é material: reconcile posterior NÃO o reescreve (R13/EM-A3).
// Vermelho-controle de M11 (metadado de conciliação no computeSnapshotBody).
// ---------------------------------------------------------------------------
test("T21 — reconcile pós-fechamento não altera snapshot.latest; history é append-only", async () => {
  const { accounts, entries, periods } = setupServices();
  const ctx = svcActor(randomUUID());
  const account = await accounts.create(ctx, { name: `Conta ${randomUUID()}` });
  const e1 = await entries.create(ctx, {
    account_id: account.id,
    direction: "in",
    amount: 300,
    payment_method: "pix",
    occurred_at: "2026-07-03T12:00:00-03:00",
  });
  await entries.create(ctx, {
    account_id: account.id,
    direction: "out",
    amount: 120,
    payment_method: "cash",
    occurred_at: "2026-07-04T12:00:00-03:00",
  });

  const c1 = await periods.close(ctx, "2026-07", {});
  const frozen = structuredClone(c1.record.snapshot!.latest);
  assert.equal(frozen.pending.informational.unreconciledEntries, 2);

  // reconcile na competência fechada (isenção) NÃO reescreve o snapshot armazenado
  await entries.reconcile(ctx, e1.id, {
    reconciled: true,
    expected_reconciled: false,
    expected_reconciled_at: null,
    divergence_type: "value",
  });
  const got = await periods.get(ctx, "2026-07");
  assert.deepEqual(got.record!.snapshot!.latest, frozen, "material E agregados informativos congelados no fechamento");

  // reabre e fecha de novo: history append-only, material idêntico, informativo reflete o metadado novo
  await periods.reopen(ctx, "2026-07", { reason: "ajuste de conciliação" });
  const c2 = await periods.close(ctx, "2026-07", {});
  assert.equal(c2.record.snapshot!.history.length, 2);
  assert.deepEqual(c2.record.snapshot!.history[0], frozen, "history[0] preserva o corpo do 1º fechamento");
  assert.deepEqual(c2.record.snapshot!.latest.material, frozen.material, "material não muda: reconcile é metadado");
  assert.equal(
    c2.record.snapshot!.latest.pending.informational.unreconciledEntries,
    frozen.pending.informational.unreconciledEntries - 1,
    "novo fechamento congela o informativo do instante",
  );
});

// ---------------------------------------------------------------------------
// T22 — SoD de reabertura: finance fecha; reabrir exige financial_period:reopen (admin) + reason.
// Vermelho-controle de M14 (catálogo dá reopen ao finance).
// ---------------------------------------------------------------------------
test("T22 — reabertura: finance 403, admin sem reason 400 (precede 422), com reason 200; período não fechado 422", async () => {
  await withApi(async (api) => {
    const closed = await call(api, api.tenantA, "finance", "POST", "/financial-periods/2026-05/close", {});
    assert.equal(closed.status, 200);
    assert.equal(closed.body.data.status, "closed");

    const forbidden = await call(api, api.tenantA, "finance", "POST", "/financial-periods/2026-05/reopen", {
      reason: "troca de operador",
    });
    assert.equal(forbidden.status, 403, "finance não reabre: separação de duties");

    const noReason = await call(api, api.tenantA, "tenant_admin", "POST", "/financial-periods/2026-05/reopen", {});
    assert.equal(noReason.status, 400);
    assert.equal(noReason.body.error.reason, "reason_required");

    const reopened = await call(api, api.tenantA, "tenant_admin", "POST", "/financial-periods/2026-05/reopen", {
      reason: "ajuste de conciliação",
    });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.data.status, "reopened");

    // período nunca fechado: 400 de reason precede o 422 de estado
    const unclosedNoReason = await call(api, api.tenantA, "tenant_admin", "POST", "/financial-periods/2026-04/reopen", {});
    assert.equal(unclosedNoReason.status, 400);
    const unclosed = await call(api, api.tenantA, "tenant_admin", "POST", "/financial-periods/2026-04/reopen", { reason: "ajuste" });
    assert.equal(unclosed.status, 422);
    assert.equal(unclosed.body.error.reason, "period_not_closed");

    // catálogo: a SoD está no papel, não só na rota
    assert.equal((ROLE_PERMISSIONS["finance"] as readonly string[]).includes("financial_period:close"), true);
    assert.equal((ROLE_PERMISSIONS["finance"] as readonly string[]).includes("financial_period:reopen"), false);
    assert.equal((ROLE_PERMISSIONS["tenant_admin"] as readonly string[]).includes("financial_period:reopen"), true);
  });
});

// ---------------------------------------------------------------------------
// T26 — caixa por turno AUSENTE (R14): nenhum turno/abertura de caixa no src nem nas respostas.
// Vermelho-controle de M15 (criar turno no caminho de extrato).
// ---------------------------------------------------------------------------
function listTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "coverage" || name === ".git") continue;
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) listTsFiles(full, out);
    else if (stat.isFile() && name.endsWith(".ts")) out.push(full);
  }
  return out;
}

test("T26 — nenhuma referência a turno/caixa_aberto/abertura de caixa no src", () => {
  const files = listTsFiles(join(process.cwd(), "src"));
  assert.ok(files.length > 100, `varredura encontrou só ${files.length} arquivos .ts em src/`);
  const patterns: ReadonlyArray<{ readonly name: string; readonly re: RegExp }> = [
    { name: "caixa_aberto", re: /caixa[_-]?aberto/i },
    { name: "turno", re: /\bturnos?\b/i },
    { name: "abertura_de_caixa", re: /abertura[_-]?de[_-]?caixa/i },
  ];
  // Exceção única e literal: o inventário da importação cita o NOME da tabela do sistema antigo no texto da entrada
  // ("E-075": "... grava caixa_aberto"). Só esse texto, só nesse arquivo; chave, rota ou campo continua acusado.
  const legacyInventory = join("src", "modules", "legacy-import", "importers", "m04.ts");
  const legacyEntry = /"E-\d{3}": "[A-Za-z0-9/]+\.php grava caixa_aberto"/g;
  const hits: string[] = [];
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const pattern of patterns) {
        if (pattern.re.test(file.endsWith(legacyInventory) ? line.replace(legacyEntry, "") : line)) hits.push(`${file}:${index + 1}:${pattern.name}`);
      }
    });
  }
  assert.deepEqual(hits, [], "R14: o sistema não tem caixa por turno; nenhuma chave/rota/campo pode introduzir");
});

test("T26b — respostas de extrato e fechamento não carregam turno/caixa_aberto", async () => {
  await withApi(async (api) => {
    const { account } = await newEntry(api);
    const statement = await call(api, api.tenantA, "finance", "GET", `/financial-accounts/${account.id}/statement`);
    assert.equal(statement.status, 200);
    assert.equal(/turno|caixa[_-]?aberto/i.test(JSON.stringify(statement.body)), false, "extrato sem turno (R14)");
    const closed = await call(api, api.tenantA, "finance", "POST", "/financial-periods/2026-06/close", {});
    assert.equal(closed.status, 200);
    assert.equal(/turno|caixa[_-]?aberto/i.test(JSON.stringify(closed.body)), false, "fechamento sem turno (R14)");
  });
});

// ---------------------------------------------------------------------------
// T27 — totais do período batem: statement (centavos) × aggregate (reais) × balance × linhas materiais.
// ---------------------------------------------------------------------------
test("T27 — statement, aggregate e balance fecham com a soma das linhas materiais", async () => {
  const { accounts, entries } = setupServices();
  const ctx = svcActor(randomUUID());
  const account = await accounts.create(ctx, { name: `Conta ${randomUUID()}`, opening_balance: 100 });
  const seeds: ReadonlyArray<{ readonly direction: "in" | "out"; readonly amount: number; readonly day: string }> = [
    { direction: "in", amount: 1000.1, day: "2026-09-01" },
    { direction: "in", amount: 0.2, day: "2026-09-02" },
    { direction: "out", amount: 0.3, day: "2026-09-03" },
    { direction: "in", amount: 0.4, day: "2026-09-04" },
  ];
  for (const seed of seeds) {
    await entries.create(ctx, {
      account_id: account.id,
      direction: seed.direction,
      amount: seed.amount,
      payment_method: "pix",
      occurred_at: `${seed.day}T12:00:00-03:00`,
    });
  }

  const st = await entries.statement(ctx, account.id, { from: "2026-09-01", to: "2026-09-30" });
  assert.equal(st.totals.count, 4);
  assert.equal(st.totals.inflowCents, 100070, "1000.10 + 0.20 + 0.40 em centavos, sem float");
  assert.equal(st.totals.outflowCents, 30);
  assert.equal(st.totals.netCents, 100040);
  assert.equal(st.openingBalanceCents, 10000);
  assert.equal(st.closingBalanceCents, 110040, "saldo derivado: abertura + entradas − saídas");
  assert.equal(st.accountBalanceCents, 110040);

  // totais == soma das linhas materiais, linha a linha (centavo por centavo)
  let inSum = 0;
  let outSum = 0;
  for (const item of st.items) {
    const cents = Math.round(roundMoney(item.entry.amount) * 100);
    if (item.entry.direction === "in") inSum += cents;
    else outSum += cents;
  }
  assert.equal(inSum, st.totals.inflowCents);
  assert.equal(outSum, st.totals.outflowCents);
  assert.equal(st.items[st.items.length - 1]!.saldoCorrenteCents, st.closingBalanceCents, "última linha fecha o saldo");

  // aggregate (reais roundMoney'd) bate com o statement (centavos)
  const agg = await entries.aggregate(ctx, { group_by: "month", from: "2026-09-01", to: "2026-09-30" });
  assert.equal(agg.items.length, 1);
  const month = agg.items[0]!;
  assert.equal(month.bucket, "2026-09");
  assert.equal(month.count, 4);
  assert.equal(Math.round(month.inflow * 100), st.totals.inflowCents);
  assert.equal(Math.round(month.outflow * 100), st.totals.outflowCents);
  assert.equal(Math.round(month.net * 100), st.totals.netCents);

  // balance da conta bate com os mesmos totais
  const bal = await entries.balance(ctx, account.id);
  assert.equal(Math.round(bal.in * 100), st.totals.inflowCents);
  assert.equal(Math.round(bal.out * 100), st.totals.outflowCents);
  assert.equal(Math.round(bal.balance * 100), st.closingBalanceCents);
});

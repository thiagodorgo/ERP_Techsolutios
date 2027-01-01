// D-DONO-0101-FINANCEIRO-CONSULTA-FICHA — a chave da ficha, para quem a tem só pelo perfil financeiro, abre a lista, a
// ficha e a fila de Liberações, e mais nada. App inteiro em memória, com o token e os papéis reais.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";
process.env.LOG_LEVEL = "silent";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

const ID = "10000000-0000-4000-8000-000000000001";
const CLOSED: ReadonlyArray<readonly [string, string]> = [
  ["GET", "/auction-events"], ["GET", "/auction-events/summary"], ["GET", `/auction-events/${ID}`],
  ["GET", `/auction-events/${ID}/lots`], ["GET", `/auction-events/${ID}/eligible`], ["GET", `/auction-events/${ID}/return`],
  ["GET", `/auction-events/${ID}/lot-dispatches`], ["GET", `/auction-events/${ID}/lot-notices`],
  ["GET", `/auction-events/${ID}/result-differences`], ["GET", `/auction-events/${ID}/lots/${ID}/sent-outside`],
  ["POST", `/auction-events/${ID}/lots/preview`], ["GET", "/auction-pickups"],
  ["GET", "/impound-processes/auction-funnel"], ["GET", "/impound-processes/exit-aggregates"], ["GET", "/impound-processes/entry-charge-preview"],
  ["GET", "/impound-inspection-review"], ["GET", "/impound-notifications"], ["GET", "/impound-notifications/to-notify"],
  ["GET", "/letter-cadastros/auctioneers"], ["GET", "/letter-cadastros/authority-seals"],
  ["GET", "/mobile/yard-processes"], ["GET", `/mobile/yard-checklists/${ID}/available`],
  ["GET", "/vehicle-identities"], ["GET", `/vehicle-identities/${ID}`],
];
// Cadastro do pátio, entrada, movimentação e saída do veículo: o Financeiro recebe, mas não opera o pátio.
const YARD_ACTS: ReadonlyArray<readonly [string, string]> = [
  ["POST", "/yards"], ["PATCH", `/yards/${ID}`], ["GET", "/impound-processes/entry-options"], ["POST", "/impound-processes"],
  ["POST", `/impound-processes/${ID}/transitions`], ["PUT", `/impound-processes/${ID}/inspection`], ["POST", `/impound-processes/${ID}/spot/move`],
  ["POST", `/impound-processes/${ID}/exits`], ["POST", `/impound-processes/${ID}/judicial-exit`],
  ["POST", `/impound-processes/${ID}/release/start`], ["POST", `/impound-processes/${ID}/release/approve`], ["POST", `/impound-processes/${ID}/release/consume`],
  ["POST", `/impound-processes/${ID}/charges`], ["POST", `/impound-processes/${ID}/settlement-receipt/${ID}/reverse`],
];
// D-DONO-0101-FINANCEIRO-RESPONSAVEL-PELO-CAIXA — toda chamada da tela Caixa, da abertura ao fechamento, na ordem da tela.
const CASH_PATH: ReadonlyArray<readonly [string, string]> = [
  ["GET", "/yard-cash-sessions"], ["POST", "/yard-cash-sessions/open"], ["GET", "/yard-cash-sessions/movements"], ["GET", "/yard-cash-sessions/history"],
  ["GET", "/impound-processes?plate=ABC1D23&limit=10"], ["GET", `/impound-processes/${ID}`],
  ["GET", `/impound-processes/${ID}/charges/settlement-preview`], ["POST", `/impound-processes/${ID}/charges/settle`],
  ["GET", `/impound-processes/${ID}/settlement-receipts`], ["GET", `/impound-processes/${ID}/settlement-receipt/${ID}`],
  ["GET", `/impound-processes/${ID}/settlement-receipt/${ID}/logo`],
  ["GET", `/yard-cash-sessions/${ID}`], ["POST", `/yard-cash-sessions/${ID}/close`],
];
const OPEN: ReadonlyArray<readonly [string, string]> = [
  ["GET", "/impound-processes"], ["GET", "/impound-processes/branch-options"], ["GET", "/impound-processes/yard-transfers"],
  ["GET", "/parties/process-filters/preferences"], ["GET", `/impound-processes/${ID}`], ["GET", `/impound-processes/${ID}/events`],
  ["GET", `/impound-processes/${ID}/documents`], ["GET", `/impound-processes/${ID}/inspection`], ["GET", `/impound-processes/${ID}/parties`],
  ["GET", `/impound-processes/${ID}/notifications`], ["GET", `/impound-processes/${ID}/auction`], ["GET", `/impound-processes/${ID}/release`],
  ["GET", `/impound-processes/${ID}/charges`], ["GET", `/impound-processes/${ID}/charges/statement`],
  ["GET", `/impound-processes/${ID}/settlement-receipts`],
];

test("Financeiro lê a ficha e as Liberações; Leilões e as demais telas do pátio seguem fechados, salvo por outro perfil", async (t) => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { signAccessToken }, { CANONICAL_MODULE_KEYS }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/platform/platform-modules.service.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = await core.createTenant({ name: "Organização fictícia", modules: [...CANONICAL_MODULE_KEYS] as never });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const person = async (roles: readonly string[]) => {
    const email = `${randomUUID()}@example.invalid`;
    const user = await core.createUser({ tenantId: tenant.id, name: "Pessoa fictícia", email, roles: [...roles] as never });
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email, roles: [...roles] as never });
    return async (method: string, path: string) => {
      const response = await fetch(base + path, {
        method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: { reason?: string } };
      return { status: response.status, reason: body.error?.reason };
    };
  };

  for (const role of ["finance", "legacy_finance"]) {
    const call = await person([role]);
    for (const [method, path] of CLOSED) assert.deepEqual(await call(method, path), { status: 403, reason: "permission_required" }, `${role} ${method} ${path}`);
    for (const [method, path] of OPEN) assert.notEqual((await call(method, path)).status, 403, `${role} ${method} ${path}`);
    assert.equal((await call("GET", "/impound-processes")).status, 200, `${role}: lista`);
    for (const [method, path] of CASH_PATH) assert.notEqual((await call(method, path)).status, 403, `${role} recebe: ${method} ${path}`);
    // O repasse gravado pelo sistema antigo é uma seção da ficha, só do Financeiro que lê o acervo; não é passo do recebimento.
    assert.equal((await call("GET", `/legacy-archive/payouts?processId=${ID}`)).status === 403, role === "legacy_finance", `${role}: repasse antigo na ficha`);
    // Relatórios: o Financeiro do sistema antigo só abre Contas; os outros seguem como eram.
    assert.equal((await call("GET", "/reports/scopes")).status, 200, `${role}: filtros de Contas`);
    assert.notEqual((await call("GET", "/reports/financial-titles")).status, 403, `${role}: Contas`);
    for (const path of ["/reports/monthly-authority-information", "/reports/payment-receipts", "/reports/stock", "/reports/financial-result",
      "/reports/cash-flow-projection", "/reports/cash-flow-projection/items", "/reports/process-movements"]) {
      assert.equal((await call("GET", path)).status === 403, role === "legacy_finance", `${role} ${path}`);
    }
    for (const [method, path] of YARD_ACTS) assert.deepEqual(await call(method, path), { status: 403, reason: "permission_required" }, `${role} ${method} ${path}`);
  }
  for (const roles of [["finance", "manager"], ["finance", "operator"], ["legacy_finance", "legacy_yard_operator"]]) {
    const call = await person(roles);
    for (const path of ["/auction-events", "/auction-events/summary", "/impound-notifications", "/impound-inspection-review"]) {
      assert.equal((await call("GET", path)).status, 200, `${roles.join("+")} ${path}`);
    }
  }
});

test("rota nova guardada pela chave da ficha nasce fechada para quem só tem o perfil financeiro", async () => {
  const { dossierKeyApplies, readsOnlyTheDossier } = await import("../src/modules/core-saas/permissions/finance-dossier-reader.js");
  for (const path of ["/api/v1/rota-nova", "/api/v1/impound-processes/nome-fixo-novo", "/api/v1/impound-processes/nome-fixo-novo/itens", "/rota-nova"]) {
    assert.equal(dossierKeyApplies(["finance"], "GET", path), false, path);
    assert.equal(dossierKeyApplies(["finance", "manager"], "GET", path), true, path);
  }
  for (const method of ["POST", "PATCH", "DELETE"]) assert.equal(dossierKeyApplies(["legacy_finance"], method, `/api/v1/impound-processes/${ID}/events`), false, method);
  assert.equal(readsOnlyTheDossier(["finance", "inventory"]), true, "perfil que não lê o pátio não amplia");
  assert.equal(readsOnlyTheDossier(["manager"]), false);
});

test("relatórios: as chaves do Financeiro do sistema antigo valem só em Contas, salvo tela concedida ou outro perfil", async () => {
  const { reportKeyApplies, seesReportMoney } = await import("../src/modules/core-saas/permissions/legacy-finance-reports.js");
  const { canReadAuctionCommitmentTerm } = await import("../src/modules/impound/impound.document.service.js");
  const permissions = ["reports:read", "reports:money:read", "parties:read_personal"];
  const monthly = "/api/v1/reports/monthly-authority-information";
  const applies = (roles: readonly string[], path: string, extra: readonly string[] = []) =>
    reportKeyApplies({ roles, permissions: [...permissions, ...extra] }, "reports:money:read", path);
  assert.equal(applies(["legacy_finance"], "/api/v1/reports/financial-titles"), true);
  for (const path of [monthly, "/api/v1/rota-nova", "/api/v1/reports/relatorio-novo"]) assert.equal(applies(["legacy_finance"], path), false, path);
  assert.equal(applies(["legacy_finance"], monthly, ["screen:reports.monthlyAuthority"]), true, "tela concedida à pessoa");
  for (const roles of [["finance"], ["legacy_finance", "manager"]]) assert.equal(applies(roles, monthly), true, roles.join("+"));
  for (const [roles, sees] of [[["legacy_finance"], false], [["finance"], true], [["legacy_finance", "finance"], true]] as const) {
    assert.equal(seesReportMoney({ roles, permissions }), sees, roles.join("+"));
    assert.equal(canReadAuctionCommitmentTerm({ roles, permissions }), sees, `termo do arrematante: ${roles.join("+")}`);
  }
});

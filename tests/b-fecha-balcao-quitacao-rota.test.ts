import assert from "node:assert/strict";
import test from "node:test";

import { toSettlementPreviewDto } from "../src/modules/charging/charge.dto.js";
import type { SettlementPreview } from "../src/modules/charging/charge.service.js";
import { M03_FLOW_CONTRACTS } from "../src/modules/charging/m03-access.contract.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

// B-FECHA-BALCAO-QUITACAO-TELA, fatia A — o que sai pela rota da prévia. A rota de verdade, com sessão e banco, está em
// tests/b-fecha-balcao-quitacao-rota-db.test.ts.
const PREVIEW: SettlementPreview = {
  kind: "payment", amount: "300.00", currency: "BRL", chargeCount: 3, reversedDailyCount: 1,
  account: { id: "7d5b1f0e-0000-4000-8000-000000000001", name: "Conta do pátio" }, accountProblem: null,
  today: "2026-12-22", earliestPaidOn: "2026-12-21", cashSessionOpen: null, dailyPending: null,
};

test("previa: a resposta tem so os onze campos do contrato, sem saldo nem dado interno", () => {
  const leaky = {
    ...PREVIEW,
    tenantId: "organizacao", vehiclePlate: "ABC1D23", createdBy: "pessoa",
    account: { ...PREVIEW.account!, currentBalance: "98765.43", tenantId: "organizacao" },
  } as SettlementPreview;
  assert.deepEqual(toSettlementPreviewDto(leaky), PREVIEW);
  assert.deepEqual(Object.keys(toSettlementPreviewDto(PREVIEW)), [
    "kind", "amount", "currency", "chargeCount", "reversedDailyCount", "account", "accountProblem", "today", "earliestPaidOn", "cashSessionOpen", "dailyPending",
  ]);
});

test("previa: sem conta utilizavel, o motivo aparece e a conta vai nula", () => {
  const blocked: SettlementPreview = { ...PREVIEW, account: null, accountProblem: "yard_account_missing" };
  assert.deepEqual(toSettlementPreviewDto(blocked), blocked);
});

test("quitacao: o contrato 015 traz os motivos novos da data e as recusas que a previa repete", () => {
  for (const reason of ["settlement_date_in_future", "settlement_date_before_freeze", "settle_after_auction_list", "legacy_billed_period_unconfirmed"]) {
    assert.ok((M03_FLOW_CONTRACTS["015"].errorCodes as readonly string[]).includes(reason), reason);
  }
});

// Escrita à mão: perfil novo com as duas chaves passa por aqui.
test("previa: quem tem as duas chaves e o mesmo conjunto de quem quita", () => {
  const matrix = ROLE_PERMISSIONS as Record<string, readonly string[]>;
  const holders = Object.keys(matrix).filter((role) => matrix[role]!.includes("charging:settle") && matrix[role]!.includes("screen:impound_settlement"));
  assert.deepEqual(holders.sort(), [
    "finance", "legacy_finance", "legacy_release_operator", "legacy_unit_manager", "legacy_yard_supervisor", "manager", "operator", "platform_admin", "super_admin", "tenant_admin",
  ]);
});

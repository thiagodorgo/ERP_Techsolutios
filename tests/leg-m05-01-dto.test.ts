import assert from "node:assert/strict";
import test from "node:test";

import { toPayoutRecipientDto, toPayoutRuleDto, toPayoutRuleViewDto } from "../src/modules/payouts/payout.dto.js";

test("DTO de recebedor não expõe referência de conta nem tenant", () => {
  const dto = toPayoutRecipientDto({
    id: "r", tenantId: "t", yardId: "y", displayName: "Recebedor", status: "ACTIVE",
    paymentAccountRef: "segredo", createdBy: "u", updatedBy: "u",
    createdAt: new Date("2026-01-01T00:00:00Z"), updatedAt: new Date("2026-01-01T00:00:00Z"),
  });
  assert.deepEqual(Object.keys(dto).sort(), ["accountConfirmed", "displayName", "effectiveFrom", "id", "status", "yardId"]);
  assert.equal(dto.effectiveFrom, null);
  assert.equal(JSON.stringify(dto).includes("segredo"), false);
});

test("DTO de regra expõe somente os campos públicos", () => {
  const dto = toPayoutRuleDto({
    id: "r", tenantId: "t", yardId: "y", scope: "YARD", recipientId: "p",
    percentage: "10.000000", status: "DRAFT", version: 0, reason: "motivo",
    createdBy: "u", updatedBy: "u", createdAt: new Date(), updatedAt: new Date(),
  });
  assert.deepEqual(Object.keys(dto).sort(), ["effectiveFrom", "id", "percentage", "recipientId", "scope", "status", "version", "yardId"]);
});

test("DTO preserva a identidade de uma regra por item", () => {
  const dto = toPayoutRuleDto({
    id: "r", tenantId: "t", yardId: "y", scope: "YARD_ITEM", yardPriceSheetId: "s",
    priceSheetItemId: "i", recipientId: "p", percentage: "10.000000", status: "DRAFT",
    version: 0, reason: "motivo", createdBy: "u", updatedBy: "u", createdAt: new Date(), updatedAt: new Date(),
  });
  assert.equal(dto.yardPriceSheetId, "s");
  assert.equal(dto.priceSheetItemId, "i");
});

test("DTO preserva a identidade de uma regra vinculada a perfil", () => {
  const dto = toPayoutRuleDto({
    id: "r", tenantId: "t", yardId: "y", scope: "YARD", profileId: "perfil",
    status: "DRAFT", version: 0, reason: "motivo", createdBy: "u", updatedBy: "u",
    createdAt: new Date(), updatedAt: new Date(),
  });
  assert.equal(dto.profileId, "perfil");
});

test("B-LEG-M05-10: a leitura da regra por item traz o nome do item; a regra do pátio não ganha o campo", () => {
  const rule = {
    id: "r", tenantId: "t", yardId: "y", yardPriceSheetId: "s", priceSheetItemId: "i", recipientId: "p", percentage: "10.000000",
    status: "DRAFT" as const, version: 0, reason: "motivo", createdBy: "u", updatedBy: "u", createdAt: new Date(), updatedAt: new Date(), shares: [],
  };
  const item = toPayoutRuleViewDto({ ...rule, scope: "YARD_ITEM", priceSheetItemName: "Diária", vehicleCategory: "MOTOCICLETA" });
  assert.deepEqual([item.priceSheetItemName, item.vehicleCategory], ["Diária", "MOTOCICLETA"]);
  const unnamed = toPayoutRuleViewDto({ ...rule, scope: "YARD_ITEM" });
  assert.deepEqual([unnamed.priceSheetItemName, unnamed.vehicleCategory], [null, null]);
  assert.equal("priceSheetItemName" in toPayoutRuleViewDto({ ...rule, scope: "YARD" }), false);
});

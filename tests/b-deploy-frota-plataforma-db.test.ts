import test from "node:test";
import assert from "node:assert/strict";
import { parsePlatformFleetAccessDto } from "../src/modules/platform/platform-fleet-access.validator.js";

const screens = [
  "screen:registry.vehicles", "screen:fleet.fuel", "screen:fleet.maintenance",
  "screen:fleet.purchase-orders", "screen:fleet.fines", "screen:fleet.insurance",
  "screen:fleet.damages", "screen:fleet.statement", "screen:fleet.statementDetail",
  "screen:telemetry.rastreamento", "screen:telemetry.quilometragem",
];

test("CA-19 aceita cada uma das onze telas e várias telas explícitas", () => {
  for (const screen of screens) {
    assert.deepEqual(parsePlatformFleetAccessDto({ screens: [screen], reason: " motivo " }), { screens: [screen], reason: "motivo" });
  }
  assert.deepEqual(parsePlatformFleetAccessDto({ screens, reason: "motivo" }), { screens, reason: "motivo" });
});

test("CA-19 recusa integralmente chave desconhecida ou atalho todas", () => {
  for (const list of [[screens[0], "screen:fleet.invalid"], ["todas"], ["*"]]) {
    assert.throws(() => parsePlatformFleetAccessDto({ screens: list, reason: "motivo" }), { reason: "fleet_screen_unknown" });
  }
});

test("CA-19 recusa formato inválido, lista vazia e motivo branco", () => {
  for (const body of [null, [], {}, { screens: [] }, { screens: "todas", reason: "motivo" },
    { screens: [screens[0], 1], reason: "motivo" }, { screens: [screens[0]], reason: "   " },
    { screens: [screens[0]], reason: 1 }]) {
    assert.throws(() => parsePlatformFleetAccessDto(body), { reason: "invalid_field" });
  }
});

test("CA-19 recusa campos adicionais inclusive ator, organização e validade", () => {
  for (const key of ["actor", "tenantId", "expiresAt", "extra"]) {
    assert.throws(() => parsePlatformFleetAccessDto({ screens: [screens[0]], reason: "motivo", [key]: "x" }), { reason: "unknown_field" });
  }
});

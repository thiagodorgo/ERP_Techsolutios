import assert from "node:assert/strict";
import test from "node:test";

import { buildJudicialReleaseTermPayload } from "../src/modules/impound/impound.document.service.js";

test("T-FUSO-SRV-2: o retrato judicial preserva o fuso do pátio para a reimpressão", () => {
  const subject = {
    yardName: "Pátio fictício", timeZone: "America/Manaus",
    enteredAt: new Date("2026-12-31T02:20:00.000Z"), exitAt: new Date("2027-01-01T02:20:00.000Z"),
    courtCaseNumber: "TESTE", courtName: "Vara fictícia", officerName: "Oficial fictício",
    officerFunctionalId: "TESTE", orderReference: "TESTE", debtOpenAmount: "0.00",
  };
  const payload = buildJudicialReleaseTermPayload(subject);
  assert.equal(payload.timeZone, "America/Manaus");
  assert.equal(payload.exitAt, "2027-01-01T02:20:00.000Z");
  assert.equal(payload.debtOpenAmount, "0.00");
});

import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { buildJudicialReleaseTermPayload } from "../src/modules/impound/impound.document.service.js";
import { PrismaImpoundDocumentRepository } from "../src/modules/impound/impound.document-prisma.repository.js";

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

test("T-FUSO-SRV-3: o carregador Prisma lê e projeta o fuso judicial", async () => {
  let selection: unknown;
  const client = {
    processExit: { findFirst: async () => ({
      exit_at: new Date("2027-01-01T02:20:00.000Z"), court_case_number: "TESTE", court_name: "Vara fictícia",
      officer_name: "Oficial fictício", order_reference: "TESTE", destination_ref: "TESTE", debt_open_amount: new Prisma.Decimal("0.00"),
    }) },
    impoundProcess: { findFirst: async () => ({ entered_at: new Date("2026-12-31T02:20:00.000Z"), yard_id: "patio" }) },
    yard: { findFirst: async (input: { select: unknown }) => {
      selection = input.select;
      return { name: "Pátio fictício", timezone: "America/Manaus" };
    } },
  };
  const subject = await new PrismaImpoundDocumentRepository(client as never).findJudicialReleaseSubject("organizacao", "processo");
  assert.equal((subject as { timeZone?: string })?.timeZone, "America/Manaus");
  assert.deepEqual(selection, { name: true, timezone: true });
});

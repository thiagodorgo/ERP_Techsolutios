import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { toProcessExitDto } from "../src/modules/impound/impound.dto.js";
import type { ProcessExit } from "../src/modules/impound/impound.types.js";

// B-LEG-M01-01a (T-13) - allowlist: DTO do ato de saida NAO carrega campos sensiveis (judiciais, saldo, snapshot).
// O detalhe autorizado da 01a e o minimo necessario; os campos judiciais so entram na 01b.

function makeExit(overrides: Partial<ProcessExit> = {}): ProcessExit {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId: randomUUID(),
    processId: randomUUID(),
    kind: "OTHER_DESTINATION",
    destinationType: "OTHER",
    destinationLabel: "Destino externo",
    exitAt: now,
    recordedAt: now,
    createdAt: now,
    ...overrides,
  };
}

test("T-13: DTO de saida para outro destino NAO expoe campos judiciais nem saldo", () => {
  const exit = makeExit({
    courtCaseNumber: "0001234-56.2026.8.26.0100",
    courtName: "1a Vara Civel",
    officerName: "Oficial de Justica Fulano",
    orderReference: "Ofício 123/2026",
    debtOpenAmount: "1500.00",
    debtSnapshot: { lines: [{ description: "Diaria", amount: "1500.00" }] },
  });

  const dto = toProcessExitDto(exit);

  assert.equal("courtCaseNumber" in dto, false, "courtCaseNumber nao pode vazar no DTO da 01a");
  assert.equal("courtName" in dto, false, "courtName nao pode vazar no DTO da 01a");
  assert.equal("officerName" in dto, false, "officerName nao pode vazar no DTO da 01a");
  assert.equal("orderReference" in dto, false, "orderReference nao pode vazar no DTO da 01a");
  assert.equal("debtOpenAmount" in dto, false, "debtOpenAmount nao pode vazar no DTO da 01a");
  assert.equal("debtSnapshot" in dto, false, "debtSnapshot nao pode vazar no DTO da 01a");
});

test("T-13: DTO de saida preserva os campos minimos de identificacao do ato", () => {
  const exit = makeExit({ destinationRef: "BO-2026-0001", reason: "Motivo operacional" });
  const dto = toProcessExitDto(exit);

  assert.equal(dto.id, exit.id);
  assert.equal(dto.processId, exit.processId);
  assert.equal(dto.kind, "OTHER_DESTINATION");
  assert.equal(dto.destinationType, "OTHER");
  assert.equal(dto.destinationRef, "BO-2026-0001");
  assert.equal(dto.destinationLabel, "Destino externo");
  assert.equal(typeof dto.exitAt, "string");
  assert.equal(typeof dto.recordedAt, "string");
  assert.equal(dto.reason, "Motivo operacional");
  assert.equal(typeof dto.createdAt, "string");
});

test("T-13: DTO de saida com campos opcionais nulos retorna null sem quebrar", () => {
  const exit = makeExit({ destinationRef: undefined, reason: undefined, createdBy: undefined, destinationYardId: undefined });
  const dto = toProcessExitDto(exit);

  assert.equal(dto.destinationRef, null);
  assert.equal(dto.reason, null);
  assert.equal(dto.createdBy, null);
  assert.equal(dto.destinationYardId, null);
});